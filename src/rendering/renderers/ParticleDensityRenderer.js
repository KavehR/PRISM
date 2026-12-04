/**
 * ParticleDensityRenderer.js - A particle run's accumulation map drawn (particleDensity.js computes its values and
 * texels; Kaveh 2026-12-03, "Density map building up"): one texture over the map's box, a metre above sea level
 * under the shared exaggeration, drawn over the terrain as the particles are (after the depth clear: the litter
 * beached on a shore shows over it, where the relief would hide it), under the particles; on the plane inside the
 * data viewport only, on the globe inside its box (the layer's GlobeBoxClip) and on its near side. Its texels change
 * with the time shown; its meshes only with the grid.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { GLOBE_R, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { placedR, placedY } from '../../utils/placement.js';
import { grownRadius } from '../../layers/grownGlobe.js';

const LIFT_M = 1; // metres above sea level: land higher hides it
// After the depth clear (2, SceneFactory) that frees later layers from the terrain; the particles' group draws after
const ORDER = 3;
const GLOBE_STEP = 1; // degrees between the globe mesh's lines
const DEG = Math.PI / 180;
const _v = new THREE.Vector3();

const VERTEX = /* glsl */ `
    varying vec2 vUv;
    varying vec3 vWorld;
    void main() {
        vUv = uv;
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
    }
`;

const FRAGMENT = /* glsl */ `
    uniform sampler2D uMap;
    uniform float uOpacity;
    uniform float uClip;
    uniform vec2 uClipMin;
    uniform vec2 uClipMax;
    uniform float uHorizon;
    varying vec2 vUv;
    varying vec3 vWorld;
    void main() {
        if (uClip > 0.5 && (vWorld.x < uClipMin.x || vWorld.x > uClipMax.x || vWorld.z < uClipMin.y || vWorld.z > uClipMax.y)) discard;
        // The globe's far side (no terrain depth holds it back): a point of the sphere shows when the camera sees it
        if (uHorizon > 0.5 && dot(vWorld, cameraPosition) < dot(vWorld, vWorld)) discard;
        vec4 c = texture2D(uMap, vUv);
        if (c.a < 0.004) discard;
        gl_FragColor = vec4(c.rgb, c.a * uOpacity);
    }
`;

/** A lon/lat grid over the box (row 0 north, its uv v 0): cols × rows quads */
export function lonLatGrid(box, cols = 1, rows = 1) {
    const n = (cols + 1) * (rows + 1);
    const lonLat = new Float64Array(n * 2);
    const uv = new Float32Array(n * 2);
    let k = 0;
    for (let j = 0; j <= rows; j++) {
        for (let i = 0; i <= cols; i++) {
            lonLat[k * 2] = box.west + ((box.east - box.west) * i) / cols;
            lonLat[k * 2 + 1] = box.north - ((box.north - box.south) * j) / rows;
            uv[k * 2] = i / cols;
            uv[k * 2 + 1] = j / rows;
            k++;
        }
    }
    const index = new Uint32Array(cols * rows * 6);
    let q = 0;
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
            const a = j * (cols + 1) + i;
            const c = a + cols + 1;
            index.set([a, c, a + 1, a + 1, c, c + 1], q);
            q += 6;
        }
    }
    return { lonLat, uv, index };
}

export class ParticleDensityRenderer {
    /**
     * @param {THREE.Object3D} scene
     * @param {import('../../layers/grownGlobe.js').GlobeBoxClip} clip - The layer's cut at the globe's box
     */
    constructor(scene, clip) {
        this.clip = clip;
        this.grid = null;
        this.texture = null;
        this._mode = 'planar';
        this._visible = true;
        this._growth = 1;
        this.uniforms = {
            uMap: { value: null },
            uOpacity: { value: 1 },
            uClip: { value: 1 },
            uClipMin: { value: new THREE.Vector2(-0.5, -0.5) },
            uClipMax: { value: new THREE.Vector2(0.5, 0.5) },
            uHorizon: { value: 0 },
        };
        // The globe's: cut at its box and horizon instead of the plane's viewport (the map and opacity shared)
        this.sphereUniforms = { ...this.uniforms, uClip: { value: 0 }, uHorizon: { value: 1 } };
        this.planar = new THREE.Group();
        this.planar.name = 'particle-density-planar';
        this.sphere = new THREE.Group();
        this.sphere.name = 'particle-density-spherical';
        scene.add(this.planar, this.sphere);
        this._materials = [];
        this.meshes = { planar: null, spherical: null };
        this._show();
    }

    /** The map's grid (particleDensity.js densityGrid): its texture and meshes, those before freed */
    setGrid(grid) {
        this._free();
        this.grid = grid;
        const data = new Uint8Array(grid.nLon * grid.nLat * 4);
        const texture = new THREE.DataTexture(data, grid.nLon, grid.nLat);
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        texture.needsUpdate = true;
        this.texture = texture;
        this.uniforms.uMap.value = texture;
        const { west, east, south, north } = grid.box;
        const cols = Math.max(2, Math.ceil((east - west) / GLOBE_STEP));
        const rows = Math.max(2, Math.ceil((north - south) / GLOBE_STEP));
        this.meshes.planar = this._mesh(lonLatGrid(grid.box), 'planar', this.uniforms);
        this.meshes.spherical = this._mesh(lonLatGrid(grid.box, cols, rows), 'spherical', this.sphereUniforms);
        this.planar.add(this.meshes.planar);
        this.sphere.add(this.meshes.spherical);
    }

    /** The map's colours now (RGBA bytes, row 0 north: particleDensity.js densityTexels) */
    setTexels(texels) {
        if (!this.texture) return;
        this.texture.image.data.set(texels);
        this.texture.needsUpdate = true;
    }

    /** On the plane in lon/lat units (the group places them), on the globe on the unit sphere (its group scales it) */
    _mesh(part, mode, uniforms) {
        const n = part.lonLat.length / 2;
        const pos = new Float32Array(n * 3);
        for (let k = 0; k < n; k++) {
            const lon = part.lonLat[k * 2];
            const lat = part.lonLat[k * 2 + 1];
            if (mode === 'planar') pos.set([lon, 0, -lat], k * 3);
            else lonLatToSphere(lon, lat, 1, pos, k * 3);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(part.uv, 2));
        geometry.setIndex(new THREE.BufferAttribute(part.index, 1));
        const material = new THREE.ShaderMaterial({
            uniforms,
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            transparent: true,
            depthWrite: false,
            depthTest: true,
            side: THREE.DoubleSide,
        });
        if (mode === 'spherical') this.clip?.patch(material);
        this._materials.push(material);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = `particle-density-${mode}`;
        mesh.renderOrder = ORDER;
        mesh.frustumCulled = false;
        return mesh;
    }

    /**
     * Placed as the layer is: the plane's group maps lon/lat to the data viewport (nothing outside it), the globe's
     * scales the unit sphere to a metre above sea level, the globe's growth in.
     * @param {{mode: string, view: Object|null, exaggeration: {surface: number, depth: number}, growth: number}} at
     */
    place({ mode, view, exaggeration, growth }) {
        this._mode = mode;
        this._growth = growth;
        this.sphere.scale.setScalar(grownRadius(placedR(LIFT_M, exaggeration), growth));
        this.sphere.updateMatrixWorld(true);
        if (view) {
            const lonRange = view.lonMax - view.lonMin;
            const latRange = view.latMax - view.latMin;
            const sx = view.scaleX / lonRange;
            const sz = view.scaleZ / latRange;
            this.planar.scale.set(sx, 1, sz);
            this.planar.position.set(
                -(view.lonMin + lonRange / 2) * sx,
                placedY(LIFT_M, exaggeration),
                (view.latMax - latRange / 2) * sz
            );
            this.planar.updateMatrixWorld(true);
            this.uniforms.uClipMin.value.set(-view.scaleX / 2, -view.scaleZ / 2);
            this.uniforms.uClipMax.value.set(view.scaleX / 2, view.scaleZ / 2);
        }
        this._show();
    }

    setVisible(visible) {
        this._visible = !!visible;
        this._show();
    }

    setOpacity(opacity) {
        this.uniforms.uOpacity.value = opacity;
    }

    _show() {
        this.planar.visible = this._visible && this._mode === 'planar';
        this.sphere.visible = this._visible && this._mode !== 'planar';
    }

    /** The mesh the pointer can hover now, or none */
    hoverTarget() {
        if (!this._visible || !this.grid) return null;
        return this._mode === 'planar' ? this.meshes.planar : this.meshes.spherical;
    }

    /**
     * Where a hover hit the map: [lon, lat], or null where it does not show (outside the data viewport, the globe's
     * far side or outside its box).
     */
    lonLatOf(point, camera) {
        if (this._mode === 'planar') {
            const lo = this.uniforms.uClipMin.value;
            const hi = this.uniforms.uClipMax.value;
            if (point.x < lo.x || point.x > hi.x || point.z < lo.y || point.z > hi.y) return null;
            const local = this.planar.worldToLocal(_v.copy(point));
            return [local.x, -local.z];
        }
        const R = grownRadius(GLOBE_R.dem, this._growth);
        if (camera && point.dot(camera.position) < R * R) return null;
        if (this.clip && !this.clip.hasAt(point.x, point.y, point.z)) return null;
        return [Math.atan2(point.x, point.z) / DEG, Math.asin(point.y / point.length()) / DEG];
    }

    _free() {
        for (const group of [this.planar, this.sphere]) {
            for (const child of [...group.children]) {
                child.geometry?.dispose();
                group.remove(child);
            }
        }
        for (const m of this._materials) m.dispose();
        this._materials = [];
        this.texture?.dispose();
        this.texture = null;
        this.meshes = { planar: null, spherical: null };
    }

    dispose() {
        this._free();
        this.planar.removeFromParent();
        this.sphere.removeFromParent();
    }
}
