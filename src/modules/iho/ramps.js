/**
 * Default colour ramps for IHO S-102 bathymetry and S-104 water level
 * surfaces (256 x 1 RGBA textures). The IHO callers hand them to
 * IHOSurfaceManager.
 */
import * as THREE from 'three';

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
