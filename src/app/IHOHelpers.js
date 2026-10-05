/**
 * IHOHelpers.js — Pure utility functions for IHO S-100 surface rendering.
 *
 * Extracted from prism-app.html to reduce the god-module. All functions
 * are stateless — they take explicit arguments and return values without
 * reading or writing closure state.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { GLOBE_R } from '../utils/CoordinateTransforms.js';

// ============================================================================
// Constants
// ============================================================================

/** Sphere radius for S-102/S-104 surfaces, flush with the DEM globe. */
export const IHO_SPHERE_R = GLOBE_R.iho;

const DEG_TO_RAD = Math.PI / 180;

// ============================================================================
// Gradient adapter factory
// ============================================================================

/**
 * Create a gradient adapter that mimics DEMTileRenderer's gradient API
 * so GradientManager can drive IHO surface coloring.
 *
 * @param {Array} defaultStops - Initial gradient stops [{position, color}]
 * @param {number} normMin - Physical minimum (e.g. depth in meters)
 * @param {number} normMax - Physical maximum
 * @param {Function} getMaterials - () => ShaderMaterial[] to push ramp texture into
 * @param {Object} [extraSettings] - Extra settings merged into adapter.settings (title, unit, etc.)
 * @returns {Object} Gradient adapter
 */
export function createGradientAdapter(defaultStops, normMin, normMax, getMaterials, extraSettings) {
    const adapter = {
        gradientStops: defaultStops.slice(),
        settings: { normMin, normMax, ...extraSettings },
        setGradientStops(stops) {
            this.gradientStops = stops;
            const W = 256,
                d = new Uint8Array(W * 4);
            for (let i = 0; i < W; i++) {
                const t = i / (W - 1);
                const c = this._sample(t, stops);
                d[i * 4] = c.r;
                d[i * 4 + 1] = c.g;
                d[i * 4 + 2] = c.b;
                d[i * 4 + 3] = 255;
            }
            if (this._rampTex) this._rampTex.dispose();
            const tex = new THREE.DataTexture(d, W, 1, THREE.RGBAFormat);
            tex.needsUpdate = true;
            this._rampTex = tex;
            for (const mat of getMaterials()) {
                if (mat?.uniforms?.rampTexture) mat.uniforms.rampTexture.value = tex;
            }
        },
        _sample(t, stops) {
            if (!stops.length) return { r: 128, g: 128, b: 128 };
            let lo = stops[0],
                hi = stops[stops.length - 1];
            for (let i = 0; i < stops.length - 1; i++) {
                if (t >= stops[i].position && t <= stops[i + 1].position) {
                    lo = stops[i];
                    hi = stops[i + 1];
                    break;
                }
            }
            const range = hi.position - lo.position;
            const f = range > 0 ? (t - lo.position) / range : 0;
            const c1 = this._hex(lo.color),
                c2 = this._hex(hi.color);
            return {
                r: Math.round(c1.r + (c2.r - c1.r) * f),
                g: Math.round(c1.g + (c2.g - c1.g) * f),
                b: Math.round(c1.b + (c2.b - c1.b) * f),
            };
        },
        _hex(h) {
            return {
                r: parseInt(h.slice(1, 3), 16),
                g: parseInt(h.slice(3, 5), 16),
                b: parseInt(h.slice(5, 7), 16),
            };
        },
    };
    return adapter;
}

// ============================================================================
// Sphere geometry
// ============================================================================

/**
 * Build a sphere-segment BufferGeometry covering a geographic bounding box.
 * Vertices in absolute sphere-surface coordinates (S-111 convention).
 * UVs match the planar IHO pipeline (u=west->east, v=south->north).
 */
export function makeIHOSphereGeom(west, east, south, north, wSegs, hSegs, radius) {
    const geom = new THREE.BufferGeometry();
    const nVW = wSegs + 1;
    const nVH = hSegs + 1;
    const count = nVW * nVH;
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    for (let j = 0; j < nVH; j++) {
        const v = j / hSegs;
        const lat = (south + v * (north - south)) * DEG_TO_RAD;
        const cLat = Math.cos(lat),
            sLat = Math.sin(lat);
        for (let i = 0; i < nVW; i++) {
            const u = i / wSegs;
            const lon = (west + u * (east - west)) * DEG_TO_RAD;
            const cLon = Math.cos(lon),
                sLon = Math.sin(lon);
            const idx = j * nVW + i;
            positions[idx * 3] = radius * cLat * sLon;
            positions[idx * 3 + 1] = radius * sLat;
            positions[idx * 3 + 2] = radius * cLat * cLon;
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
            const b = a + 1;
            const c = a + nVW;
            const d = c + 1;
            indices[io++] = a;
            indices[io++] = c;
            indices[io++] = b;
            indices[io++] = b;
            indices[io++] = c;
            indices[io++] = d;
        }
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    return geom;
}

/**
 * Center of a geographic bounding box projected onto the IHO sphere.
 * Used by "Go to layer" when spherical projection is active.
 */
export function ihoBoundsCenterOnSphere(bounds) {
    const cLat = ((bounds.south + bounds.north) / 2) * DEG_TO_RAD;
    const cLon = ((bounds.west + bounds.east) / 2) * DEG_TO_RAD;
    return new THREE.Vector3(
        IHO_SPHERE_R * Math.cos(cLat) * Math.sin(cLon),
        IHO_SPHERE_R * Math.sin(cLat),
        IHO_SPHERE_R * Math.cos(cLat) * Math.cos(cLon)
    );
}

// ============================================================================
// Default gradient textures
// ============================================================================

/** Bathymetry gradient texture (deep blue → shallow cyan → land brown). */
export function createBathyGradientTexture() {
    const W = 256;
    const d = new Uint8Array(W * 4);
    const S = [
        [0.0, 10, 20, 60],
        [0.15, 20, 50, 120],
        [0.3, 30, 80, 160],
        [0.45, 50, 120, 190],
        [0.55, 80, 160, 210],
        [0.65, 120, 195, 225],
        [0.72, 180, 220, 200],
        [0.8, 200, 195, 140],
        [0.9, 180, 160, 100],
        [1.0, 150, 130, 80],
    ];
    for (let i = 0; i < W; i++) {
        const t = i / (W - 1);
        let a = S[0],
            b = S[S.length - 1];
        for (let j = 0; j < S.length - 1; j++) {
            if (t >= S[j][0] && t <= S[j + 1][0]) {
                a = S[j];
                b = S[j + 1];
                break;
            }
        }
        const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
        const p = i * 4;
        d[p] = Math.round(a[1] + (b[1] - a[1]) * f);
        d[p + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
        d[p + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
        d[p + 3] = 255;
    }
    const tex = new THREE.DataTexture(d, W, 1, THREE.RGBAFormat);
    tex.needsUpdate = true;
    return tex;
}

/** Water level gradient texture (dark blue → light blue). */
export function createWaterLevelGradientTexture() {
    const W = 256;
    const d = new Uint8Array(W * 4);
    const S = [
        [0.0, 10, 30, 100],
        [0.2, 20, 60, 150],
        [0.4, 40, 100, 190],
        [0.6, 70, 150, 210],
        [0.8, 110, 190, 230],
        [1.0, 160, 220, 250],
    ];
    for (let i = 0; i < W; i++) {
        const t = i / (W - 1);
        let a = S[0],
            b = S[S.length - 1];
        for (let j = 0; j < S.length - 1; j++) {
            if (t >= S[j][0] && t <= S[j + 1][0]) {
                a = S[j];
                b = S[j + 1];
                break;
            }
        }
        const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
        const p = i * 4;
        d[p] = Math.round(a[1] + (b[1] - a[1]) * f);
        d[p + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
        d[p + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
        d[p + 3] = 210;
    }
    const tex = new THREE.DataTexture(d, W, 1, THREE.RGBAFormat);
    tex.needsUpdate = true;
    return tex;
}
