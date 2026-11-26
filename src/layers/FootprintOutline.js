/**
 * FootprintOutline.js - A layer's data footprint, shown while its Outliner row is hovered (Kaveh 2026-11-26, "build me
 * a small function that highlight the extents of a layer when I hover it in the Outliner, with pulsing shape's borders
 * (one or 2 pixels wide)", "Its data footprint"): its outline's segments (footprint.js) on the ground, the terrain's
 * height there, sea floor included, under the shared exaggeration; 1 px wide, its opacity pulsing; its dataset
 * selected, a steady red outline (Kaveh 2026-11-26, "make the outline 1px wide", "if the layer is selected, keep a red
 * outline on it"); never hidden by the terrain. On the plane inside the data viewport only, on the globe inside its box and on its near side (a plane
 * at the horizon, moved with the camera each frame), as FloodOutlinesLayer.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { GLOBE_R, lonLatToSphere } from '../utils/CoordinateTransforms.js';
import { FinestGround, placedR, placedY, placementMetres } from '../utils/placement.js';
import { followTerrain } from './common.js';
import { FAT_LINE_POINT, GlobeBoxClip, grownRadius } from './grownGlobe.js';

/** Its colour while its Outliner row is hovered: PRISM's hover highlight */
export const OUTLINE_COLOR = 0xffcc44;
/** Its colour while its dataset is selected */
export const SELECTED_COLOR = 0xff3b30;
/** Its width, px */
export const OUTLINE_WIDTH = 1;
/** A pulse's period while hovered, s: its opacity from 1 to OPACITY_LOW and back */
export const PULSE_S = 1.2;
const OPACITY_LOW = 0.25;
const ORDER = 100000; // drawn after every layer
const PLANAR_LIFT = 0.00005; // world units over the ground
const GLOBE_LIFT = 0.0003; // over the coarser globe relief

export class FootprintOutline {
    /**
     * @param {Object} host - LayerList host (scene, terrain, camera, requestRender)
     * @param {string} name - Its groups' names (a dataset id)
     */
    constructor(host, name) {
        this.host = host;
        this._mode = 'planar';
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        this._growth = 1;
        this._hovered = false;
        this._selected = false;
        this._lonLat = null;
        this._heights = null;
        this._ground = new FinestGround();
        this._geometry = null;
        // The plane's edges (world units, set with the view); the globe's near side: p·ĉ ≥ R²/|c|
        this._clip = [
            new THREE.Plane(new THREE.Vector3(1, 0, 0), 0.5),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0.5),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), 0.5),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.5),
        ];
        this._horizon = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
        this._globeClip = new GlobeBoxClip();
        this._planarMaterial = this._material(true);
        this._sphereMaterial = this._material(false);
        this.planar = new THREE.Group();
        this.planar.name = `footprint-planar-${name}`;
        this.sphere = new THREE.Group();
        this.sphere.name = `footprint-spherical-${name}`;
        host.scene?.add(this.planar);
        host.scene?.add(this.sphere);
        this._show();
        // Finer terrain tiles: the outline on the ground again, while it shows
        this._follow = followTerrain(
            host.terrain,
            () => this._place(true),
            () => this.shown
        );
    }

    _material(planar) {
        const m = new LineMaterial({
            color: OUTLINE_COLOR,
            linewidth: OUTLINE_WIDTH,
            transparent: true,
            opacity: 1,
            depthTest: false,
            depthWrite: false,
        });
        m.clippingPlanes = planar ? this._clip : [this._horizon];
        if (!planar) this._globeClip.patch(m, FAT_LINE_POINT);
        return m;
    }

    /** @returns {number} Its segments */
    get segments() {
        return this._lonLat ? this._lonLat.length / 4 : 0;
    }

    /** @returns {boolean} Whether it shows (hovered or selected) */
    get shown() {
        return this._hovered || this._selected;
    }

    /** @returns {boolean} Whether it shows as hovered (else as selected) */
    get hovered() {
        return this._hovered;
    }

    /** @returns {number} Its opacity now (pulsing while hovered) */
    get opacity() {
        return this._planarMaterial.opacity;
    }

    /** @returns {number} Its colour now (hex) */
    get color() {
        return this._planarMaterial.color.getHex();
    }

    /** @param {Float64Array} lonLat - Its segments' ends, lon and lat each, degrees (footprintSegments) */
    setSegments(lonLat) {
        this._clear();
        this._lonLat = lonLat;
        this._heights = new Float32Array(lonLat.length / 2);
        this._ground = new FinestGround();
        if (!this.segments) return;
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(new Float32Array(this.segments * 6));
        this._geometry = geometry;
        for (const [group, material] of [
            [this.planar, this._planarMaterial],
            [this.sphere, this._sphereMaterial],
        ]) {
            const mesh = new LineSegments2(geometry, material);
            mesh.frustumCulled = false;
            mesh.renderOrder = ORDER;
            group.add(mesh);
        }
        if (this.shown) this._place(true);
    }

    /**
     * Hovered (its Outliner row under the pointer: yellow, pulsing), selected (steady red) or hidden; shown, on the
     * ground as it is now
     * @param {boolean} hovered
     * @param {boolean} selected
     */
    setState(hovered, selected) {
        const was = this.shown;
        this._hovered = !!hovered;
        this._selected = !!selected;
        const colour = this._hovered ? OUTLINE_COLOR : SELECTED_COLOR;
        for (const m of [this._planarMaterial, this._sphereMaterial]) {
            m.color.setHex(colour);
            if (!this._hovered) m.opacity = 1;
        }
        this._show();
        if (this.shown && !was) {
            this._place(true);
            this._follow.show();
        }
        this.host.requestRender?.(2);
    }

    _show() {
        this.planar.visible = this.shown && this._mode !== 'spherical';
        this.sphere.visible = this.shown && this._mode === 'spherical';
    }

    /**
     * Its ends on the ground: on the plane in lon/lat units (X lon, Z −lat; the group maps them), Y the height; on
     * the globe at the height's radius, as the globe has grown
     * @param {boolean} read - Read the terrain's heights again (else from those read)
     */
    _place(read) {
        const ll = this._lonLat;
        const geometry = this._geometry;
        if (!ll || !geometry) return;
        const heights = this._heights;
        const n = heights.length;
        if (read) {
            const terrain = this.host.terrain;
            for (let k = 0; k < n; k++) {
                heights[k] = placementMetres('seabed', this._ground.at(terrain, k, ll[k * 2], ll[k * 2 + 1]));
            }
            this._follow.placed();
        }
        const pos = geometry.attributes.instanceStart.data.array;
        const planar = this._mode !== 'spherical';
        for (let k = 0; k < n; k++) {
            const lon = ll[k * 2],
                lat = ll[k * 2 + 1],
                o = k * 3;
            if (planar) {
                pos[o] = lon;
                pos[o + 1] = placedY(heights[k], this._exag) + PLANAR_LIFT;
                pos[o + 2] = -lat;
            } else {
                lonLatToSphere(
                    lon,
                    lat,
                    grownRadius(placedR(heights[k], this._exag) + GLOBE_LIFT, this._growth),
                    pos,
                    o
                );
            }
        }
        geometry.attributes.instanceStart.data.needsUpdate = true;
        this.host.requestRender?.(2);
    }

    /** Each rendered frame while it shows: hovered, its opacity pulses; the globe's horizon follows the camera */
    tick() {
        if (!this.shown) return;
        if (this._hovered) {
            const phase = (2 * Math.PI * performance.now()) / (PULSE_S * 1000);
            const opacity = OPACITY_LOW + (1 - OPACITY_LOW) * (0.5 + 0.5 * Math.cos(phase));
            this._planarMaterial.opacity = this._sphereMaterial.opacity = opacity;
        }
        if (this._mode === 'spherical') {
            const camera = this.host.camera?.();
            const c = camera?.position;
            const d = c?.length() ?? 0;
            const R = grownRadius(GLOBE_R.dem, this._growth);
            if (d > R) {
                this._horizon.normal.copy(c).divideScalar(d);
                this._horizon.constant = -(R * R) / d;
            }
        }
        // The next frame, for the pulse
        if (this._hovered) this.host.requestRender?.(2);
    }

    setProjection(mode) {
        this._mode = mode;
        this._globeClip.set(this._globeClip.box, mode === 'spherical');
        this._show();
        if (this.shown) this._place(false);
    }

    /** The plane's group maps lon/lat to the scene as the data viewport does; the clip planes hold its edges */
    setViewport(view) {
        this._view = view;
        if (!view) return;
        const lonRange = view.lonMax - view.lonMin,
            latRange = view.latMax - view.latMin;
        const sx = view.scaleX / lonRange,
            sz = view.scaleZ / latRange;
        this.planar.scale.set(sx, 1, sz);
        this.planar.position.set(-(view.lonMin + lonRange / 2) * sx, 0, (view.latMax - latRange / 2) * sz);
        this.planar.updateMatrixWorld(true);
        const hx = view.scaleX / 2,
            hz = view.scaleZ / 2;
        this._clip[0].constant = hx;
        this._clip[1].constant = hx;
        this._clip[2].constant = hz;
        this._clip[3].constant = hz;
        if (this.shown) this.host.requestRender?.(2);
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        if (this.shown) this._place(false);
    }

    /** The globe grown k times: its heights over k */
    setGrowth(k) {
        this._growth = k;
        if (this.shown && this._mode === 'spherical') this._place(false);
    }

    /** The globe's data viewport box: drawn only inside it */
    setGlobeBox(box) {
        this._globeClip.set(box, this._mode === 'spherical');
    }

    _clear() {
        for (const group of [this.planar, this.sphere]) {
            while (group.children.length) group.remove(group.children[0]);
        }
        this._geometry?.dispose();
        this._geometry = null;
    }

    dispose() {
        this._hovered = this._selected = false;
        this._follow.dispose();
        this._clear();
        this._planarMaterial.dispose();
        this._sphereMaterial.dispose();
        for (const group of [this.planar, this.sphere]) group.parent?.remove(group);
        this.host.requestRender?.(2);
    }
}
