/**
 * Default colour ramps of the IHO surfaces (2-D field gradient stops).
 */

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

/** Water level ramp, low to high: dark blue → light blue. */
export const WATER_LEVEL_STOPS = Object.freeze([
    { position: 0.0, color: '#0a1e64' },
    { position: 0.2, color: '#143c96' },
    { position: 0.4, color: '#2864be' },
    { position: 0.6, color: '#4696d2' },
    { position: 0.8, color: '#6ebee6' },
    { position: 1.0, color: '#a0dcfa' },
]);
