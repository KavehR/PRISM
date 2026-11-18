/**
 * WaveFansLayer.js — Layer of a wave-fans dataset (C6 World Tsunami Risk;
 * Kaveh 2026-11-11: "an overlay of the 2D triangular shape of the wave
 * triggered, and colored by a color-cycled-looped transparent (0% opacity) to
 * red (60%-80% opacity) ramp, when approaching the coasts ... completed by 3
 * or 4 overlayed flashing red arrows"; 2026-11-12, "C: real wave speed"):
 * each tsunami's fronts leaving its moved plate for the coasts it floods
 * worst, at the speed of a long wave over the real seafloor
 * (tools/tsunami/fronts.mjs, origins.mjs: waves.json and fronts.bin): red
 * bands at the wave's own times, slowing and bunching over the shelves and
 * bending round islands, clear at the plate and up to 70 % red as each reaches
 * its coast; the plate pulses red as each band leaves it; arrows flash in
 * turn. A metre above sea level under the shared exaggeration, on the plane
 * (inside the data viewport only) and on the globe: the land hides them. The
 * animation asks for 30 frames a second at most, one timer for every wave
 * layer (Kaveh 2026-11-12, "Cap at 30 frames/s"). Hovering a wave or an arrow
 * names its earthquake as the faults' tooltip does (Kaveh 2026-11-11: "make
 * the triangles name their earthquake"), any other wave over the point after.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { featureTooltipHTML } from '../../ui/providers/GeoTectonicTooltipProvider.js';
import { dataUrl } from '../../utils/appUrls.js';
import { GLOBE_R, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { createLogger } from '../../utils/Logger.js';
import { placedR, placedY } from '../../utils/placement.js';
import { GlobeBoxClip, grownRadius } from '../../layers/grownGlobe.js';
import { datasetOpacity } from '../../layers/common.js';
import { arrowShape, boxGrid, fansAt, frontPlanes, frontTexels, unwrapLon } from './fanShapes.js';

const log = createLogger('WaveFansLayer');

const FORMAT = 'prism-tsunami-waves/v2';
const RED = new THREE.Color(0xd62020);
const PEAK = 0.7; // opacity at the coast (Kaveh: 60–80 %)
const LOOP_S = 2.4; // seconds for a band to travel a third of the way to the coasts it reaches last
const FLASH_S = 1.6; // seconds for the arrows' round
const LIFT_M = 1; // metres above sea level: land higher hides them
const SHOWN_FROM = 0.15; // nearer the plate the bands are all but clear: no tooltip there
const RED_HEX = 0xd62020; // the tooltip's title, as the faults'
const FRAME_MS = 1000 / 30; // the animation's frames: 30 a second at most
const GLOBE_STEP = 2; // degrees between the globe grid's lines
const DEG = Math.PI / 180;
const _v = new THREE.Vector3();
// Drawn with the terrain (its tiles 1), before the depth clear (2, SceneFactory) that frees later layers from it
const FAN_ORDER = 1.5;
const ARROW_ORDER = 1.6;

const VERTEX = /* glsl */ `
    attribute float along;
    varying float vAlong;
    varying vec2 vUv;
    varying vec3 vWorld;
    void main() {
        vAlong = along;
        vUv = uv;
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
    }
`;

const CLIP = /* glsl */ `
    uniform float uClip;
    uniform vec2 uClipMin;
    uniform vec2 uClipMax;
    varying vec3 vWorld;
    bool outside() {
        return uClip > 0.5 && (vWorld.x < uClipMin.x || vWorld.x > uClipMax.x || vWorld.z < uClipMin.y || vWorld.z > uClipMax.y);
    }
`;

/**
 * The fronts: bands at the wave's own time (r: its time ÷ its reach, 255 = uAlongMax), three across the way
 * to the coasts it reaches last, each reddening as it nears its coast (a: how far along its way to the nearest
 * of them), inside the water it crosses (g); the moved plate (b) red as each band leaves it. Crests with clear
 * water between them (the triangles' bands kept a third of their red between: over a basin of many waves and
 * coasts, a red veil).
 */
const FAN_FRAGMENT = /* glsl */ `
    uniform sampler2D uFront;
    uniform float uAlongMax;
    uniform float uTime;
    uniform float uOpacity;
    uniform vec3 uColor;
    varying vec2 vUv;
    ${CLIP}
    void main() {
        if (outside()) discard;
        vec4 f = texture2D(uFront, vUv);
        float phase = uTime / ${LOOP_S.toFixed(2)};
        float band = pow(0.5 + 0.5 * cos(6.2831853 * (f.r * uAlongMax * 3.0 - phase)), 3.0);
        float wave = ${PEAK.toFixed(2)} * smoothstep(0.0, 1.0, f.a) * band * f.g;
        float pulse = 0.5 + 0.5 * cos(6.2831853 * phase);
        float plate = (0.1 + 0.45 * pow(pulse, 4.0)) * f.b;
        float a = 1.0 - (1.0 - wave) * (1.0 - plate);
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a * uOpacity);
    }
`;

// Each arrow lit in turn (`along` holds its place in the round: i / n)
const ARROW_FRAGMENT = /* glsl */ `
    uniform float uTime;
    uniform float uOpacity;
    uniform vec3 uColor;
    varying float vAlong;
    ${CLIP}
    void main() {
        if (outside()) discard;
        float t = fract(uTime / ${FLASH_S.toFixed(2)} - vAlong);
        float flash = smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.3, 0.5, t));
        gl_FragColor = vec4(uColor, (0.3 + 0.7 * flash) * uOpacity);
    }
`;

/** The wave layers animating now: one timer asks their frames, 30 a second at most. */
const animated = new Set();
let frameTimer = null;

function animate(layer, on) {
    if (on) animated.add(layer);
    else animated.delete(layer);
    if (animated.size && !frameTimer) {
        frameTimer = setInterval(() => {
            for (const l of animated) l.host.requestRender?.(1);
        }, FRAME_MS);
    } else if (!animated.size && frameTimer) {
        clearInterval(frameTimer);
        frameTimer = null;
    }
}

/** A response's body inflated (deflate-raw, as origins.mjs writes the fronts). */
async function inflate(res) {
    return new Response(res.body.pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
}

/** @returns {WaveFansLayer} */
export function createWaveFansLayer(dataset, host) {
    return new WaveFansLayer(dataset, host);
}

class WaveFansLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this._visible = true;
        this._mode = 'planar';
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        this.uniforms = {
            uTime: { value: 0 },
            uOpacity: { value: datasetOpacity(dataset, 1) },
            uColor: { value: RED.clone() },
            uAlongMax: { value: 2 },
            uClip: { value: 1 },
            uClipMin: { value: new THREE.Vector2(-0.5, -0.5) },
            uClipMax: { value: new THREE.Vector2(0.5, 0.5) },
        };
        // The globe needs no viewport clipping: its own uniforms, sharing time, opacity and colour; it is cut at
        // the globe's data viewport box instead (its sphere materials), its lift over the globe's growth
        this.sphereUniforms = { ...this.uniforms, uClip: { value: 0 } };
        this._globeClip = new GlobeBoxClip();
        this._growth = 1;
        this.planar = new THREE.Group();
        this.planar.name = 'wave-fans-planar';
        this.sphere = new THREE.Group();
        this.sphere.name = 'wave-fans-spherical';
        host.scene?.add(this.planar);
        host.scene?.add(this.sphere);
        this._materials = [];
        this._textures = [];
        this._show();
        /** Resolves true once the waves are drawn, false when they could not load. */
        this.ready = this._load().catch((err) => {
            log.warn(`Waves of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _load() {
        const path = this.dataset.dataSource?.path;
        if (!path) return false;
        // Asked again each time: waves.json and fronts.bin are rebuilt together, a cached old one would not match
        const res = await fetch(dataUrl(path), { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
        const json = await res.json();
        if (json.format !== FORMAT) throw new Error(`${path}: not ${FORMAT}`);
        // The rasters, beside it
        const file = path.replace(/[^/]*$/, json.fronts.file);
        const bin = await fetch(dataUrl(file), { cache: 'no-cache' });
        if (!bin.ok) throw new Error(`HTTP ${bin.status} for ${file}`);
        const buffer = await inflate(bin);
        if (buffer.byteLength !== json.fronts.bytes)
            throw new Error(`${file}: ${buffer.byteLength} bytes, not ${json.fronts.bytes}`);
        if (this._disposed) return false;
        this.uniforms.uAlongMax.value = json.fronts.aMax;
        this.fans = json.fans.map((fan) => ({ ...fan, front: frontPlanes(buffer, fan) }));
        // Its tooltip's "the worst of …": the file's words (the potential set competes with the recorded)
        this._worstOf = json.worstOf ?? (json.events ? `the ${json.events}` : 'all');
        this.dataset._fanCount = this.fans.length;
        this._build();
        animate(this, this._visible);
        this.host.requestRender?.(2);
        return true;
    }

    /** Both projections' meshes: each wave over its box (its texture), then the arrows above them. */
    _build() {
        const arrowParts = [];
        this._arrowFan = []; // each arrow's wave, in the arrows' order
        this._meshes = { planar: { fans: [], arrows: null }, spherical: { fans: [], arrows: null } };
        this.fans.forEach((fan, k) => {
            const texture = new THREE.DataTexture(frontTexels(fan.front), fan.front.cols, fan.front.rows);
            texture.magFilter = THREE.LinearFilter;
            texture.minFilter = THREE.LinearFilter;
            texture.generateMipmaps = false;
            texture.needsUpdate = true;
            this._textures.push(texture);
            const [west, south, east, north] = fan.box;
            const globe = boxGrid(
                fan.box,
                Math.max(2, Math.min(64, Math.ceil((east - west) / GLOBE_STEP))),
                Math.max(2, Math.min(64, Math.ceil((north - south) / GLOBE_STEP)))
            );
            for (const [mode, group, uniforms, grid] of [
                ['planar', this.planar, this.uniforms, boxGrid(fan.box)],
                ['spherical', this.sphere, this.sphereUniforms, globe],
            ]) {
                const mesh = this._mesh(
                    grid,
                    FAN_FRAGMENT,
                    { ...uniforms, uFront: { value: texture } },
                    mode,
                    FAN_ORDER
                );
                this._meshes[mode].fans.push(mesh);
                group.add(mesh);
            }
            const ref = (west + east) / 2;
            const n = fan.arrows.length;
            fan.arrows.forEach((arrow, i) => {
                const shape = arrowShape({ ...arrow, at: [unwrapLon(arrow.at[0], ref), arrow.at[1]] });
                arrowParts.push({ ...shape, phase: i / n });
                this._arrowFan.push(k);
            });
        });
        const arrows = merge(arrowParts);
        for (const [mode, group, uniforms] of [
            ['planar', this.planar, this.uniforms],
            ['spherical', this.sphere, this.sphereUniforms],
        ]) {
            this._meshes[mode].arrows = this._mesh(arrows, ARROW_FRAGMENT, uniforms, mode, ARROW_ORDER);
            group.add(this._meshes[mode].arrows);
        }
        this._applyViewport();
    }

    // Hover: the earthquake of the wave (or arrow) under the pointer, as the faults' tooltip names it
    hoverTargets() {
        const m = this._visible && this._meshes?.[this._mode];
        return m ? [...m.fans, m.arrows] : [];
    }

    /**
     * Where the wave shows (inside the data viewport, the globe's near side, not under land, past its clear
     * start, or on its moved plate): its earthquake, magnitude and place; the others over the same point after.
     */
    hoverInfo(hit) {
        const p = hit.point;
        let lon, lat;
        if (this._mode === 'planar') {
            const lo = this.uniforms.uClipMin.value,
                hi = this.uniforms.uClipMax.value;
            if (p.x < lo.x || p.x > hi.x || p.z < lo.y || p.z > hi.y) return null;
            const local = this.planar.worldToLocal(_v.copy(p));
            lon = local.x;
            lat = -local.z;
        } else {
            const camera = this.host.camera?.();
            const R = grownRadius(GLOBE_R.dem, this._growth);
            if (camera && p.dot(camera.position) < R * R) return null;
            if (!this._globeClip.hasAt(p.x, p.y, p.z)) return null;
            lon = Math.atan2(p.x, p.z) / DEG;
            lat = Math.asin(p.y / p.length()) / DEG;
        }
        const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
        if (this.host.terrain?.elevationAt(wrapped, lat) > LIFT_M) return null;
        const own =
            hit.object === this._meshes[this._mode]?.arrows ? this._arrowFan[Math.floor(hit.faceIndex / 3)] : null;
        const here = fansAt(this.fans, lon, lat, SHOWN_FROM).map((f) => f.index);
        const order = own == null ? here : [own, ...here.filter((k) => k !== own)];
        if (!order.length) return null;
        const [first, ...others] = order.map((k) => this.fans[k]);
        // One decimal, as the faults' tooltips (Kaveh 2026-11-12, "Always one decimal": Mw 9.0, not Mw 9)
        const mw = (v) => `Mw ${Number(v).toFixed(1)}`;
        const properties = {
            Earthquake: first.event,
            Magnitude: mw(first.mw),
            // A potential one's disputed value, just below (Kaveh 2026-11-11: "keep cautious value just below in the tooltip")
            Cautious: first.cautious != null ? mw(first.cautious) : null,
            Place: first.place ?? null,
            Coasts: first.coasts ?? null,
            Toward: `The coasts where its tsunami is the worst of ${this._worstOf}`,
            // The real wave's time (fronts.mjs): most of those coasts reached by then
            Arrival: first.minutes
                ? `About ${first.minutes} minute${first.minutes === 1 ? '' : 's'} after the earthquake`
                : null,
        };
        if (others.length) properties.Also = others.map((f) => `${f.event} (${mw(f.mw)})`).join(', ');
        return featureTooltipHTML(null, { name: this.dataset.name }, { properties }, { color: RED_HEX });
    }

    /** A mesh of lon/lat vertices: on the plane in lon/lat units, on the globe on the unit sphere (their groups place them). */
    _mesh(part, fragmentShader, uniforms, mode, order) {
        const n = part.lonLat.length / 2;
        const pos = new Float32Array(n * 3);
        for (let k = 0; k < n; k++) {
            const lon = part.lonLat[k * 2],
                lat = part.lonLat[k * 2 + 1];
            if (mode === 'planar') pos.set([lon, 0, -lat], k * 3);
            else lonLatToSphere(lon, lat, 1, pos, k * 3);
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        if (part.uv) geom.setAttribute('uv', new THREE.BufferAttribute(part.uv, 2));
        geom.setAttribute('along', new THREE.BufferAttribute(part.along ?? new Float32Array(n), 1));
        geom.setIndex(new THREE.BufferAttribute(part.index, 1));
        const material = new THREE.ShaderMaterial({
            uniforms,
            vertexShader: VERTEX,
            fragmentShader,
            transparent: true,
            depthWrite: false,
            depthTest: true,
            side: THREE.DoubleSide,
        });
        this._materials.push(material);
        if (mode === 'spherical') this._globeClip.patch(material);
        const mesh = new THREE.Mesh(geom, material);
        mesh.renderOrder = order;
        mesh.frustumCulled = false;
        return mesh;
    }

    setVisible(visible) {
        this._visible = !!visible;
        this._show();
        animate(this, this._visible && !!this.fans);
        this.host.requestRender?.(2);
    }

    setProjection(mode) {
        this._mode = mode;
        this._globeClip.set(this._globeClip.box, mode === 'spherical');
        this._show();
        this.host.requestRender?.(2);
    }

    /** The globe grown k times: its lift over k. */
    setGrowth(k) {
        this._growth = k;
        this._applyViewport();
    }

    /** The globe's data viewport box: the waves only inside it. */
    setGlobeBox(box) {
        this._globeClip.set(box, this._mode === 'spherical');
        this.host.requestRender?.(2);
    }

    _show() {
        this.planar.visible = this._visible && this._mode === 'planar';
        this.sphere.visible = this._visible && this._mode === 'spherical';
    }

    setViewport(view) {
        this._view = view;
        this._applyViewport();
    }

    /**
     * The plane's group maps lon/lat to the scene as the data viewport does
     * (outside it, nothing shows), LIFT_M above sea level; the globe's
     * group scales the unit sphere to the same height.
     */
    _applyViewport() {
        const lift = placedY(LIFT_M, this._exag);
        this.sphere.scale.setScalar(grownRadius(placedR(LIFT_M, this._exag), this._growth));
        this.sphere.updateMatrixWorld(true);
        const v = this._view;
        if (v) {
            const lonRange = v.lonMax - v.lonMin,
                latRange = v.latMax - v.latMin;
            const sx = v.scaleX / lonRange,
                sz = v.scaleZ / latRange;
            this.planar.scale.set(sx, 1, sz);
            this.planar.position.set(-(v.lonMin + lonRange / 2) * sx, lift, (v.latMax - latRange / 2) * sz);
            this.planar.updateMatrixWorld(true);
            this.uniforms.uClipMin.value.set(-v.scaleX / 2, -v.scaleZ / 2);
            this.uniforms.uClipMax.value.set(v.scaleX / 2, v.scaleZ / 2);
        }
        this.host.requestRender?.(2);
    }

    // A metre above sea level, under the surface exaggeration
    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this._applyViewport();
    }

    setOpacity(opacity) {
        this.uniforms.uOpacity.value = opacity;
        this.host.requestRender?.(2);
    }

    // Drawn with the terrain, whatever the Outliner's order: the land hides them
    setRenderOrder() {}

    getBounds() {
        return { west: -180, east: 180, south: -60, north: 70 };
    }

    /** Per rendered frame: the bands and arrows move (the frames themselves: the shared 30-a-second timer). */
    tick() {
        if (!this._visible || !this.fans) return;
        this.uniforms.uTime.value = performance.now() / 1000;
    }

    dispose() {
        this._disposed = true;
        animate(this, false);
        for (const group of [this.planar, this.sphere]) {
            group.traverse((o) => o.geometry?.dispose());
            group.parent?.remove(group);
        }
        for (const m of this._materials) m.dispose();
        for (const t of this._textures) t.dispose();
        this.host.requestRender?.(2);
    }
}

/** Parts (lon/lat pairs, their phase in the round, triangle indices) as one. */
function merge(parts) {
    const n = parts.reduce((s, p) => s + p.lonLat.length / 2, 0);
    const m = parts.reduce((s, p) => s + p.index.length, 0);
    const lonLat = new Float64Array(n * 2),
        along = new Float32Array(n),
        index = new Uint32Array(m);
    let v = 0,
        i = 0;
    for (const p of parts) {
        lonLat.set(p.lonLat, v * 2);
        along.fill(p.phase, v, v + p.lonLat.length / 2);
        for (let k = 0; k < p.index.length; k++) index[i + k] = p.index[k] + v;
        v += p.lonLat.length / 2;
        i += p.index.length;
    }
    return { lonLat, along, index };
}
