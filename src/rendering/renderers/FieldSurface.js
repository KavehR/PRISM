/**
 * FieldSurface.js - One grid of a 2-D field drawn as a coloured relief
 * surface: a plane (planar view) and a sphere segment (globe) sharing one
 * value texture. Shaders: src/rendering/shaders/iho/. The plane covers only
 * the part of the grid inside the view, so nothing is drawn outside the
 * data viewport.
 */
import * as THREE from 'three';
import { codeUrl } from '../../utils/appUrls.js';
import { GLOBE_R, lonLatToSphere } from '../../utils/CoordinateTransforms.js';

const DEG_TO_RAD = Math.PI / 180;
const MAX_SEGS = 512; // vertices per side at most: the shaders sample the texture per vertex
const SHADER_VERSION = 2; // browsers cache fetched files: bump with every shader change

let shaderSources = null;

/**
 * Values below this are no-data: the grid's no-data value plus a margin that
 * still separates it in float32 when it is huge (e.g. -3.4e38).
 */
export function noDataFloor(noData) {
    return noData + 1 + Math.abs(noData) * 1e-6;
}

/** @returns {Promise<{vert: string, sphereVert: string, frag: string}>} The surface shaders, fetched once per page */
export function loadFieldShaders() {
    if (!shaderSources) {
        shaderSources = Promise.all(
            ['surface.vert.glsl', 'surface-sphere.vert.glsl', 'surface.frag.glsl'].map(async (file) => {
                const res = await fetch(codeUrl(`src/rendering/shaders/iho/${file}?v=${SHADER_VERSION}`));
                if (!res.ok) throw new Error(`HTTP ${res.status} for ${file}`);
                return res.text();
            })
        ).then(([vert, sphereVert, frag]) => ({ vert, sphereVert, frag }));
        shaderSources.catch(() => (shaderSources = null)); // fetched again next time
    }
    return shaderSources;
}

export class FieldSurface {
    /**
     * @param {THREE.Object3D} parent
     * @param {{vert: string, sphereVert: string, frag: string}} shaders - loadFieldShaders()
     * @param {{nLon: number, nLat: number, bounds: {west, east, south, north}, noData: number}} grid
     * @param {THREE.Texture} ramp - Colour ramp (256 × 1)
     * @param {Float32Array} frame - Texture storage, nLon × nLat values, rows south → north
     *   (a single-frame grid passes its values; frames are copied in by setFrame)
     */
    constructor(parent, shaders, grid, ramp, frame) {
        const { nLon, nLat, bounds } = grid;
        this.parent = parent;
        this.bounds = { ...bounds };
        this.frame = frame;
        this.texture = new THREE.DataTexture(this.frame, nLon, nLat, THREE.RedFormat, THREE.FloatType);
        this.texture.minFilter = THREE.LinearFilter;
        this.texture.magFilter = THREE.LinearFilter;

        const shared = {
            elevationMap: { value: this.texture },
            rampTexture: { value: ramp },
            elevMin: { value: 0 },
            elevMax: { value: 1 },
            valueSign: { value: 1 },
            noDataValue: { value: noDataFloor(grid.noData) - 1 }, // the shaders test v < noDataValue + 1
            texSize: { value: new THREE.Vector2(nLon, nLat) },
            alphaMultiplier: { value: 1 },
        };
        // Each its own: the camera's light (setSun), the globe's Sun on the sphere, else the plane's light (zero)
        const material = (vertexShader, uniforms) =>
            new THREE.ShaderMaterial({
                uniforms: {
                    ...shared,
                    rescaleUp: { value: 0 },
                    rescaleDown: { value: 0 },
                    viewLight: { value: new THREE.Vector3() },
                    sunDirection: { value: new THREE.Vector3() },
                    ...uniforms,
                },
                vertexShader,
                fragmentShader: shaders.frag,
                side: THREE.DoubleSide,
                transparent: true,
                depthWrite: true,
            });

        const wSegs = Math.max(1, Math.min(MAX_SEGS, nLon));
        const hSegs = Math.max(1, Math.min(MAX_SEGS, Math.round((wSegs * nLat) / nLon)));
        this.planarMaterial = material(shaders.vert, {
            uvOffset: { value: new THREE.Vector2(0, 0) },
            uvScale: { value: new THREE.Vector2(1, 1) },
        });
        this.planar = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, wSegs, hSegs), this.planarMaterial);
        this.planar.rotation.x = -Math.PI / 2; // local z (displacement) = world up

        const { west, east, south, north } = this.bounds;
        this.sphereMaterial = material(shaders.sphereVert, {
            sphereRadius: { value: GLOBE_R.field },
            lonStart: { value: west * DEG_TO_RAD },
            lonLength: { value: (east - west) * DEG_TO_RAD },
            latStart: { value: south * DEG_TO_RAD },
            latLength: { value: (north - south) * DEG_TO_RAD },
        });
        const sphereGeom = sphereSegmentGeometry(west, east, south, north, wSegs, hSegs, GLOBE_R.field);
        this.sphere = new THREE.Mesh(sphereGeom, this.sphereMaterial);

        for (const mesh of [this.planar, this.sphere]) {
            mesh.frustumCulled = false;
            mesh.visible = false;
            parent.add(mesh);
        }
        this._shown = false;
        this._mode = 'planar';
        this._inView = false;
    }

    /** @param {Float32Array} values - One frame, nLon × nLat */
    setFrame(values) {
        if (values.buffer !== this.frame.buffer || values.byteOffset !== this.frame.byteOffset) this.frame.set(values);
        this.texture.needsUpdate = true;
    }

    /**
     * Vertical rule: heights (values × sign, metres) lift by `up` above 0 and
     * by `down` below; `globeUp`/`globeDown` likewise on the globe (0 = flat).
     */
    setLift(sign, up, down, globeUp, globeDown) {
        for (const m of [this.planarMaterial, this.sphereMaterial]) m.uniforms.valueSign.value = sign;
        this.planarMaterial.uniforms.rescaleUp.value = up;
        this.planarMaterial.uniforms.rescaleDown.value = down;
        this.sphereMaterial.uniforms.rescaleUp.value = globeUp;
        this.sphereMaterial.uniforms.rescaleDown.value = globeDown;
    }

    /** Heights mapped across the colour ramp. */
    setColourRange(min, max) {
        this.planarMaterial.uniforms.elevMin.value = min;
        this.planarMaterial.uniforms.elevMax.value = max;
    }

    setRamp(texture) {
        this.planarMaterial.uniforms.rampTexture.value = texture;
    }

    setOpacity(opacity) {
        this.planarMaterial.uniforms.alphaMultiplier.value = opacity;
    }

    /**
     * The scene's light on the surface: from the camera (`view`, the camera's frame: the reference terrain's Lighting
     * Mode "From Camera", Kaveh 2026-11-16), else the globe's Sun on the sphere segment (`direction`, world frame,
     * Kaveh 2026-11-14), else its light fixed on the view as on the plane.
     * @param {{direction: THREE.Vector3|null, view: THREE.Vector3|null}|null} sun
     */
    setSun(sun) {
        const s = this.sphereMaterial.uniforms.sunDirection.value;
        if (sun?.direction) s.copy(sun.direction);
        else s.set(0, 0, 0);
        for (const m of [this.planarMaterial, this.sphereMaterial]) {
            const v = m.uniforms.viewLight.value;
            if (sun?.view) v.copy(sun.view);
            else v.set(0, 0, 0);
        }
    }

    /** Planar placement in the view; the plane covers the part of the grid inside it. */
    setView(view) {
        const b = this.bounds;
        const w = Math.max(b.west, view.lonMin);
        const e = Math.min(b.east, view.lonMax);
        const s = Math.max(b.south, view.latMin);
        const n = Math.min(b.north, view.latMax);
        this._inView = e > w && n > s;
        if (this._inView) {
            const lonR = view.lonMax - view.lonMin;
            const latR = view.latMax - view.latMin;
            this.planar.position.set(
                (((w + e) / 2 - view.lonMin) / lonR - 0.5) * view.scaleX,
                0,
                ((view.latMax - (s + n) / 2) / latR - 0.5) * view.scaleZ
            );
            this.planar.scale.set(((e - w) / lonR) * view.scaleX, ((n - s) / latR) * view.scaleZ, 1);
            const u = this.planarMaterial.uniforms;
            u.uvOffset.value.set((w - b.west) / (b.east - b.west), (s - b.south) / (b.north - b.south));
            u.uvScale.value.set((e - w) / (b.east - b.west), (n - s) / (b.north - b.south));
        }
        this._apply();
    }

    /** @param {boolean} shown - Layer and tile visible (and, for timed tiles, on at this time) */
    setShown(shown, mode) {
        this._shown = shown;
        this._mode = mode;
        this._apply();
    }

    _apply() {
        this.planar.visible = this._shown && this._mode === 'planar' && this._inView;
        this.sphere.visible = this._shown && this._mode === 'spherical';
    }

    /** @returns {THREE.Mesh|null} The mesh drawn in the current projection */
    get shownMesh() {
        if (this.planar.visible) return this.planar;
        return this.sphere.visible ? this.sphere : null;
    }

    /** @returns {number} Bytes of the value texture */
    get textureBytes() {
        return this.frame.byteLength;
    }

    dispose() {
        for (const mesh of [this.planar, this.sphere]) {
            this.parent.remove(mesh);
            mesh.geometry.dispose();
            mesh.material.dispose();
        }
        this.texture.dispose();
    }
}

/**
 * Sphere-segment geometry over a geographic box: vertices on the globe of
 * radius `radius`, UVs as the plane's (u west → east, v south → north).
 */
export function sphereSegmentGeometry(west, east, south, north, wSegs, hSegs, radius) {
    const nVW = wSegs + 1;
    const nVH = hSegs + 1;
    const count = nVW * nVH;
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    for (let j = 0; j < nVH; j++) {
        const v = j / hSegs;
        const lat = south + v * (north - south);
        for (let i = 0; i < nVW; i++) {
            const u = i / wSegs;
            const idx = j * nVW + i;
            lonLatToSphere(west + u * (east - west), lat, radius, positions, idx * 3);
            uvs[idx * 2] = u;
            uvs[idx * 2 + 1] = v;
        }
    }
    const IndexArray = count > 65535 ? Uint32Array : Uint16Array;
    const indices = new IndexArray(wSegs * hSegs * 6);
    let io = 0;
    for (let j = 0; j < hSegs; j++) {
        for (let i = 0; i < wSegs; i++) {
            const a = j * nVW + i;
            const c = a + nVW;
            indices.set([a, c, a + 1, a + 1, c, c + 1], io);
            io += 6;
        }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    return geom;
}
