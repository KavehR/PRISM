/**
 * ParticleRenderer.js - The particles of a simulation run in two draw calls:
 * a dot each, coloured by a value it carries (a cross where it died, sized
 * on its own), and a trail fading over its last hours (fat lines: a width in
 * pixels). Their positions are computed on the CPU for the time shown, by
 * the vertical rule (metres × the frame factor × the exaggeration), never
 * under the ground of the reference terrain; on the planar map nothing is
 * drawn outside the data viewport.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { GRADIENT_WIDTH, rampLUT } from '../../utils/gradientRamp.js';
import { placedR, placedY } from '../../utils/placement.js';
import { grownRadius, inGlobeBox } from '../../layers/grownGlobe.js';

const TRAIL_SEGMENTS = 24; // however long, a trail is drawn in this many segments
const TRAIL_ALPHA = 0.85; // a trail's newest part; its oldest is clear
const PLANAR_LIFT = 0.0001; // as the vector features: just above the ground they follow
const GLOBE_LIFT = 0.002; // over the coarser globe relief
const PICK_MIN_PX = 6;
const PICK_PAD_PX = 3;
const NO_COLOUR = [0.97, 0.41, 0.63]; // particles that carry no colour value

const POINT_VERTEX = /* glsl */ `
    attribute vec3 aColor;
    attribute float aAlpha;
    attribute float aDead;
    uniform float uSize;
    uniform float uDeadSize;
    varying vec3 vColor;
    varying float vAlpha;
    varying float vDead;
    void main() {
        vColor = aColor;
        vAlpha = aAlpha;
        vDead = aDead;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aAlpha > 0.0 ? (aDead > 0.5 ? uDeadSize : uSize) : 0.0;
    }
`;

const POINT_FRAGMENT = /* glsl */ `
    uniform float uOpacity;
    varying vec3 vColor;
    varying float vAlpha;
    varying float vDead;
    void main() {
        if (vAlpha <= 0.0) discard;
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        if (vDead > 0.5) {
            // A cross: near either diagonal
            if (min(abs(p.x - p.y), abs(p.x + p.y)) * 0.7071 > 0.2) discard;
            gl_FragColor = vec4(vColor, vAlpha * uOpacity);
            return;
        }
        // A dot with a darker rim, seen on any ground
        gl_FragColor = vec4(r > 0.7 ? vColor * 0.4 : vColor, vAlpha * uOpacity);
    }
`;

export class ParticleRenderer {
    constructor() {
        this.root = new THREE.Group();
        this.root.name = 'particles';
        this.run = null; // TrajectoryLoader's run
        this.time = 0; // epoch ms shown
        this.view = null; // {lonMin, lonMax, latMin, latMax, scaleX, scaleZ}
        this.projection = 'planar';
        this.exaggeration = { surface: 1, depth: 1 };
        this.growth = 1; // the globe's growth: lifts and heights over it (grownGlobe.js)
        this.globeBox = null; // the globe's data viewport box cutting it (degrees), null: none
        this.terrain = null; // {elevationAt(lon, lat)}: the ground particles stay above
        this.trailSteps = 48; // records a trail spans
        this.shown = null; // Uint8Array: particle p drawn (its group's eye on)
        this.colour = null; // {values, min, max}: the value colouring the particles
        this._lut = null;
        this._ground = null; // signed metres under particle p at step k, NaN: not read yet
        this._at = { lon: 0, lat: 0, metres: 0, value: NaN, x: 0, y: 0, z: 0, inView: false };
        this._xyz = [0, 0, 0];
        this._trail = new Float32Array((TRAIL_SEGMENTS + 1) * 8); // per trail vertex: x y z r g b alpha inView

        this._pointMaterial = new THREE.ShaderMaterial({
            vertexShader: POINT_VERTEX,
            fragmentShader: POINT_FRAGMENT,
            uniforms: { uSize: { value: 7 }, uDeadSize: { value: 10 }, uOpacity: { value: 1 } },
            transparent: true,
            depthWrite: false,
        });
        this._trailMaterial = trailMaterial();
        this.points = new THREE.Points(new THREE.BufferGeometry(), this._pointMaterial);
        this.trails = new LineSegments2(trailGeometry(0), this._trailMaterial);
        // Their positions change with the time shown: never culled on stale bounds
        this.points.frustumCulled = false;
        this.trails.frustumCulled = false;
        this.points.name = 'particle-dots';
        this.trails.name = 'particle-trails';
        // After the DEM and its depth clear (SceneFactory), dots over trails
        this.trails.renderOrder = 10;
        this.points.renderOrder = 11;
        this.root.add(this.trails, this.points);
    }

    /** A run's particles, each drawn by default; the previous run's buffers freed. */
    setRun(run) {
        this.run = run;
        this.shown = new Uint8Array(run.count).fill(1);
        this._ground = new Float32Array(run.count * run.steps).fill(NaN);
        this.points.geometry.dispose();
        this.trails.geometry.dispose();
        this.points.geometry = particleGeometry(run.count);
        this.trails.geometry = trailGeometry(run.count * TRAIL_SEGMENTS);
    }

    /** @param {{position: number, color: string}[]} stops - The ramp over the colour value's min..max */
    setStops(stops) {
        this._lut = stops?.length ? rampLUT(stops) : null;
    }

    setPointSize(px) {
        this._pointMaterial.uniforms.uSize.value = px;
    }

    /** A dead particle's cross, sized apart from the living dots */
    setDeadSize(px) {
        this._pointMaterial.uniforms.uDeadSize.value = px;
    }

    /** The trails' width in pixels */
    setTrailWidth(px) {
        this._trailMaterial.linewidth = px;
    }

    /** The size of the canvas drawn into (CSS px): the trails' widths are measured on it */
    setResolution(width, height) {
        this._trailMaterial.resolution.set(width, height);
    }

    setOpacity(opacity) {
        this._pointMaterial.uniforms.uOpacity.value = opacity;
        this._trailMaterial.opacity = opacity;
    }

    /** The root group orders the layer among the others; inside it the dots stay over the trails. */
    setRenderOrder(order) {
        this.root.renderOrder = order;
    }

    /** The ground changed (another DEM, finer tiles): read again where the particles go. */
    resetGround() {
        this._ground?.fill(NaN);
    }

    /** Place every particle and its trail at the time shown. */
    update() {
        const run = this.run;
        if (!run || (this.projection === 'planar' && !this.view)) return;
        const pg = this.points.geometry.attributes;
        const tg = this.trails.geometry.attributes;
        const [position, colour, alpha, dead] = ['position', 'aColor', 'aAlpha', 'aDead'].map((n) => pg[n].array);
        // Per segment: its two ends' x y z, r g b, alpha
        const [trailPosition, trailColour, trailAlpha] = [
            tg.instanceStart.data,
            tg.instanceColorStart.data,
            tg.instanceAlpha,
        ].map((buffer) => buffer.array);
        alpha.fill(0);
        trailAlpha.fill(0);
        const at = this._at;
        const trail = this._trail;
        for (let p = 0; p < run.count; p++) {
            if (!this.shown[p] || run.last[p] < 0) continue;
            const s = (this.time - run.start[p]) / run.stepMs;
            if (!(s >= 0)) continue; // not released yet
            const died = run.death[p];
            // A living one without records left is gone (a dead one keeps its cross)
            if (died < 0 && s > run.last[p] + 1e-6) continue;
            const head = Math.min(s, died >= 0 ? died : run.last[p]);

            this._place(p, head);
            if (at.inView) {
                position[p * 3] = at.x;
                position[p * 3 + 1] = at.y;
                position[p * 3 + 2] = at.z;
                this._rgbInto(at.value, colour, p * 3);
                alpha[p] = 1;
                dead[p] = died >= 0 && s >= died ? 1 : 0;
            }

            // Its trail: its last hours up to now (up to where it died)
            const from = Math.max(0, s - this.trailSteps);
            if (!(this.trailSteps > 0) || !(head > from)) continue;
            for (let j = 0; j <= TRAIL_SEGMENTS; j++) {
                const step = from + ((head - from) * j) / TRAIL_SEGMENTS;
                this._place(p, step);
                const o = j * 8;
                trail[o] = at.x;
                trail[o + 1] = at.y;
                trail[o + 2] = at.z;
                this._rgbInto(at.value, trail, o + 3);
                trail[o + 6] = (TRAIL_ALPHA * (step - (s - this.trailSteps))) / this.trailSteps;
                trail[o + 7] = at.inView ? 1 : 0;
            }
            for (let j = 0; j < TRAIL_SEGMENTS; j++) {
                const a = j * 8;
                const b = a + 8;
                // A segment leaving the viewport is not drawn
                if (!trail[a + 7] || !trail[b + 7]) continue;
                const v = (p * TRAIL_SEGMENTS + j) * 2;
                for (let c = 0; c < 3; c++) {
                    trailPosition[v * 3 + c] = trail[a + c];
                    trailPosition[v * 3 + 3 + c] = trail[b + c];
                    trailColour[v * 3 + c] = trail[a + 3 + c];
                    trailColour[v * 3 + 3 + c] = trail[b + 3 + c];
                }
                trailAlpha[v] = trail[a + 6];
                trailAlpha[v + 1] = trail[b + 6];
            }
        }
        for (const name of Object.keys(pg)) pg[name].needsUpdate = true;
        for (const name of ['instanceStart', 'instanceColorStart', 'instanceAlpha']) tg[name].needsUpdate = true;
    }

    /**
     * Particle p at step s (fractional: between two records) into this._at:
     * lon, lat, metres (never under the ground), the colour value, scene x y z,
     * whether it is in the data viewport.
     */
    _place(p, s) {
        const run = this.run;
        const at = this._at;
        const k0 = Math.floor(s);
        const k1 = Math.min(k0 + 1, run.last[p]);
        const f = s - k0;
        const i0 = p * run.steps + k0;
        const i1 = p * run.steps + k1;
        const lerp = (values) => values[i0] + (values[i1] - values[i0]) * f;
        at.lon = lerp(run.lon);
        at.lat = lerp(run.lat);
        const own = run.altitude ? lerp(run.altitude) : 0;
        const ground = this._groundAt(p, f < 0.5 ? k0 : k1);
        at.metres = Number.isFinite(ground) ? Math.max(own, ground) : own;
        at.value = this.colour ? lerp(this.colour.values) : NaN;
        if (this.projection === 'planar') {
            const v = this.view;
            const lonRange = v.lonMax - v.lonMin;
            const latRange = v.latMax - v.latMin;
            at.inView = at.lon >= v.lonMin && at.lon <= v.lonMax && at.lat >= v.latMin && at.lat <= v.latMax;
            at.x = ((at.lon - v.lonMin) / lonRange - 0.5) * v.scaleX;
            at.y = placedY(at.metres, this.exaggeration) + PLANAR_LIFT;
            at.z = ((v.latMax - at.lat) / latRange - 0.5) * v.scaleZ;
        } else {
            const r = grownRadius(placedR(at.metres, this.exaggeration) + GLOBE_LIFT, this.growth);
            const xyz = lonLatToSphere(at.lon, at.lat, r, this._xyz);
            at.x = xyz[0];
            at.y = xyz[1];
            at.z = xyz[2];
            at.inView = inGlobeBox(this.globeBox, at.lon, at.lat);
        }
    }

    /** Ground under particle p at step k (read once per terrain), NaN without one */
    _groundAt(p, k) {
        if (!this.terrain) return NaN;
        const i = p * this.run.steps + k;
        let g = this._ground[i];
        if (Number.isNaN(g)) {
            g = this.terrain.elevationAt(this.run.lon[i], this.run.lat[i]);
            // Unknown ground stays unknown: asked again next time
            if (Number.isFinite(g)) this._ground[i] = g;
        }
        return g;
    }

    /** r, g, b (0..1) of a colour value written into out at offset */
    _rgbInto(value, out, offset) {
        const c = this.colour;
        const lut = this._lut;
        if (!lut || !c || !Number.isFinite(value)) {
            out[offset] = NO_COLOUR[0];
            out[offset + 1] = NO_COLOUR[1];
            out[offset + 2] = NO_COLOUR[2];
            return;
        }
        const t = Math.min(1, Math.max(0, (value - c.min) / (c.max - c.min || 1)));
        const k = Math.round(t * (GRADIENT_WIDTH - 1)) * 3;
        out[offset] = lut[k];
        out[offset + 1] = lut[k + 1];
        out[offset + 2] = lut[k + 2];
    }

    /**
     * The drawn particle nearest the pointer on screen.
     * @returns {{particle: number, distance: number}|null} distance in CSS px
     */
    pick(event, camera, rect) {
        if (!this.run || !this.root.visible) return null;
        const pg = this.points.geometry.attributes;
        const { uSize, uDeadSize } = this._pointMaterial.uniforms;
        const dpr = window.devicePixelRatio || 1;
        const mx = event.clientX - rect.left;
        const my = event.clientY - rect.top;
        const v = new THREE.Vector3();
        camera.updateMatrixWorld();
        this.root.updateMatrixWorld();
        let best = null;
        for (let p = 0; p < this.run.count; p++) {
            if (!(pg.aAlpha.array[p] > 0)) continue;
            v.fromArray(pg.position.array, p * 3)
                .applyMatrix4(this.root.matrixWorld)
                .project(camera);
            if (v.z < -1 || v.z > 1) continue;
            const dx = (1 + v.x) * (rect.width / 2) - mx;
            const dy = (1 - v.y) * (rect.height / 2) - my;
            const distance = Math.hypot(dx, dy);
            const size = pg.aDead.array[p] ? uDeadSize.value : uSize.value;
            const radius = Math.max(PICK_MIN_PX, size / (2 * dpr) + PICK_PAD_PX);
            if (distance < radius && (!best || distance < best.distance)) best = { particle: p, distance };
        }
        return best;
    }

    dispose() {
        this.root.removeFromParent();
        this.points.geometry.dispose();
        this.trails.geometry.dispose();
        this._pointMaterial.dispose();
        this._trailMaterial.dispose();
        this.run = null;
    }
}

/** A geometry of n vertices rewritten at each update: positions, colours, alphas, dead flags */
function particleGeometry(n) {
    const geometry = new THREE.BufferGeometry();
    const attribute = (size) =>
        new THREE.BufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', attribute(3));
    geometry.setAttribute('aColor', attribute(3));
    geometry.setAttribute('aAlpha', attribute(1));
    geometry.setAttribute('aDead', attribute(1));
    return geometry;
}

/** n fat-line segments rewritten at each update: their ends' positions and colours, an alpha at each end */
function trailGeometry(n) {
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(new Float32Array(n * 6));
    geometry.setColors(new Float32Array(n * 6));
    geometry.setAttribute('instanceAlpha', new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2));
    for (const name of ['instanceStart', 'instanceColorStart'])
        geometry.attributes[name].data.setUsage(THREE.DynamicDrawUsage);
    geometry.attributes.instanceAlpha.setUsage(THREE.DynamicDrawUsage);
    return geometry;
}

/** The trails' material: a width in pixels (LineMaterial), each segment fading from one end's alpha to the other's */
function trailMaterial() {
    const material = new LineMaterial({ vertexColors: true, transparent: true, depthWrite: false, linewidth: 1 });
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace(
            'void main() {',
            'attribute vec2 instanceAlpha;\nvarying float vTrailAlpha;\nvoid main() {\nvTrailAlpha = ( position.y < 0.5 ) ? instanceAlpha.x : instanceAlpha.y;'
        );
        shader.fragmentShader = shader.fragmentShader
            .replace('uniform float opacity;', 'uniform float opacity;\nvarying float vTrailAlpha;')
            .replace(
                'gl_FragColor = vec4( diffuseColor.rgb, alpha );',
                'if ( vTrailAlpha <= 0.0 ) discard;\ngl_FragColor = vec4( diffuseColor.rgb, alpha * vTrailAlpha );'
            );
    };
    return material;
}
