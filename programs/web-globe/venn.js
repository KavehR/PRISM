/**
 * venn.js - The website globe's C4 render target (Kaveh 2026-12-04: "the globe should show small render target with
 * slowly rotating Venn diagram (3/4 top views) ... The idea is to stay playful and not too science verified"):
 * MetaCube's Venn flower as the app's MetaCube view draws it in his picture (MetaCube > Examples > Legionella -
 * 5-Strain Venn Analysis, Venn analysis on, Flower: the KEGG metabolisms of five Legionella pneumophila strains, a petal
 * per strain, each reaction a cube in the overlap of the strains that have it, at its pathway's level, the pathways'
 * planes stacked through them), from its light copy (data/WebGlobe/venn-legionella.json, exported from the app),
 * turning slowly about its middle, seen three quarters from above, drawn into a render target that the page shows in a
 * small window of its own (main.js, C4) through a quad laid over the screen (vennQuad).
 *
 * @license MIT
 */
import * as THREE from 'three';

const DEG = Math.PI / 180;
export const VENN_TURN_MS = 48000; // a whole turn
const ELEVATION = 55 * DEG; // the camera above the flower's middle, as in his picture
const FOV = 30;
const FIT = 1.04; // the flower and its labels' tips inside the view, a little room round them
const PETAL_OPACITY = 0.13; // the app's 0.09: a little more in the small window, without the app's glow
const PLANE_OPACITY = 0.1;
const CUBE_SIZE = 1.5; // the app's 1: bigger in the small window
const GRID_EVERY = 4; // one of the app's 101 grid lines in 4
// Each cube's faces lit as the app's look under its glow: the top brightest (BoxGeometry's +x, -x, +y, -y, +z, -z)
const FACE_SHADE = [0.8, 0.62, 1, 0.5, 0.92, 0.7];
// The start: the card's picture (the app's camera 15° west of the flower's front)
const START_TURN = 15 * DEG;

/** A petal: its column through the pathways, its plan the petal's outline, walls and both ends */
function petalGeometry(outline, y0, y1) {
    const n = outline.length;
    const positions = [];
    const index = [];
    for (const [x, z] of outline) positions.push(x, y0, z, x, y1, z);
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        index.push(2 * i, 2 * j, 2 * i + 1, 2 * i + 1, 2 * j, 2 * j + 1);
    }
    const ends = THREE.ShapeUtils.triangulateShape(
        outline.map(([x, z]) => new THREE.Vector2(x, z)),
        []
    );
    for (const y of [y0, y1]) {
        const base = positions.length / 3;
        for (const [x, z] of outline) positions.push(x, y, z);
        for (const [a, b, c] of ends) index.push(base + a, base + b, base + c);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(index);
    return geometry;
}

/** The pathways' planes: one quad each at its level, as the app lays them round its reactions */
function planesGeometry(list) {
    const positions = [];
    for (const [y, x0, z0, x1, z1] of list) {
        positions.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z0, x1, y, z1, x0, y, z1);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return geometry;
}

/**
 * The reactions' cubes, each its colour, their faces shaded; drawn after the petals and planes (which write no depth),
 * so their colours stay clear of them as the app shows them
 */
function cubesMesh({ xyz, colors }) {
    const box = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE);
    const shade = new Float32Array(box.getAttribute('position').count * 3);
    for (let face = 0; face < 6; face++) shade.fill(FACE_SHADE[face], face * 12, face * 12 + 12);
    box.setAttribute('color', new THREE.BufferAttribute(shade, 3));
    const count = xyz.length / 3;
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true });
    const mesh = new THREE.InstancedMesh(box, material, count);
    mesh.renderOrder = 10;
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
        mesh.setMatrixAt(i, m.makeTranslation(xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]));
        mesh.setColorAt(i, c.set(`#${colors.slice(6 * i, 6 * i + 6)}`));
    }
    return mesh;
}

/** The grid under the flower, a line in GRID_EVERY of the app's */
function gridLines({ min, max, lines }) {
    const positions = [];
    const y = min[1];
    for (let k = 0; k < lines; k += GRID_EVERY) {
        const x = min[0] + ((max[0] - min[0]) * k) / (lines - 1);
        const z = min[2] + ((max[2] - min[2]) * k) / (lines - 1);
        positions.push(x, y, min[2], x, y, max[2], min[0], y, z, max[0], y, z);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22 });
    const grid = new THREE.LineSegments(geometry, material);
    // Under the petals: seen through them
    grid.renderOrder = -20;
    return grid;
}

export class VennTarget {
    /** @param {Object} data - venn-legionella.json (prism-web-venn/v1) */
    constructor(data) {
        this.scene = new THREE.Scene();
        this.pivot = new THREE.Group();
        this.flower = new THREE.Group();
        this.scene.add(this.pivot);
        this.pivot.add(this.flower);

        // The flower's middle: its petals' box, half their columns' height
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const p of data.petals) {
            for (const [x, z] of p.outline) {
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minZ = Math.min(minZ, z);
                maxZ = Math.max(maxZ, z);
            }
        }
        const [y0, y1] = data.petals[0].y;
        const middle = new THREE.Vector3((minX + maxX) / 2, (y0 + y1) / 2, (minZ + maxZ) / 2);
        this.flower.position.copy(middle).negate();

        for (const p of data.petals) {
            const material = new THREE.MeshBasicMaterial({
                color: p.color,
                transparent: true,
                opacity: PETAL_OPACITY,
                depthWrite: false,
                side: THREE.DoubleSide,
            });
            const petal = new THREE.Mesh(petalGeometry(p.outline, p.y[0], p.y[1]), material);
            petal.renderOrder = -10;
            this.flower.add(petal);
        }
        const planes = new THREE.Mesh(
            planesGeometry(data.planes.list),
            new THREE.MeshBasicMaterial({
                color: data.planes.color,
                transparent: true,
                opacity: PLANE_OPACITY,
                depthWrite: false,
                side: THREE.DoubleSide,
            })
        );
        planes.renderOrder = -5;
        this.flower.add(planes, cubesMesh(data.cubes), gridLines(data.grid));

        // The strains' names at their petals' far ends, above the planes (the app's CSS2D labels)
        this.labels = data.petals.map((p) => ({ name: p.name, at: new THREE.Vector3(...p.label) }));

        // How far the flower reaches from its middle (its petals, its labels): the camera's distance
        let reach = 0;
        const point = new THREE.Vector3();
        for (const p of data.petals) {
            for (const [x, z] of p.outline) {
                for (const y of p.y) reach = Math.max(reach, point.set(x, y, z).sub(middle).length());
            }
        }
        for (const l of this.labels) reach = Math.max(reach, point.copy(l.at).sub(middle).length() + 6);
        this.reach = reach;

        this.camera = new THREE.PerspectiveCamera(FOV, 1, 1, 4000);
        this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
        this.size = { width: 0, height: 0 };
        this._clear = new THREE.Color();
        this._p = new THREE.Vector3();
    }

    /** The view's size in CSS pixels, drawn at the page's pixel ratio; the camera framing the flower in it */
    setSize(width, height, ratio = 1) {
        if (width === this.size.width && height === this.size.height && ratio === this.size.ratio) return;
        this.size = { width, height, ratio };
        this.target.setSize(Math.round(width * ratio), Math.round(height * ratio));
        const aspect = width / height;
        this.camera.aspect = aspect;
        // The reach inside the narrower of the view's two angles
        const half = Math.min(FOV / 2, Math.atan(Math.tan((FOV / 2) * DEG) * aspect) / DEG);
        const distance = (this.reach * FIT) / Math.sin(half * DEG);
        this.camera.position.set(0, distance * Math.sin(ELEVATION), distance * Math.cos(ELEVATION));
        this.camera.lookAt(0, 0, 0);
        this.camera.near = Math.max(1, distance - this.reach * 2);
        this.camera.far = distance + this.reach * 2;
        this.camera.updateProjectionMatrix();
    }

    /** The flower turned `ms` after its start, drawn into the target; the renderer's own target and clearing put back */
    draw(renderer, ms) {
        this.pivot.rotation.y = START_TURN + (2 * Math.PI * ms) / VENN_TURN_MS;
        this.scene.updateMatrixWorld();
        const target = renderer.getRenderTarget();
        const alpha = renderer.getClearAlpha();
        renderer.getClearColor(this._clear);
        const autoClear = renderer.autoClear;
        renderer.setRenderTarget(this.target);
        renderer.setClearColor(0x000000, 1);
        renderer.autoClear = true;
        renderer.render(this.scene, this.camera);
        renderer.autoClear = autoClear;
        renderer.setClearColor(this._clear, alpha);
        renderer.setRenderTarget(target);
    }

    /** @returns {{name: string, x: number, y: number}[]} The labels where the view shows them, CSS pixels of the view */
    labelsAt() {
        const { width, height } = this.size;
        return this.labels.map(({ name, at }) => {
            const p = this._p.copy(at).applyMatrix4(this.flower.matrixWorld).project(this.camera);
            return { name, x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height };
        });
    }

    dispose() {
        this.target.dispose();
        this.scene.traverse((o) => {
            o.geometry?.dispose();
            o.material?.dispose();
        });
    }
}

/**
 * The render target on the page: a quad drawn last over the screen at a rectangle of it (no depth, no camera), its
 * texels the target's (linear, written out as the screen's colours). In a group of its own, drawn after every other
 * (three sorts a group's order before its objects' own: the coastlines' group came after the quad alone)
 * @returns {THREE.Group} Its `place(...)` and `material`
 */
export function vennQuad(texture) {
    const material = new THREE.ShaderMaterial({
        uniforms: { map: { value: texture }, rect: { value: new THREE.Vector4(-1, -1, 1, 1) }, opacity: { value: 1 } },
        vertexShader: /* glsl */ `
            uniform vec4 rect;
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = vec4(mix(rect.xy, rect.zw, uv), 0.0, 1.0);
            }`,
        fragmentShader: /* glsl */ `
            uniform sampler2D map;
            uniform float opacity;
            varying vec2 vUv;
            void main() {
                gl_FragColor = texture2D(map, vUv);
                gl_FragColor.a *= opacity;
                #include <colorspace_fragment>
            }`,
        transparent: true,
        depthTest: false,
        depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    quad.frustumCulled = false;
    const group = new THREE.Group();
    group.renderOrder = 1e9;
    group.visible = false;
    group.add(quad);
    group.material = material;
    /** At a rectangle of the canvas (CSS pixels from its top left) */
    group.place = (left, top, width, height, canvasWidth, canvasHeight) => {
        const x0 = (left / canvasWidth) * 2 - 1;
        const x1 = ((left + width) / canvasWidth) * 2 - 1;
        const y1 = 1 - (top / canvasHeight) * 2;
        const y0 = 1 - ((top + height) / canvasHeight) * 2;
        material.uniforms.rect.value.set(x0, y0, x1, y1);
    };
    return group;
}
