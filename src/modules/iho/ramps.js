/**
 * Default colour ramps for IHO S-102 bathymetry (stops for the 2-D field)
 * and S-104 water level surfaces (256 x 1 RGBA texture for
 * IHOSurfaceManager).
 */
import * as THREE from 'three';

/** Bathymetry ramp, deep to land: navy → cyan → sand → brown. */
export const BATHY_STOPS = Object.freeze([
    { position: 0.0, color: '#0a143c' },
    { position: 0.15, color: '#143278' },
    { position: 0.3, color: '#1e50a0' },
    { position: 0.45, color: '#3278be' },
    { position: 0.55, color: '#50a0d2' },
    { position: 0.65, color: '#78c3e1' },
    { position: 0.72, color: '#b4dcc8' },
    { position: 0.8, color: '#c8c38c' },
    { position: 0.9, color: '#b4a064' },
    { position: 1.0, color: '#968250' },
]);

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
