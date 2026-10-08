/**
 * GeoTectonicRenderer.js — Renders vector geoscience features (faults, folds,
 * volcanoes, seismicity, etc.) from ESRI Shapefiles over the GEBCO DEM.
 *
 * Built for Prof. Jean Mascle's Geological and Morpho-tectonic Map of the
 * Mediterranean Domain (CCGM/CIESM, 2012, ~30 ArcGIS layers).
 *
 * Phase 2: FGDC geological symbology (tick marks, teeth, chevrons), earthquake
 * magnitude/depth visualization, semi-transparent polygon fills.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { createLogger } from '../../utils/Logger.js';
import { depthToTexFrac } from '../../utils/depthMapping.js';
import { GLOBE_R, LEGACY_PLANAR_Y, EARTH_RADIUS_KM, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { placedR, placedY, placementMetres } from '../../utils/placement.js';
import { loadShapefile } from '../../data/loaders/ShapefileLoader.js';

const log = createLogger('GeoTectonicRenderer');

// ============================================================================
// Decoration types — FGDC geological symbology
// ============================================================================

/** Decoration enum: what markers to place along fault/fold lines. */
const DECOR = {
    NONE: 0,
    TICK: 1, // Normal faults: short perpendicular tick on downthrown side
    TOOTH: 2, // Thrust/reverse: filled triangle (tooth) on overriding plate
    HALF_ARROW: 3, // Strike-slip: half-arrow showing lateral sense
    CHEVRON_OUT: 4, // Anticline: outward-pointing chevron (diverging from axis)
    CHEVRON_IN: 5, // Syncline: inward-pointing chevron (converging to axis)
    SPREAD: 6, // Accretion axis: spreading ridge double arrows
};

// ============================================================================
// Layer style catalog — FGDC-inspired geoscience colors + decorations
// ============================================================================

/**
 * Standard geological map symbology (FGDC / CCGM / USGS conventions):
 *   - ALL faults: BLACK lines — type distinguished by decoration shape
 *   - Active faults: heavier weight (1.5px), Tertiary: medium (1.0), Sub-surface: lighter (0.8)
 *   - Thrust/reverse: filled black triangular teeth (sawteeth) on overriding plate
 *   - Normal: short perpendicular ticks on downthrown side
 *   - Strike-slip: half-arrows showing lateral sense
 *   - Anticlines: RED/magenta line with outward diverging arrows
 *   - Synclines: BLUE line with inward converging arrows
 *   - Spreading ridges: RED double arrows
 *   - Volcanoes: RED (active), MAGENTA (mud), ORANGE (back-arc)
 *   - Earthquakes: depth→color, magnitude→size (standard seismological convention)
 */
const STYLE_CATALOG = {
    // === ACTIVE TECTONIC (TA_) — heavy black lines ===
    TA_Failles_Normales: {
        color: 0x111111,
        width: 1.5,
        label: 'Normal Faults (Active)',
        decor: DECOR.TICK,
        decorSpacing: 0.3,
    },
    TA_Failles_Inverses: {
        color: 0x111111,
        width: 1.5,
        label: 'Reverse Faults (Active)',
        decor: DECOR.TOOTH,
        decorSpacing: 0.35,
    },
    TA_Failles_Decrochantes: {
        color: 0x111111,
        width: 1.5,
        label: 'Strike-Slip Faults (Active)',
        decor: DECOR.HALF_ARROW,
        decorSpacing: 0.35,
    },
    TA_Chevauchements: {
        color: 0x111111,
        width: 2.0,
        label: 'Thrust Faults (Active)',
        decor: DECOR.TOOTH,
        decorSpacing: 0.25,
    },
    TA_Anticlinals: {
        color: 0xdd2266,
        width: 1.5,
        label: 'Anticlines (Active)',
        decor: DECOR.CHEVRON_OUT,
        decorSpacing: 0.45,
    },
    TA_Synclinals: {
        color: 0x2266dd,
        width: 1.5,
        label: 'Synclines (Active)',
        decor: DECOR.CHEVRON_IN,
        decorSpacing: 0.45,
    },
    // === TERTIARY (T_) — medium black lines ===
    T_Failles_Normales: {
        color: 0x333333,
        width: 1.0,
        label: 'Normal Faults (Tertiary)',
        decor: DECOR.TICK,
        decorSpacing: 0.45,
    },
    T_Failles_Inverses: {
        color: 0x333333,
        width: 1.0,
        label: 'Reverse Faults (Tertiary)',
        decor: DECOR.TOOTH,
        decorSpacing: 0.45,
    },
    T_Failles_Decrochantes: {
        color: 0x333333,
        width: 1.0,
        label: 'Strike-Slip Faults (Tertiary)',
        decor: DECOR.HALF_ARROW,
        decorSpacing: 0.45,
    },
    T_Chevauchements: {
        color: 0x333333,
        width: 1.5,
        label: 'Thrust Faults (Tertiary)',
        decor: DECOR.TOOTH,
        decorSpacing: 0.35,
    },
    T_Anticlinals: {
        color: 0xaa4466,
        width: 1.0,
        label: 'Anticlines (Tertiary)',
        decor: DECOR.CHEVRON_OUT,
        decorSpacing: 0.55,
    },
    T_Synclinals: {
        color: 0x4466aa,
        width: 1.0,
        label: 'Synclines (Tertiary)',
        decor: DECOR.CHEVRON_IN,
        decorSpacing: 0.55,
    },
    // === SUB-SURFACE (TS_) — lighter black/grey lines ===
    TS_Failles_Normales: {
        color: 0x555555,
        width: 0.8,
        label: 'Normal Faults (Sub-surface)',
        decor: DECOR.TICK,
        decorSpacing: 0.5,
    },
    TS_Failles_Inverses: {
        color: 0x555555,
        width: 0.8,
        label: 'Reverse Faults (Sub-surface)',
        decor: DECOR.TOOTH,
        decorSpacing: 0.5,
    },
    TS_Failles_Decrochantes: {
        color: 0x555555,
        width: 0.8,
        label: 'Strike-Slip Faults (Sub-surface)',
        decor: DECOR.HALF_ARROW,
        decorSpacing: 0.5,
    },
    TS_Chevauchements: {
        color: 0x555555,
        width: 1.0,
        label: 'Thrust Faults (Sub-surface)',
        decor: DECOR.TOOTH,
        decorSpacing: 0.4,
    },
    TS_Anticlinals: {
        color: 0x885577,
        width: 0.8,
        label: 'Anticlines (Sub-surface)',
        decor: DECOR.CHEVRON_OUT,
        decorSpacing: 0.6,
    },
    TS_Synclinals: {
        color: 0x557788,
        width: 0.8,
        label: 'Synclines (Sub-surface)',
        decor: DECOR.CHEVRON_IN,
        decorSpacing: 0.6,
    },
    // === GEOLOGICAL DOMAINS ===
    Axe_accretion: { color: 0xdd2222, width: 2.0, label: 'Accretion Axes', decor: DECOR.SPREAD, decorSpacing: 0.35 },
    Croute_Oceanique: { color: 0x4477aa, width: 1.0, label: 'Oceanic Crust', fill: 0x335588, fillOpacity: 0.18 },
    Croute_Continentale_Amincie: {
        color: 0x998866,
        width: 1.0,
        label: 'Thinned Continental Crust',
        fill: 0x887755,
        fillOpacity: 0.12,
    },
    Sel_Messinien: { color: 0xccaa44, width: 1.0, label: 'Messinian Salt', fill: 0xbbaa33, fillOpacity: 0.15 },
    Sel_MessinienCopy: {
        color: 0xccaa44,
        width: 1.0,
        label: 'Messinian Salt (copy)',
        fill: 0xbbaa33,
        fillOpacity: 0.15,
    },
    // === VOLCANISM — red/magenta/orange tones ===
    mud_volcanoes: { color: 0xcc33cc, pointSize: 3.0, label: 'Mud Volcanoes' },
    Volcans_Arriere_Arc: {
        color: 0xee2222,
        pointSize: 5.0,
        label: 'Back-Arc Volcanoes',
        fill: 0xcc1111,
        fillOpacity: 0.25,
    },
    Volcans_d_Extension: {
        color: 0xff5500,
        pointSize: 5.0,
        label: 'Extension Volcanoes',
        fill: 0xdd4400,
        fillOpacity: 0.25,
    },
    Diapirs_Saliferes: { color: 0xddaa33, pointSize: 2.5, label: 'Salt Diapirs' },
    Sorties_Fluides: { color: 0x33aadd, pointSize: 2.5, label: 'Fluid Seeps' },
    Brines: { color: 0x00cccc, pointSize: 4.0, label: 'Brine Pools', fill: 0x009999, fillOpacity: 0.25 },
    // === GEOHAZARDS — brown/tan tones ===
    landslide_deposits: { color: 0xaa7733, width: 1.0, label: 'Landslide Deposits', fill: 0x886622, fillOpacity: 0.15 },
    landslide_scart: { color: 0x885522, width: 1.5, label: 'Landslide Scarps' },
    // === SEISMICITY — depth→color, magnitude→size (standard seismological) ===
    Seismes_M4_M8_1974_2011: { color: 0xffcc00, pointSize: 2.0, label: 'Earthquakes M4-M8', seismicity: true },
    Seismes_M5_M9_74_2011: { color: 0xff4400, pointSize: 4.0, label: 'Earthquakes M5-M9', seismicity: true },
    USGS_Global_Earthquakes: { color: 0xff4400, pointSize: 4.0, label: 'USGS Earthquakes (M4.5+)', seismicity: true },
    // === SURVEY DATA — muted tones ===
    Nav_total: { color: 0x555566, width: 0.5, label: 'Survey Navigation' },
    PRISMED1: { color: 0x666688, width: 0.8, label: 'PRISMED1 Profiles' },
    MULTITRACES: { color: 0x666688, width: 0.8, label: 'Multi-Trace Profiles' },
    gebco_traits_cotes: { color: 0x777777, width: 0.5, label: 'GEBCO Coastlines' },
    Canyons_Chenaux: { color: 0x4488aa, width: 1.0, label: 'Canyons & Channels' },
    Sens_Mouvement: { color: 0xcc5555, width: 1.5, label: 'Movement Direction' },
    // === DRILL SITES — muted point markers ===
    dsdpsites: { color: 0x9999bb, pointSize: 3.0, label: 'DSDP Sites' },
    odpsites: { color: 0x99bb99, pointSize: 3.0, label: 'ODP Sites' },
    Forages_ODP: { color: 0x99bb99, pointSize: 3.0, label: 'ODP Drill Sites' },
};

const DEFAULT_LINE_STYLE = { color: 0xaaaaaa, width: 1.0, label: null };
const DEFAULT_POINT_STYLE = { color: 0xcccccc, pointSize: 3.0, label: null };
const DEFAULT_POLYGON_STYLE = { color: 0x888888, fill: 0x888888, fillOpacity: 0.25, label: null };

const PLANAR_Y = LEGACY_PLANAR_Y.geotectonic;
const PLANAR_MESH_KEYS = ['meshLines', 'meshOutline', 'meshPoints', 'meshFill', 'meshDecor', 'meshDecorFill', 'meshDecorEdge'];
const SPHERE_MESH_KEYS = ['sphereLines', 'spherePoints', 'sphereFill', 'sphereDecor'];
const PLANAR_Y_FILL = LEGACY_PLANAR_Y.geotectonicFill; // fills sit just below outlines
const SPHERE_R = GLOBE_R.geotectonic;
const PLANAR_LIFT = 0.0001; // placed lines and points sit just above the ground they follow
const PLANAR_FILL_LIFT = -0.00005; // fills just below the outlines
const GLOBE_LIFT = 0.002; // over the coarser globe relief
const RAD2DEG = 180 / Math.PI;

// Seismicity magnitude→color ramp (Richter scale):
// small(green) → moderate(yellow) → strong(orange) → major(red) → great(dark red)
const MAG_COLORS = [
    [4.0, 0.3, 0.8, 0.3], // M4 — green
    [5.0, 1.0, 1.0, 0.2], // M5 — yellow
    [6.0, 1.0, 0.7, 0.1], // M6 — orange
    [7.0, 1.0, 0.3, 0.1], // M7 — red-orange
    [8.0, 0.9, 0.1, 0.1], // M8 — red
    [9.0, 0.6, 0.0, 0.1], // M9 — dark red
];

function _magnitudeToColor(mag) {
    const m = Math.max(4, mag || 4);
    for (let i = MAG_COLORS.length - 1; i >= 0; i--) {
        if (m >= MAG_COLORS[i][0]) {
            const lo = MAG_COLORS[i];
            const hi = MAG_COLORS[i + 1] || lo;
            if (lo === hi) return [lo[1], lo[2], lo[3]];
            const t = Math.min(1, (m - lo[0]) / (hi[0] - lo[0]));
            return [lo[1] + (hi[1] - lo[1]) * t, lo[2] + (hi[2] - lo[2]) * t, lo[3] + (hi[3] - lo[3]) * t];
        }
    }
    return [0.3, 0.8, 0.3];
}

// depthToTexFrac imported from src/utils/depthMapping.js (single source of truth)

function _magnitudeToSize(mag) {
    // Exponential: each magnitude step ≈ 2x bigger (M9 ≈ 32x M4)
    return Math.max(4, Math.pow(2.0, mag - 4) * 4);
}

// ============================================================================
// Decoration geometry generators (FGDC symbology)
// ============================================================================

/**
 * Walk a polyline (array of [lon,lat]) and emit decoration vertices at
 * regular intervals. Returns an array of line-segment vertex pairs
 * (flat [x1,y1,z1, x2,y2,z2, ...]) for the decoration markers.
 *
 * @param {Array} coords - [[lon,lat], ...]
 * @param {number} decorType - DECOR enum
 * @param {number} spacing - degrees between decorations
 * @param {Function} lonToX
 * @param {Function} latToZ
 * @param {number} y - planar Y
 * @returns {{ lineVerts: number[], triVerts: number[] }}
 */
function _buildDecorPlanar(coords, decorType, spacing, lonToX, latToZ, y) {
    if (decorType === DECOR.NONE || coords.length < 2) return { lineVerts: [], triVerts: [] };
    const verts = [];
    const tris = []; // filled triangle vertices (x,y,z per vertex, 3 verts per triangle)
    let accumDist = spacing * 0.5; // start half-spacing in

    for (let i = 0; i < coords.length - 1; i++) {
        const [lon0, lat0] = coords[i];
        const [lon1, lat1] = coords[i + 1];
        const dx = lon1 - lon0;
        const dy = lat1 - lat0;
        const segLen = Math.sqrt(dx * dx + dy * dy);
        if (segLen < 1e-8) continue;

        // Unit tangent and perpendicular (left-hand normal in lon/lat space)
        const tx = dx / segLen,
            ty = dy / segLen;
        const nx = -ty,
            ny = tx; // perpendicular (left of travel direction)

        let pos = accumDist;
        while (pos < segLen) {
            const frac = pos / segLen;
            const clon = lon0 + dx * frac;
            const clat = lat0 + dy * frac;
            const cx = lonToX(clon);
            const cz = latToZ(clat);

            // Scale factor: decoration size in degrees → scene units
            const s = 0.12; // decoration arm length in degrees

            const sx = lonToX(clon + nx * s) - cx;
            const sz = latToZ(clat + ny * s) - cz;
            const stx = lonToX(clon + tx * s * 0.6) - cx;
            const stz = latToZ(clat + ty * s * 0.6) - cz;

            switch (decorType) {
                case DECOR.TICK:
                    // Short perpendicular line on left side
                    verts.push(cx, y, cz, cx + sx, y, cz + sz);
                    break;

                case DECOR.TOOTH:
                    // FILLED black triangle (sawteeth) — standard geological convention
                    tris.push(
                        cx - stx * 0.5,
                        y,
                        cz - stz * 0.5,
                        cx + sx,
                        y,
                        cz + sz,
                        cx + stx * 0.5,
                        y,
                        cz + stz * 0.5
                    );
                    break;

                case DECOR.HALF_ARROW:
                    // Half-arrow along tangent direction
                    verts.push(cx, y, cz, cx + stx + sx * 0.4, y, cz + stz + sz * 0.4);
                    verts.push(cx, y, cz, cx + stx - sx * 0.4, y, cz + stz - sz * 0.4);
                    break;

                case DECOR.CHEVRON_OUT:
                    // Outward-pointing V (anticline): two arms diverging from axis
                    verts.push(cx, y, cz, cx + stx * 0.7 + sx * 0.5, y, cz + stz * 0.7 + sz * 0.5);
                    verts.push(cx, y, cz, cx + stx * 0.7 - sx * 0.5, y, cz + stz * 0.7 - sz * 0.5);
                    break;

                case DECOR.CHEVRON_IN:
                    // Inward-pointing V (syncline): two arms converging
                    verts.push(
                        cx + stx * 0.7 + sx * 0.5,
                        y,
                        cz + stz * 0.7 + sz * 0.5,
                        cx + stx * 1.2,
                        y,
                        cz + stz * 1.2
                    );
                    verts.push(
                        cx + stx * 0.7 - sx * 0.5,
                        y,
                        cz + stz * 0.7 - sz * 0.5,
                        cx + stx * 1.2,
                        y,
                        cz + stz * 1.2
                    );
                    break;

                case DECOR.SPREAD:
                    // Spreading ridge: double outward arrows
                    verts.push(cx, y, cz, cx + sx * 0.8, y, cz + sz * 0.8);
                    verts.push(cx, y, cz, cx - sx * 0.8, y, cz - sz * 0.8);
                    // Arrowheads
                    verts.push(
                        cx + sx * 0.8,
                        y,
                        cz + sz * 0.8,
                        cx + sx * 0.5 + stx * 0.3,
                        y,
                        cz + sz * 0.5 + stz * 0.3
                    );
                    verts.push(
                        cx + sx * 0.8,
                        y,
                        cz + sz * 0.8,
                        cx + sx * 0.5 - stx * 0.3,
                        y,
                        cz + sz * 0.5 - stz * 0.3
                    );
                    break;
            }

            pos += spacing;
        }
        accumDist = pos - segLen; // carry remainder to next segment
    }
    return { lineVerts: verts, triVerts: tris };
}

/** Same for spherical projection. */
function _buildDecorSpherical(coords, decorType, spacing, R, y_unused) {
    if (decorType === DECOR.NONE || coords.length < 2) return [];
    const verts = [];
    let accumDist = spacing * 0.5;

    const toS = (lon, lat) => lonLatToSphere(lon, lat, R);

    for (let i = 0; i < coords.length - 1; i++) {
        const [lon0, lat0] = coords[i];
        const [lon1, lat1] = coords[i + 1];
        const dx = lon1 - lon0,
            dy = lat1 - lat0;
        const segLen = Math.sqrt(dx * dx + dy * dy);
        if (segLen < 1e-8) continue;

        const tx = dx / segLen,
            ty = dy / segLen;
        const nx = -ty,
            ny = tx;
        let pos = accumDist;

        while (pos < segLen) {
            const frac = pos / segLen;
            const clon = lon0 + dx * frac;
            const clat = lat0 + dy * frac;
            const s = 0.12;
            const [cx, cy, cz] = toS(clon, clat);

            // Generate decoration endpoints in lon/lat, then project
            const emit = (dlon, dlat) => toS(clon + dlon, clat + dlat);

            switch (decorType) {
                case DECOR.TICK: {
                    const [ex, ey, ez] = emit(nx * s, ny * s);
                    verts.push(cx, cy, cz, ex, ey, ez);
                    break;
                }
                case DECOR.TOOTH: {
                    const [t1x, t1y, t1z] = emit(-tx * s * 0.3, -ty * s * 0.3);
                    const [t2x, t2y, t2z] = emit(nx * s, ny * s);
                    const [t3x, t3y, t3z] = emit(tx * s * 0.3, ty * s * 0.3);
                    verts.push(t1x, t1y, t1z, t2x, t2y, t2z);
                    verts.push(t2x, t2y, t2z, t3x, t3y, t3z);
                    verts.push(t3x, t3y, t3z, t1x, t1y, t1z);
                    break;
                }
                case DECOR.HALF_ARROW: {
                    const [a1x, a1y, a1z] = emit(tx * s * 0.6 + nx * s * 0.4, ty * s * 0.6 + ny * s * 0.4);
                    const [a2x, a2y, a2z] = emit(tx * s * 0.6 - nx * s * 0.4, ty * s * 0.6 - ny * s * 0.4);
                    verts.push(cx, cy, cz, a1x, a1y, a1z);
                    verts.push(cx, cy, cz, a2x, a2y, a2z);
                    break;
                }
                case DECOR.CHEVRON_OUT: {
                    const [v1x, v1y, v1z] = emit(tx * s * 0.5 + nx * s * 0.4, ty * s * 0.5 + ny * s * 0.4);
                    const [v2x, v2y, v2z] = emit(tx * s * 0.5 - nx * s * 0.4, ty * s * 0.5 - ny * s * 0.4);
                    verts.push(cx, cy, cz, v1x, v1y, v1z);
                    verts.push(cx, cy, cz, v2x, v2y, v2z);
                    break;
                }
                case DECOR.CHEVRON_IN: {
                    const [v1x, v1y, v1z] = emit(tx * s * 0.5 + nx * s * 0.4, ty * s * 0.5 + ny * s * 0.4);
                    const [v2x, v2y, v2z] = emit(tx * s * 0.5 - nx * s * 0.4, ty * s * 0.5 - ny * s * 0.4);
                    const [tip] = [emit(tx * s * 0.9, ty * s * 0.9)];
                    verts.push(v1x, v1y, v1z, tip[0], tip[1], tip[2]);
                    verts.push(v2x, v2y, v2z, tip[0], tip[1], tip[2]);
                    break;
                }
                case DECOR.SPREAD: {
                    const [e1x, e1y, e1z] = emit(nx * s * 0.8, ny * s * 0.8);
                    const [e2x, e2y, e2z] = emit(-nx * s * 0.8, -ny * s * 0.8);
                    verts.push(cx, cy, cz, e1x, e1y, e1z);
                    verts.push(cx, cy, cz, e2x, e2y, e2z);
                    break;
                }
            }
            pos += spacing;
        }
        accumDist = pos - segLen;
    }
    return verts;
}

// ============================================================================
// Polygon fill triangulation (earcut via THREE.ShapeUtils)
// ============================================================================

function _triangulatePlanar(ring, lonToX, latToZ) {
    if (ring.length < 3) return null;
    const shape = new THREE.Shape();
    shape.moveTo(lonToX(ring[0][0]), latToZ(ring[0][1]));
    for (let i = 1; i < ring.length; i++) {
        shape.lineTo(lonToX(ring[i][0]), latToZ(ring[i][1]));
    }
    try {
        const geom = new THREE.ShapeGeometry(shape);
        // ShapeGeometry is in XY; we need XZ. Swap Y→Z, set Y=PLANAR_Y_FILL
        const pos = geom.attributes.position.array;
        for (let i = 0; i < pos.length; i += 3) {
            const x = pos[i],
                yVal = pos[i + 1];
            pos[i] = x;
            pos[i + 1] = PLANAR_Y_FILL;
            pos[i + 2] = yVal;
        }
        geom.attributes.position.needsUpdate = true;
        geom.computeVertexNormals();
        return geom;
    } catch {
        return null;
    }
}

// ============================================================================
// Renderer
// ============================================================================

export class GeoTectonicRenderer {
    /**
     * @param {Object} [APP] - Global APP object (exaggeration, quake depths)
     */
    constructor(APP) {
        this._APP = APP || null;
        this.terrain = null; // the reference terrain features are placed on ({elevationAt}), set by the layer
        this.exaggeration = null; // {surface, depth}, set by the layer (else the app's)
        this.layers = new Map();
        this.groupPlanar = new THREE.Group();
        this.groupPlanar.name = 'geotectonic-planar';
        this.groupSpherical = new THREE.Group();
        this.groupSpherical.name = 'geotectonic-spherical';
        this._projection = 'planar';
        this._visible = true;
        this._viewport = null;
        this._meshScale = new THREE.Vector3(1, 1, 1);
        this._seismicityMaterials = []; // ShaderMaterials with clip uniforms
        this._seismicityExag = 1; // current depth exaggeration factor
        this._seismicityPointCounts = []; // per-material point count (for timeNorm)
        this._quakeCatalog = []; // [{lon, lat, depthKm, mag, timeNorm}]
        // Clipping planes to restrict rendering to data viewport bounds
        this._clipPlanes = [
            new THREE.Plane(new THREE.Vector3(1, 0, 0), 0),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), 0),
        ];
    }

    addToScene(scene) {
        scene.add(this.groupPlanar);
        scene.add(this.groupSpherical);
        this._updateGroupVisibility();
    }

    setProjection(mode) {
        this._projection = mode;
        this._updateGroupVisibility();
    }

    setVisible(visible) {
        this._visible = visible;
        this._updateGroupVisibility();
    }

    setViewport(lonMin, lonMax, latMin, latMax, meshScale) {
        const hadViewport = !!this._viewport;
        this._viewport = { lonMin, lonMax, latMin, latMax };
        if (meshScale) this._meshScale.copy(meshScale);
        this._updateClippingPlanes();
        if (!hadViewport) {
            // First viewport — build all layers for the first time
            this._rebuildAllPlanar();
        } else {
            // Subsequent calls — just update group transform (no rebuild)
            this._updatePlanarTransform();
        }
    }

    setMeshScale(scale) {
        this._meshScale.copy(scale);
    }

    /**
     * Update viewport clipping planes from current meshScale.
     * Planes clip at ±meshScale/2 in world-space X and Z.
     */
    _updateClippingPlanes() {
        const hx = this._meshScale.x / 2;
        const hz = this._meshScale.z / 2;
        this._clipPlanes[0].set(new THREE.Vector3(1, 0, 0), hx);
        this._clipPlanes[1].set(new THREE.Vector3(-1, 0, 0), hx);
        this._clipPlanes[2].set(new THREE.Vector3(0, 0, 1), hz);
        this._clipPlanes[3].set(new THREE.Vector3(0, 0, -1), hz);
        // Planes are shared by reference — all materials see the update automatically
        // Also push clip bounds to seismicity ShaderMaterials (custom clipping)
        for (const mat of this._seismicityMaterials) {
            if (mat.uniforms?.clipMin) mat.uniforms.clipMin.value.set(-hx, -hz);
            if (mat.uniforms?.clipMax) mat.uniforms.clipMax.value.set(hx, hz);
        }
    }

    /**
     * Recolor all seismicity points using a custom depth→RGB function.
     * @param {Function} colorFn - (depthKm) => [r, g, b] with values in 0-1
     */
    recolorSeismicity(colorFn) {
        for (const layer of this.layers.values()) {
            if (!layer.style?.seismicity) continue;
            const mesh = layer.meshPoints;
            if (!mesh) continue;
            const depths = mesh.userData?.depths;
            const colorAttr = mesh.geometry.attributes.color;
            if (!depths || !colorAttr) continue;
            const arr = colorAttr.array;
            for (let i = 0; i < depths.length; i++) {
                const [r, g, b] = colorFn(depths[i]);
                arr[i * 3] = r;
                arr[i * 3 + 1] = g;
                arr[i * 3 + 2] = b;
            }
            colorAttr.needsUpdate = true;
        }
    }

    /** Update seismicity Y exaggeration (matches depth exag from Elevation folder). */
    setSeismicityExaggeration(exag) {
        const newE = Number(exag) || 1;
        if (newE === (this._seismicityExag || 1)) return;
        this._seismicityExag = newE;
        // Update GEOMETRY positions (not just shader) so raycasting stays in sync
        this.refreshSeismicDepths();
    }

    /**
     * Set the time-reveal threshold for all seismicity materials.
     * @param {number} progress - 0 (no dots) to 1 (all dots visible)
     */
    setTimeProgress(progress) {
        const t = Math.max(0, Math.min(1, progress));
        for (const mat of this._seismicityMaterials) {
            mat.uniforms.u_timeThreshold.value = t;
        }
    }

    /**
     * Create a timeline adapter for progressive earthquake reveal.
     * @returns {{ setProgress(p: number): void }}
     */
    createTimelineAdapter() {
        return {
            setProgress: (p) => this.setTimeProgress(p),
        };
    }

    /**
     * Return active earthquake positions in volume UVW space for ripple effect.
     * @param {number} threshold - current timeline progress 0-1
     * @param {{lonMin,lonMax,latMin,latMax}} viewport - geographic extent
     * @param {number[]} depthLevels - depth level table in km
     * @param {number} [maxCount=16] - max quakes to return
     * @returns {Float32Array} packed RGBA: u, v, w, amplitude (4 floats per quake)
     */
    getActiveQuakeUVWs(threshold, viewport, depthLevels, maxCount = 8) {
        const buf = new Float32Array(maxCount * 4);
        if (!this._quakeCatalog.length || !viewport || !depthLevels?.length) return { data: buf, count: 0 };
        const lonRange = viewport.lonMax - viewport.lonMin;
        const latRange = viewport.latMax - viewport.latMin;
        const pw = 0.09; // extended pulse: 1/3 opaque + 2/3 fade-out
        let count = 0;
        // Scan from most recent arrivals backward (catalog is sorted by timeNorm)
        for (let i = this._quakeCatalog.length - 1; i >= 0 && count < maxCount; i--) {
            const q = this._quakeCatalog[i];
            const age = threshold - q.timeNorm;
            if (age < 0) continue; // not yet arrived
            if (age > pw) break; // past pulse window; all earlier are older
            const freshness = 1.0 - age / pw;
            const u = (q.lon - viewport.lonMin) / lonRange;
            // Texture row 0 = north (latMax), so v is inverted
            const v = (viewport.latMax - q.lat) / latRange;
            const w = depthToTexFrac(q.depthKm, depthLevels);
            if (u < 0 || u > 1 || v < 0 || v > 1) continue; // outside viewport
            // Pack magnitude (integer) + freshness (fractional × 0.1) into q.w
            // Shader recovers: mag = floor(q.w), freshness = fract(q.w) * 10.0
            const packed = Math.floor(Math.min(q.mag, 9)) + freshness * 0.1;
            const off = count * 4;
            buf[off] = u;
            buf[off + 1] = v;
            buf[off + 2] = w;
            buf[off + 3] = packed;
            count++;
        }
        return { data: buf, count };
    }

    /**
     * Update groupPlanar transform to map lon/lat-space geometry into scene coords.
     * Geometry is built with X=lon, Z=-lat so that the group transform handles
     * the viewport → scene mapping without per-vertex rebuild.
     */
    _updatePlanarTransform() {
        const vp = this._viewport;
        if (!vp) return;
        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;
        const sx = this._meshScale.x / lonRange;
        const sz = this._meshScale.z / latRange;
        this.groupPlanar.scale.set(sx, 1, sz);
        this.groupPlanar.position.set(-(vp.lonMin + lonRange / 2) * sx, 0, (vp.latMax - latRange / 2) * sz);
        // Force matrixWorld recalc so raycasting uses the new transform
        // immediately, not after the next renderer.render() frame.
        this.groupPlanar.updateMatrixWorld(true);
    }

    /** Surface and depth exaggeration: the layer's, else the app's. */
    _exaggeration() {
        if (this.exaggeration) return this.exaggeration;
        const APP = this._APP;
        return { surface: APP?.elevationExaggerationSurface || 1, depth: APP?.elevationExaggerationDepth || 1 };
    }

    /**
     * Altitude (metres) a placement stands at over (lon, lat): the reference
     * terrain's ground for surface / seabed, else sea level (placement.js).
     */
    _placedMetres(lon, lat, placement) {
        return placementMetres(placement, this.terrain?.elevationAt(lon, lat));
    }

    /**
     * Where a layer's features stand: 'sea-level', 'surface', 'seabed' or
     * 'data' (earthquakes at their own depth). Placed at once.
     */
    setLayerPlacement(name, placement) {
        const layer = this.layers.get(name);
        if (!layer) return;
        layer.placement = placement;
        this._placeLayer(layer);
    }

    /** Place every layer again, on both projections (terrain or exaggeration changed). */
    place() {
        for (const layer of this.layers.values()) this._placeLayer(layer);
    }

    _placeLayer(layer) {
        const placement = layer.placement;
        // Earthquakes at their own depth
        const quakesAtDepth = !!layer.style?.seismicity && placement === 'data';
        const ownDepth = (key) => quakesAtDepth && key.endsWith('Points');
        if (quakesAtDepth) {
            if (layer.meshPoints) this._placeQuakesPlanar(layer.meshPoints);
            if (layer.spherePoints) this._placeQuakesGlobe(layer.spherePoints);
        }
        const exag = this._exaggeration();

        // Planar geometry is in lon/lat space (X=lon, Z=-lat)
        for (const key of this._viewport ? PLANAR_MESH_KEYS : []) {
            const mesh = layer[key];
            if (!mesh || ownDepth(key)) continue;
            const lift = key === 'meshFill' ? PLANAR_FILL_LIFT : PLANAR_LIFT;
            const y = (lon, lat) => placedY(this._placedMetres(lon, lat, placement), exag) + lift;
            // LineSegments2 uses instanceStart/instanceEnd (interleaved)
            const start = mesh.geometry?.attributes?.instanceStart;
            const pos = start ? start.data.array : mesh.geometry.attributes.position.array;
            for (let i = 0; i < pos.length; i += 3) pos[i + 1] = y(pos[i], -pos[i + 2]);
            if (start) {
                start.data.needsUpdate = true;
                mesh.computeLineDistances();
            } else {
                mesh.geometry.attributes.position.needsUpdate = true;
            }
        }

        // Globe: each vertex moved along its radius
        for (const key of SPHERE_MESH_KEYS) {
            const mesh = layer[key];
            if (!mesh || ownDepth(key)) continue;
            const pos = mesh.geometry.attributes.position.array;
            for (let i = 0; i < pos.length; i += 3) {
                const r = Math.hypot(pos[i], pos[i + 1], pos[i + 2]);
                if (!(r > 0)) continue;
                const lat = Math.asin(pos[i + 1] / r) * RAD2DEG;
                const lon = Math.atan2(pos[i], pos[i + 2]) * RAD2DEG;
                const s = (placedR(this._placedMetres(lon, lat, placement), exag) + GLOBE_LIFT) / r;
                pos[i] *= s;
                pos[i + 1] *= s;
                pos[i + 2] *= s;
            }
            mesh.geometry.attributes.position.needsUpdate = true;
            mesh.geometry.computeBoundingSphere();
        }
    }

    /** Planar earthquake dots at their depth in the reference volume's frame, × the depth exaggeration. */
    _placeQuakesPlanar(mesh) {
        const depths = mesh.userData.depthKm;
        if (!depths) return;
        const exag = this._seismicityExag || 1;
        const pos = mesh.geometry.attributes.position.array;
        for (let i = 0; i < depths.length; i++) pos[i * 3 + 1] = this._depthToWorldY(depths[i]) * exag;
        mesh.geometry.attributes.position.needsUpdate = true;
        mesh.geometry.computeBoundingSphere();
    }

    /** Globe earthquake dots at their depth inside the globe (true proportions). */
    _placeQuakesGlobe(mesh) {
        const depths = mesh.userData.depthKm;
        if (!depths) return;
        const pos = mesh.geometry.attributes.position.array;
        for (let i = 0; i < depths.length; i++) {
            const k = i * 3;
            const r = Math.hypot(pos[k], pos[k + 1], pos[k + 2]);
            if (!(r > 0)) continue;
            const s = (SPHERE_R * (1.0 - Math.abs(depths[i]) / EARTH_RADIUS_KM)) / r;
            pos[k] *= s;
            pos[k + 1] *= s;
            pos[k + 2] *= s;
        }
        mesh.geometry.attributes.position.needsUpdate = true;
        mesh.geometry.computeBoundingSphere();
    }

    _updateGroupVisibility() {
        this.groupPlanar.visible = this._visible && this._projection === 'planar';
        this.groupSpherical.visible = this._visible && this._projection === 'spherical';
    }

    // ========================================================================
    // Layer management
    // ========================================================================

    async loadLayer(name, files) {
        const data = await loadShapefile({ ...files, name });
        const styleKey = _normalizeStyleKey(name);
        const style = STYLE_CATALOG[styleKey]
            ? { ...STYLE_CATALOG[styleKey] }
            : data.geomType.includes('Point')
              ? { ...DEFAULT_POINT_STYLE }
              : { ...DEFAULT_LINE_STYLE };
        if (!style.label) style.label = name;

        const layer = {
            name,
            data,
            style,
            visible: true,
            placement: defaultPlacement(style),
            meshLines: null,
            meshPoints: null,
            meshFill: null,
            meshDecor: null,
            sphereLines: null,
            spherePoints: null,
            sphereFill: null,
            sphereDecor: null,
        };
        this.layers.set(name, layer);
        this._buildLayerPlanar(layer);
        this._buildLayerSpherical(layer);
        log.info(`Layer "${name}": ${data.features.length} features, geom=${data.geomType}`);
        return layer;
    }

    /**
     * Add a pre-parsed layer (from GeoPackageLoader or other source).
     * Same as loadLayer but skips the shapefile fetch.
     * @param {string} name
     * @param {Object} data - {geomType, features, bbox?}
     * @param {Object} [styleOverride] - Merged over the catalogue / default
     *   style. `overlay: {y, sphereR}` draws a flat overlay: thin lines,
     *   square points, no fill, always on top.
     */
    async loadLayerFromData(name, data, styleOverride = null) {
        const styleKey = _normalizeStyleKey(name);
        const gt = (data.geomType || '').toUpperCase();
        const style = STYLE_CATALOG[styleKey]
            ? { ...STYLE_CATALOG[styleKey] }
            : gt.includes('POINT')
              ? { ...DEFAULT_POINT_STYLE }
              : gt.includes('POLYGON')
                ? { ...DEFAULT_POLYGON_STYLE }
                : { ...DEFAULT_LINE_STYLE };
        if (!style.label) style.label = name;
        if (styleOverride) Object.assign(style, styleOverride);

        const layer = {
            name,
            data,
            style,
            visible: true,
            placement: defaultPlacement(style),
            meshLines: null,
            meshOutline: null,
            meshPoints: null,
            meshFill: null,
            meshDecor: null,
            meshDecorFill: null,
            meshDecorEdge: null,
            sphereLines: null,
            spherePoints: null,
            sphereFill: null,
            sphereDecor: null,
        };
        this.layers.set(name, layer);
        this._buildLayerPlanar(layer);
        this._buildLayerSpherical(layer);
        log.info(`Layer "${name}" (pre-parsed): ${data.features.length} features, geom=${data.geomType}`);
        return layer;
    }

    setLayerVisible(name, visible) {
        const layer = this.layers.get(name);
        if (!layer) return;
        layer.visible = visible;
        const meshes = [
            'meshLines',
            'meshOutline',
            'meshPoints',
            'meshFill',
            'meshDecor',
            'meshDecorFill',
            'meshDecorEdge',
            'sphereLines',
            'spherePoints',
            'sphereFill',
            'sphereDecor',
        ];
        for (const k of meshes) {
            if (layer[k]) layer[k].visible = visible;
        }
    }

    /**
     * Change a layer's color at runtime. Updates all meshes (lines, points, fills).
     */
    setLayerColor(name, hexColor) {
        const layer = this.layers.get(name);
        if (!layer) return;
        layer.style.color = hexColor;
        const c = new THREE.Color(hexColor);
        // Lines + outlines
        for (const k of ['meshLines', 'sphereLines']) {
            if (layer[k]?.material) layer[k].material.color.copy(c);
        }
        // Points: shader uColor on the plane, PointsMaterial on the globe
        // (earthquakes keep their magnitude colours)
        for (const k of ['meshPoints', 'spherePoints']) {
            const mat = layer[k]?.material;
            if (!mat || mat.vertexColors) continue;
            if (mat.uniforms?.uColor) mat.uniforms.uColor.value.copy(c);
            else mat.color?.copy(c);
        }
        // Fills
        if (layer.style.fill != null) layer.style.fill = hexColor;
        for (const k of ['meshFill', 'sphereFill']) {
            if (layer[k]?.material) layer[k].material.color.copy(c);
        }
        // Decorations
        for (const k of ['meshDecor', 'meshDecorFill', 'sphereDecor']) {
            if (layer[k]?.material) layer[k].material.color.copy(c);
        }
    }

    /** Opacity of every mesh of a layer (flat overlays). */
    setLayerOpacity(name, opacity) {
        const layer = this.layers.get(name);
        if (!layer) return;
        layer.style.opacity = opacity;
        for (const k of [...PLANAR_MESH_KEYS, ...SPHERE_MESH_KEYS]) {
            if (layer[k]?.material) layer[k].material.opacity = opacity;
        }
    }

    /** Screen size of a layer's points, in pixels. */
    setLayerPointSize(name, px) {
        const layer = this.layers.get(name);
        if (!layer) return;
        layer.style.pointSize = px;
        for (const k of ['meshPoints', 'spherePoints']) {
            const mat = layer[k]?.material;
            if (mat?.uniforms?.uSize) mat.uniforms.uSize.value = px;
            else if (mat?.isPointsMaterial) mat.size = px;
        }
    }

    getLayerNames() {
        return [...this.layers.keys()];
    }

    /**
     * Map earthquake depth (km below surface) to world-Y inside the volume.
     *
     * When depth levels are available on the active volume Dataset, the
     * function maps depthKm → texture-slice fraction → volume world-Y so
     * the dot lands exactly where the (un-remapped) volume texture shows
     * that depth's data. This sidesteps the non-uniform depth-level spacing
     * that otherwise makes physical-depth Y and visual-depth Y diverge.
     *
     * Returns world-Y WITHOUT exaggeration — the caller multiplies by
     * _seismicityExag, which tracks the Elevation folder's depth exag.
     */
    _depthToWorldY(depthKm) {
        const APP = this._APP;
        if (!APP || !APP.WORLD_Y_PER_METER) return PLANAR_Y;

        // Texture-fraction mapping through the reference volume's depth levels
        const ref = APP.volumeDepthReference?.();
        if (ref?.levelsKm?.length > 1) {
            const texFrac = depthToTexFrac(depthKm, ref.levelsKm);
            const topY = ref.topM * APP.WORLD_Y_PER_METER;
            const botY = ref.bottomM * APP.WORLD_Y_PER_METER;
            return topY + (botY - topY) * texFrac;
        }

        // Fallback: linear physical depth
        return -Math.abs(depthKm) * 1000 * APP.WORLD_Y_PER_METER;
    }

    /** Place the planar earthquake dots again, after the reference volume changed (APP.volumeDepthReference). */
    refreshSeismicDepths() {
        for (const layer of this.layers.values()) {
            if (layer.meshPoints && layer.placement === 'data') this._placeQuakesPlanar(layer.meshPoints);
        }
    }

    /** Read the live depth exaggeration from the Elevation folder. */
    _currentVolumeExag() {
        const APP = this._APP;
        if (!APP) return this._seismicityExag || 1;
        return Number.isFinite(APP.elevationExaggerationDepth) ? APP.elevationExaggerationDepth : 1;
    }

    /** Check if a world-space point falls within the data viewport bounds. */
    isPointInViewport(point) {
        const hx = this._meshScale.x / 2;
        const hz = this._meshScale.z / 2;
        return point.x >= -hx && point.x <= hx && point.z >= -hz && point.z <= hz;
    }

    getRaycastTargets() {
        // Points (earthquakes, volcanoes) are picked by onScreenPick's
        // precise screen-space test — exclude them from raycaster targets
        // to avoid false positives from the distance-scaled threshold.
        // Force matrix update — render loop may be idle (FPS=0) so
        // matrixWorld on line meshes could be stale.
        const group = this._projection === 'planar' ? this.groupPlanar : this.groupSpherical;
        group.updateMatrixWorld(true);
        const targets = [];
        const pfx = this._projection === 'planar' ? 'mesh' : 'sphere';
        for (const layer of this.layers.values()) {
            if (!layer.visible) continue;
            const lines = layer[pfx + 'Lines'];
            if (lines) targets.push({ mesh: lines, layer });
        }
        return targets;
    }

    // ========================================================================
    // Planar geometry
    // ========================================================================

    _rebuildAllPlanar() {
        for (const layer of this.layers.values()) this._buildLayerPlanar(layer);
        this._updatePlanarTransform();
        this.place();
    }

    _buildLayerPlanar(layer) {
        const vp = this._viewport;
        if (!vp) return;

        // Dispose old planar meshes
        for (const k of [
            'meshLines',
            'meshOutline',
            'meshPoints',
            'meshFill',
            'meshDecor',
            'meshDecorFill',
            'meshDecorEdge',
        ]) {
            _disposeMesh(layer[k], this.groupPlanar);
            layer[k] = null;
        }

        const features = layer.data.features;
        const style = layer.style;
        // Geometry is built in lon/lat space (X=lon, Z=-lat).
        // groupPlanar transform (set by _updatePlanarTransform) maps to scene coords.
        const lonToX = (lon) => lon;
        const latToZ = (lat) => -lat;

        const lineVerts = [],
            pointVerts = [],
            pointColors = [],
            pointSizes = [],
            pointDepths = [],
            pointTimes = [];
        const pointData = [],
            lineData = [];
        const decorVerts = [];
        const decorTriVerts = []; // filled triangles for sawteeth decorations
        const fillGeoms = [];
        const isSeismicity = !!style.seismicity;
        // Sort seismicity features chronologically so timeNorm is time-proportional
        if (isSeismicity) {
            features.sort((a, b) => (a.properties?.time || 0) - (b.properties?.time || 0));
        }
        const seismicGeo = []; // per-layer catalog for volume ripple
        const seismicDepthKm = []; // per point, to place the dots again (refreshSeismicDepths)
        const overlay = style.overlay; // flat overlay (see loadLayerFromData)
        const baseY = overlay ? overlay.y : PLANAR_Y;
        const hasFill = style.fill != null;
        const decorType = style.decor || DECOR.NONE;
        const decorSpacing = style.decorSpacing || 0.5;

        // Sync seismicity exag with the live volume slot at build time
        // so dots land at the correct depth even if the exag slider
        // fired before this layer existed.
        if (isSeismicity) {
            const liveExag = this._currentVolumeExag();
            if (liveExag !== this._seismicityExag) this._seismicityExag = liveExag;
        }

        for (let fi = 0; fi < features.length; fi++) {
            const f = features[fi];
            const g = f.geometry;
            if (!g) continue;

            if (g.type === 'Point' || g.type === 'MultiPoint') {
                const pts = g.type === 'Point' ? [g.coordinates] : g.coordinates;
                for (const coord of pts) {
                    if (isSeismicity) {
                        const depth = coord[2] || f.properties?.Depth || 0;
                        const mag = f.properties?.Magnitude || f.properties?.mag || 4;
                        pointVerts.push(
                            lonToX(coord[0]),
                            this._depthToWorldY(depth) * (this._seismicityExag || 1),
                            latToZ(coord[1])
                        );
                        seismicDepthKm.push(depth);
                        const [r, gg, b] = _magnitudeToColor(mag);
                        pointColors.push(r, gg, b);
                        pointSizes.push(_magnitudeToSize(mag));
                        pointDepths.push(mag);
                        seismicGeo.push({ lon: coord[0], lat: coord[1], depthKm: Math.abs(depth), mag });
                        pointTimes.push(f.properties?.time || 0);
                    } else {
                        pointVerts.push(lonToX(coord[0]), baseY, latToZ(coord[1]));
                    }
                    pointData.push(fi);
                }
            } else {
                // Lines or polygons — extract coordinate arrays
                let coordSets;
                let isPolygonal = false;
                if (g.type === 'LineString') coordSets = [g.coordinates];
                else if (g.type === 'MultiLineString') coordSets = g.coordinates;
                else if (g.type === 'Polygon') {
                    coordSets = g.coordinates;
                    isPolygonal = true;
                } else if (g.type === 'MultiPolygon') {
                    coordSets = g.coordinates.flat();
                    isPolygonal = true;
                } else continue;

                for (const coords of coordSets) {
                    for (let i = 0; i < coords.length - 1; i++) {
                        lineVerts.push(
                            lonToX(coords[i][0]),
                            baseY,
                            latToZ(coords[i][1]),
                            lonToX(coords[i + 1][0]),
                            baseY,
                            latToZ(coords[i + 1][1])
                        );
                        lineData.push(fi);
                    }

                    // Decorations along polylines
                    if (decorType !== DECOR.NONE) {
                        const dv = _buildDecorPlanar(coords, decorType, decorSpacing, lonToX, latToZ, baseY);
                        for (let j = 0; j < dv.lineVerts.length; j++) decorVerts.push(dv.lineVerts[j]);
                        for (let j = 0; j < dv.triVerts.length; j++) decorTriVerts.push(dv.triVerts[j]);
                    }

                    // Polygon fills
                    if (hasFill && isPolygonal) {
                        const tg = _triangulatePlanar(coords, lonToX, latToZ);
                        if (tg) fillGeoms.push(tg);
                    }
                }
            }
        }

        // Line mesh — with white outline for dark features
        if (lineVerts.length > 0) {
            const c = style.color || 0xaaaaaa;
            const dark = !overlay && _isDark(c);

            if (dark) {
                // Dark features: fat lines via LineSegments2 (real pixel width).
                // White 5px outline underneath, black 3px on top = visible white border.
                const lsg = new LineSegmentsGeometry();
                lsg.setPositions(lineVerts);
                // White outline (5px)
                const outMat = new LineMaterial({
                    color: 0xffffff,
                    linewidth: 5,
                    transparent: true,
                    opacity: 0.8,
                    depthTest: true,
                    depthWrite: false,
                    resolution: new THREE.Vector2(window.innerWidth, window.innerHeight),
                });
                const outMesh = new LineSegments2(lsg, outMat);
                outMesh.renderOrder = 98;
                outMesh.frustumCulled = false;
                outMesh.visible = layer.visible;
                layer.meshOutline = outMesh;
                this.groupPlanar.add(outMesh);

                // Black inner (3px)
                const lsg2 = new LineSegmentsGeometry();
                lsg2.setPositions(lineVerts);
                const innerMat = new LineMaterial({
                    color: c,
                    linewidth: 3,
                    transparent: true,
                    opacity: 0.95,
                    depthTest: true,
                    depthWrite: false,
                    resolution: new THREE.Vector2(window.innerWidth, window.innerHeight),
                });
                const innerMesh = new LineSegments2(lsg2, innerMat);
                innerMesh.renderOrder = 100;
                innerMesh.userData = { layerName: layer.name, featureIndices: lineData, type: 'lines' };
                innerMesh.frustumCulled = false;
                innerMesh.visible = layer.visible;
                layer.meshLines = innerMesh;
                this.groupPlanar.add(innerMesh);
            } else {
                // Non-dark features: standard 1px LineSegments
                const geom = new THREE.BufferGeometry();
                geom.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
                const mat = new THREE.LineBasicMaterial({
                    color: c,
                    transparent: true,
                    opacity: overlay ? (style.opacity ?? 1) : 0.9,
                    depthTest: !overlay,
                    depthWrite: false,
                });
                const mesh = new THREE.LineSegments(geom, mat);
                mesh.renderOrder = 100;
                mesh.userData = { layerName: layer.name, featureIndices: lineData, type: 'lines' };
                mesh.frustumCulled = false;
                mesh.visible = layer.visible;
                layer.meshLines = mesh;
                this.groupPlanar.add(mesh);
            }
        }

        // Decoration mesh (ticks, arrows, chevrons — thin lines)
        if (decorVerts.length > 0) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(decorVerts, 3));
            const mat = new THREE.LineBasicMaterial({
                color: style.color || 0xaaaaaa,
                transparent: true,
                opacity: 0.95,
                depthTest: true,
                depthWrite: false,
            });
            const mesh = new THREE.LineSegments(geom, mat);
            mesh.renderOrder = 102;
            mesh.frustumCulled = false;
            mesh.visible = layer.visible;
            layer.meshDecor = mesh;
            this.groupPlanar.add(mesh);
        }

        // Filled teeth triangles — covers line segments inside triangle area.
        if (decorTriVerts.length > 0) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(decorTriVerts, 3));
            const mat = new THREE.MeshBasicMaterial({
                color: style.color || 0x111111,
                side: THREE.DoubleSide,
                transparent: false,
                depthTest: true,
                depthWrite: true,
            });
            const mesh = new THREE.Mesh(geom, mat);
            mesh.renderOrder = 105;
            mesh.frustumCulled = false;
            mesh.visible = layer.visible;
            layer.meshDecorFill = mesh;
            this.groupPlanar.add(mesh);

            // White edge outline around each tooth triangle (3 edges per tri)
            if (_isDark(style.color || 0)) {
                const edgeVerts = [];
                for (let ti = 0; ti < decorTriVerts.length; ti += 9) {
                    const ax = decorTriVerts[ti],
                        ay = decorTriVerts[ti + 1],
                        az = decorTriVerts[ti + 2];
                    const bx = decorTriVerts[ti + 3],
                        by = decorTriVerts[ti + 4],
                        bz = decorTriVerts[ti + 5];
                    const cx = decorTriVerts[ti + 6],
                        cy = decorTriVerts[ti + 7],
                        cz = decorTriVerts[ti + 8];
                    edgeVerts.push(ax, ay, az, bx, by, bz);
                    edgeVerts.push(bx, by, bz, cx, cy, cz);
                    edgeVerts.push(cx, cy, cz, ax, ay, az);
                }
                const edgeGeom = new THREE.BufferGeometry();
                edgeGeom.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
                const edgeMat = new THREE.LineBasicMaterial({
                    color: 0xffffff,
                    transparent: true,
                    opacity: 0.8,
                    depthTest: false,
                    depthWrite: false,
                });
                const edgeMesh = new THREE.LineSegments(edgeGeom, edgeMat);
                edgeMesh.renderOrder = 106;
                edgeMesh.frustumCulled = false;
                edgeMesh.visible = layer.visible;
                layer.meshDecorEdge = edgeMesh;
                this.groupPlanar.add(edgeMesh);
            }
        }

        // Point mesh — circular per-vertex color+size for seismicity
        if (pointVerts.length > 0) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(pointVerts, 3));

            let mat;
            if (isSeismicity && pointColors.length > 0) {
                geom.setAttribute('color', new THREE.Float32BufferAttribute(pointColors, 3));
                geom.setAttribute('pointSize', new THREE.Float32BufferAttribute(pointSizes, 1));
                // Per-vertex normalized time (0→1) — time-proportional, not index-based
                const nPts = pointSizes.length;
                const timeNorms = new Float32Array(nPts);
                if (nPts > 1 && pointTimes.length === nPts) {
                    let minT = pointTimes[0], maxT = pointTimes[0];
                    for (let i = 1; i < nPts; i++) {
                        if (pointTimes[i] < minT) minT = pointTimes[i];
                        if (pointTimes[i] > maxT) maxT = pointTimes[i];
                    }
                    const range = maxT - minT || 1;
                    for (let i = 0; i < nPts; i++) timeNorms[i] = (pointTimes[i] - minT) / range;
                }
                geom.setAttribute('timeNorm', new THREE.Float32BufferAttribute(timeNorms, 1));
                // Merge catalog entries with their timeNorms for volume ripple
                const catBase = this._quakeCatalog.length;
                for (let i = 0; i < seismicGeo.length; i++) {
                    seismicGeo[i].timeNorm = timeNorms[i];
                }
                this._quakeCatalog.push(...seismicGeo);
                const hx = this._meshScale.x / 2;
                const hz = this._meshScale.z / 2;
                mat = new THREE.ShaderMaterial({
                    uniforms: {
                        clipMin: { value: new THREE.Vector2(-hx, -hz) },
                        clipMax: { value: new THREE.Vector2(hx, hz) },
                        u_timeThreshold: { value: -0.001 },
                    },
                    vertexShader: `
                        attribute float pointSize;
                        attribute float timeNorm;
                        attribute vec3 color;
                        varying vec3 vColor;
                        varying vec3 vWorldPos;
                        varying float vTimeNorm;
                        uniform float u_timeThreshold;
                        void main() {
                            vColor = color;
                            vTimeNorm = timeNorm;
                            vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
                            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                            float age = u_timeThreshold - timeNorm;
                            float pulse = 1.0 + 4.0 * (1.0 - smoothstep(0.0, 0.03, age));
                            gl_PointSize = pointSize * pulse;
                            gl_Position = projectionMatrix * mvPosition;
                        }
                    `,
                    fragmentShader: `
                        uniform vec2 clipMin;
                        uniform vec2 clipMax;
                        uniform float u_timeThreshold;
                        varying vec3 vColor;
                        varying vec3 vWorldPos;
                        varying float vTimeNorm;
                        void main() {
                            if (vTimeNorm > u_timeThreshold) discard;
                            if (vWorldPos.x < clipMin.x || vWorldPos.x > clipMax.x ||
                                vWorldPos.z < clipMin.y || vWorldPos.z > clipMax.y) discard;
                            float r = length(gl_PointCoord - vec2(0.5));
                            if (r > 0.5) discard;
                            // White outline ring + color-filled interior
                            float outer = smoothstep(0.50, 0.44, r);
                            float inner = smoothstep(0.40, 0.32, r);
                            vec3 col = mix(vec3(1.0), vColor, inner);
                            float alpha = outer * 0.95;
                            gl_FragColor = vec4(col, alpha);
                        }
                    `,
                    transparent: true,
                    depthTest: false,
                    depthWrite: false,
                });
                this._seismicityMaterials.push(mat);
                this._seismicityPointCounts.push(nPts);
            } else if (overlay) {
                mat = new THREE.PointsMaterial({
                    color: style.color || 0xcccccc,
                    size: style.pointSize || 3.0,
                    sizeAttenuation: false,
                    transparent: true,
                    opacity: style.opacity ?? 1,
                    depthTest: false,
                    depthWrite: false,
                });
            } else {
                // Non-seismicity points: uniform color + white outline.
                // clipping: true + Three.js includes so material.clippingPlanes
                // clips points outside the data viewport.
                const c = new THREE.Color(style.color || 0xcccccc);
                mat = new THREE.ShaderMaterial({
                    uniforms: { uColor: { value: c }, uSize: { value: style.pointSize || 3.0 } },
                    vertexShader: `
                        #include <clipping_planes_pars_vertex>
                        uniform float uSize;
                        void main() {
                            // <clipping_planes_vertex> reads mvPosition.
                            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                            gl_PointSize = uSize;
                            gl_Position = projectionMatrix * mvPosition;
                            #include <clipping_planes_vertex>
                        }
                    `,
                    fragmentShader: `
                        #include <clipping_planes_pars_fragment>
                        uniform vec3 uColor;
                        void main() {
                            #include <clipping_planes_fragment>
                            float r = length(gl_PointCoord - vec2(0.5));
                            if (r > 0.5) discard;
                            float outer = smoothstep(0.50, 0.44, r);
                            float inner = smoothstep(0.40, 0.32, r);
                            vec3 col = mix(vec3(1.0), uColor, inner);
                            gl_FragColor = vec4(col, outer * 0.95);
                        }
                    `,
                    clipping: true,
                    transparent: true,
                    depthTest: true,
                    depthWrite: false,
                });
            }

            const mesh = new THREE.Points(geom, mat);
            mesh.renderOrder = isSeismicity ? 500 : 101;
            mesh.userData = { layerName: layer.name, featureIndices: pointData, type: 'points' };
            if (isSeismicity) {
                mesh.userData.depths = new Float32Array(pointDepths);
                mesh.userData.depthKm = new Float32Array(seismicDepthKm);
            }
            mesh.frustumCulled = false;
            mesh.visible = layer.visible;
            layer.meshPoints = mesh;
            this.groupPlanar.add(mesh);
        }

        // Polygon fill mesh
        if (fillGeoms.length > 0) {
            const merged = _mergeGeometries(fillGeoms);
            if (merged) {
                const mat = new THREE.MeshBasicMaterial({
                    color: style.fill,
                    transparent: true,
                    opacity: style.fillOpacity || 0.2,
                    side: THREE.DoubleSide,
                    depthTest: true,
                    depthWrite: false,
                });
                const mesh = new THREE.Mesh(merged, mat);
                mesh.renderOrder = 99;
                mesh.frustumCulled = false;
                mesh.visible = layer.visible;
                layer.meshFill = mesh;
                this.groupPlanar.add(mesh);
            }
        }

        // Apply viewport clipping to all planar materials
        for (const k of [
            'meshLines',
            'meshOutline',
            'meshPoints',
            'meshFill',
            'meshDecor',
            'meshDecorFill',
            'meshDecorEdge',
        ]) {
            if (layer[k]?.material) layer[k].material.clippingPlanes = this._clipPlanes;
        }
    }

    // ========================================================================
    // Spherical geometry
    // ========================================================================

    _buildLayerSpherical(layer) {
        for (const k of ['sphereLines', 'spherePoints', 'sphereFill', 'sphereDecor']) {
            _disposeMesh(layer[k], this.groupSpherical);
            layer[k] = null;
        }

        const features = layer.data.features;
        const style = layer.style;
        const isSeismicity = !!style.seismicity;
        // Sort seismicity features chronologically so timeNorm is time-proportional
        if (isSeismicity) {
            features.sort((a, b) => (a.properties?.time || 0) - (b.properties?.time || 0));
        }
        const decorType = style.decor || DECOR.NONE;
        const decorSpacing = style.decorSpacing || 0.5;
        const overlay = style.overlay;
        const R = overlay?.sphereR ?? SPHERE_R;

        const lineVerts = [],
            pointVerts = [],
            pointColors = [],
            pointSizes = [],
            pointTimes = [];
        const pointData = [],
            lineData = [],
            decorVerts = [];
        const quakeDepthKm = []; // per seismicity point, to place it at its depth again

        const toSphere = (lon, lat, R) => lonLatToSphere(lon, lat, R);

        for (let fi = 0; fi < features.length; fi++) {
            const f = features[fi];
            const g = f.geometry;
            if (!g) continue;

            if (g.type === 'Point' || g.type === 'MultiPoint') {
                const pts = g.type === 'Point' ? [g.coordinates] : g.coordinates;
                for (const coord of pts) {
                    if (isSeismicity) {
                        const depth = coord[2] || f.properties?.Depth || 0;
                        const mag = f.properties?.Magnitude || f.properties?.mag || 4;
                        // Place at depth inside the globe
                        const depthR = SPHERE_R * (1.0 - Math.abs(depth) / EARTH_RADIUS_KM);
                        const [x, y, z] = toSphere(coord[0], coord[1], depthR);
                        pointVerts.push(x, y, z);
                        quakeDepthKm.push(depth);
                        const [r, gg, b] = _magnitudeToColor(mag);
                        pointColors.push(r, gg, b);
                        pointSizes.push(_magnitudeToSize(mag));
                        pointTimes.push(f.properties?.time || 0);
                    } else {
                        const [x, y, z] = toSphere(coord[0], coord[1], R);
                        pointVerts.push(x, y, z);
                    }
                    pointData.push(fi);
                }
            } else {
                let coordSets;
                if (g.type === 'LineString') coordSets = [g.coordinates];
                else if (g.type === 'MultiLineString') coordSets = g.coordinates;
                else if (g.type === 'Polygon') coordSets = g.coordinates;
                else if (g.type === 'MultiPolygon') coordSets = g.coordinates.flat();
                else continue;

                for (const coords of coordSets) {
                    for (let i = 0; i < coords.length - 1; i++) {
                        const [x1, y1, z1] = toSphere(coords[i][0], coords[i][1], R);
                        const [x2, y2, z2] = toSphere(coords[i + 1][0], coords[i + 1][1], R);
                        lineVerts.push(x1, y1, z1, x2, y2, z2);
                        lineData.push(fi);
                    }

                    if (decorType !== DECOR.NONE) {
                        const dv = _buildDecorSpherical(coords, decorType, decorSpacing, R);
                        for (let j = 0; j < dv.length; j++) decorVerts.push(dv[j]);
                    }
                }
            }
        }

        if (lineVerts.length > 0) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
            const mesh = new THREE.LineSegments(
                geom,
                new THREE.LineBasicMaterial({
                    color: style.color || 0xaaaaaa,
                    transparent: true,
                    opacity: overlay ? (style.opacity ?? 1) : 1.0,
                    depthTest: !overlay,
                    depthWrite: false,
                })
            );
            mesh.renderOrder = 100;
            mesh.userData = { layerName: layer.name, featureIndices: lineData, type: 'lines' };
            mesh.frustumCulled = false;
            mesh.visible = layer.visible;
            layer.sphereLines = mesh;
            this.groupSpherical.add(mesh);
        }

        if (decorVerts.length > 0) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(decorVerts, 3));
            const mesh = new THREE.LineSegments(
                geom,
                new THREE.LineBasicMaterial({
                    color: style.color || 0xaaaaaa,
                    transparent: true,
                    opacity: 0.9,
                    depthTest: true,
                    depthWrite: false,
                })
            );
            mesh.renderOrder = 102;
            mesh.frustumCulled = false;
            mesh.visible = layer.visible;
            layer.sphereDecor = mesh;
            this.groupSpherical.add(mesh);
        }

        if (pointVerts.length > 0) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(pointVerts, 3));
            let mat;
            if (isSeismicity && pointColors.length > 0) {
                geom.setAttribute('color', new THREE.Float32BufferAttribute(pointColors, 3));
                geom.setAttribute('pointSize', new THREE.Float32BufferAttribute(pointSizes, 1));
                const nPts = pointSizes.length;
                const timeNorms = new Float32Array(nPts);
                if (nPts > 1 && pointTimes.length === nPts) {
                    let minT = pointTimes[0], maxT = pointTimes[0];
                    for (let i = 1; i < nPts; i++) {
                        if (pointTimes[i] < minT) minT = pointTimes[i];
                        if (pointTimes[i] > maxT) maxT = pointTimes[i];
                    }
                    const range = maxT - minT || 1;
                    for (let i = 0; i < nPts; i++) timeNorms[i] = (pointTimes[i] - minT) / range;
                }
                geom.setAttribute('timeNorm', new THREE.Float32BufferAttribute(timeNorms, 1));
                mat = new THREE.ShaderMaterial({
                    uniforms: { u_timeThreshold: { value: -0.001 } },
                    vertexShader: `
                        attribute float pointSize;
                        attribute float timeNorm;
                        attribute vec3 color;
                        uniform float u_timeThreshold;
                        varying vec3 vColor;
                        varying float vTimeNorm;
                        void main() {
                            vColor = color;
                            vTimeNorm = timeNorm;
                            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                            float age = u_timeThreshold - timeNorm;
                            float pulse = 1.0 + 4.0 * (1.0 - smoothstep(0.0, 0.03, age));
                            gl_PointSize = pointSize * pulse;
                            gl_Position = projectionMatrix * mvPosition;
                        }
                    `,
                    fragmentShader: `
                        uniform float u_timeThreshold;
                        varying vec3 vColor;
                        varying float vTimeNorm;
                        void main() {
                            if (vTimeNorm > u_timeThreshold) discard;
                            float r = length(gl_PointCoord - vec2(0.5));
                            if (r > 0.5) discard;
                            float alpha = smoothstep(0.5, 0.38, r) * 0.9;
                            gl_FragColor = vec4(vColor, alpha);
                        }
                    `,
                    transparent: true,
                    depthTest: false,
                    depthWrite: false,
                });
                this._seismicityMaterials.push(mat);
            } else {
                mat = new THREE.PointsMaterial({
                    color: style.color || 0xcccccc,
                    size: style.pointSize || 3.0,
                    sizeAttenuation: false,
                    transparent: true,
                    opacity: overlay ? (style.opacity ?? 1) : 1.0,
                    depthTest: !overlay,
                    depthWrite: false,
                });
            }
            const mesh = new THREE.Points(geom, mat);
            mesh.renderOrder = isSeismicity ? 500 : 101;
            mesh.userData = { layerName: layer.name, featureIndices: pointData, type: 'points' };
            if (isSeismicity) mesh.userData.depthKm = new Float32Array(quakeDepthKm);
            mesh.frustumCulled = false;
            mesh.visible = layer.visible;
            layer.spherePoints = mesh;
            this.groupSpherical.add(mesh);
        }
    }

    // ========================================================================
    // Tooltip
    // ========================================================================

    resolveHit(hit) {
        const ud = hit.object?.userData;
        if (!ud || !ud.layerName) return null;
        const layer = this.layers.get(ud.layerName);
        if (!layer) return null;

        let featureIndex;
        if (ud.type === 'points') {
            featureIndex = ud.featureIndices[hit.index];
        } else if (ud.type === 'lines') {
            const segIdx = Math.floor(hit.index / 2);
            featureIndex = ud.featureIndices[segIdx];
        }
        if (featureIndex == null) return null;
        return { layer, feature: layer.data.features[featureIndex], featureIndex, style: layer.style };
    }

    // ========================================================================
    // Cleanup
    // ========================================================================

    dispose() {
        const keys = [
            'meshLines',
            'meshOutline',
            'meshPoints',
            'meshFill',
            'meshDecor',
            'meshDecorFill',
            'meshDecorEdge',
            'sphereLines',
            'spherePoints',
            'sphereFill',
            'sphereDecor',
        ];
        for (const layer of this.layers.values()) {
            for (const k of keys) {
                const group = k.startsWith('sphere') ? this.groupSpherical : this.groupPlanar;
                _disposeMesh(layer[k], group);
            }
        }
        this.layers.clear();
        this._seismicityMaterials = [];
        this._seismicityPointCounts = [];
        this._quakeCatalog = [];
        // Reset viewport so the next setViewport triggers a full rebuild
        this._viewport = null;
        // Reset group transforms to identity
        this.groupPlanar.scale.set(1, 1, 1);
        this.groupPlanar.position.set(0, 0, 0);
        this.groupPlanar.updateMatrixWorld(true);
    }
}

// ============================================================================
// Helpers
// ============================================================================

/** Placement of a layer whose own layer sets none: quakes at their depth, overlays at sea level, others on the seabed. */
function defaultPlacement(style) {
    if (style.seismicity) return 'data';
    return style.overlay ? 'sea-level' : 'seabed';
}

function _disposeMesh(mesh, group) {
    if (!mesh) return;
    if (group) group.remove(mesh);
    mesh.geometry?.dispose();
    if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
    else mesh.material?.dispose();
}

function _isDark(color) {
    const r = (color >> 16) & 0xff,
        g = (color >> 8) & 0xff,
        b = color & 0xff;
    return (r * 0.299 + g * 0.587 + b * 0.114) / 255 < 0.35;
}

function _normalizeStyleKey(name) {
    return name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
}

function _mergeGeometries(geoms) {
    if (geoms.length === 0) return null;
    if (geoms.length === 1) return geoms[0];
    // Manual merge: concatenate position buffers
    let totalVerts = 0;
    for (const g of geoms) totalVerts += g.attributes.position.count;
    const merged = new Float32Array(totalVerts * 3);
    const indices = [];
    let vOffset = 0,
        iOffset = 0;
    for (const g of geoms) {
        const pos = g.attributes.position.array;
        merged.set(pos, vOffset * 3);
        if (g.index) {
            const idx = g.index.array;
            for (let i = 0; i < idx.length; i++) indices.push(idx[i] + vOffset);
        } else {
            for (let i = 0; i < g.attributes.position.count; i++) indices.push(vOffset + i);
        }
        vOffset += g.attributes.position.count;
        g.dispose();
    }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(merged, 3));
    bg.setIndex(indices);
    return bg;
}
