/**
 * GeoTectonicRenderer.js — Renders vector features (faults, folds, volcanoes,
 * earthquakes, …): lines with FGDC geological decorations (tick marks,
 * teeth, chevrons), points, semi-transparent polygon fills, earthquakes at
 * their depth coloured and sized by magnitude. A layer takes the style a
 * style file gives its name (data/styles, e.g. Prof. Jean Mascle's
 * Geological and Morpho-tectonic Map of the Mediterranean Domain, CCGM/CIESM
 * 2012), else a neutral look for its geometry.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { createLogger } from '../../utils/Logger.js';
import { depthToTexFrac } from '../../utils/depthMapping.js';
import { MAGNITUDE_RAMP, magnitudeColour } from '../../utils/gradientRamp.js';
import { GLOBE_R, LEGACY_PLANAR_Y, lonLatToSphere, metersToWorldY } from '../../utils/CoordinateTransforms.js';
import { FinestGround, placedR, placedY, placementMetres } from '../../utils/placement.js';
import { globePerMetre, grownRadius } from '../../layers/grownGlobe.js';
import { loadShapefile } from '../../data/loaders/ShapefileLoader.js';
import { featureStyle, quakeFields } from '../../data/featureStyles.js';

const log = createLogger('GeoTectonicRenderer');

// ============================================================================
// Decorations along fault and fold lines — FGDC geological symbology
// ============================================================================

/** The decorations a style may name (style files: decor). */
const DECOR = {
    NONE: 'none',
    TICK: 'tick', // Normal faults: short perpendicular tick on downthrown side
    TOOTH: 'tooth', // Thrust/reverse: filled triangle (tooth) on overriding plate
    HALF_ARROW: 'half-arrow', // Strike-slip: half-arrow showing lateral sense
    CHEVRON_OUT: 'chevron-out', // Anticline: outward-pointing chevron (diverging from axis)
    CHEVRON_IN: 'chevron-in', // Syncline: inward-pointing chevron (converging to axis)
    SPREAD: 'spread', // Accretion axis: spreading ridge double arrows
};

/**
 * The style a style file gives a layer of that name, colours as numbers,
 * without what only the legend reads; null when no file names it.
 * @param {string} name - The layer's name
 * @returns {Promise<Object|null>}
 */
export async function fileStyle(name) {
    const style = await featureStyle(name);
    if (!style) return null;
    delete style.description;
    delete style.legendSymbol;
    const toNumber = (c) => (typeof c === 'string' ? parseInt(c.replace('#', ''), 16) : c);
    if (style.color != null) style.color = toNumber(style.color);
    if (style.fill != null) style.fill = toNumber(style.fill);
    return style;
}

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
// As on the plane: its Quadtree draws the plane's levels (was 0.002, over the coarser globe of the time: ~13 km, which
// shifted placed lines and points off their place in a tilted view; Kaveh 2026-11-26, "Floating layers first")
const GLOBE_LIFT = PLANAR_LIFT;
const RAD2DEG = 180 / Math.PI;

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
 * @param {string} decorType - A DECOR name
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
    constructor() {
        this.terrain = null; // the reference terrain features are placed on ({elevationAt}), set by the layer
        this.exaggeration = null; // {surface, depth}, set by the layer
        // () → {levelsKm, topM, bottomM} of the volume earthquake dots line up with, or null; set by the layer
        this.depthReference = null;
        this.magnitudeStops = MAGNITUDE_RAMP.stops; // earthquake colours: the dataset's own stops, set by the layer
        // The layer's cut at the globe's data viewport box (GlobeBoxClip), set by the layer: on the globe every
        // material draws only inside it, picks too (Kaveh 2026-11-16, "Inside the box only")
        this.globeClip = null;
        this._growth = 1; // how many times the globe is grown (setGrowth)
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

    /** @returns {number[]} [r, g, b] (0..1) of an earthquake of that magnitude */
    magnitudeColor(mag) {
        return magnitudeColour(this.magnitudeStops, mag);
    }

    /**
     * Colour the earthquakes, on both projections, by these magnitude-ramp stops.
     * @param {{position: number, color: string}[]} stops - Positions 0..1 over MAGNITUDE_RAMP min..max
     */
    setMagnitudeStops(stops) {
        this.magnitudeStops = stops;
        for (const layer of this.layers.values()) {
            if (!layer.style?.seismicity) continue;
            for (const mesh of [layer.meshPoints, layer.spherePoints]) {
                const mags = mesh?.userData?.magnitudes;
                const colorAttr = mesh?.geometry.attributes.color;
                if (!mags || !colorAttr) continue;
                for (let i = 0; i < mags.length; i++) colorAttr.array.set(this.magnitudeColor(mags[i]), i * 3);
                colorAttr.needsUpdate = true;
            }
        }
    }

    /** Update seismicity Y exaggeration (matches depth exag from Elevation folder). */
    setSeismicityExaggeration(exag) {
        const newE = Number(exag) || 1;
        if (newE === (this._seismicityExag || 1)) return;
        this._seismicityExag = newE;
        // Update GEOMETRY positions (not just shader) so raycasting stays in sync
        this.refreshSeismicDepths();
        this._applyQuakeDepths();
    }

    /**
     * The globe grown k times (Kaveh 2026-11-15, "Like the plane"): the features' lifts and heights over k, the
     * earthquakes at the volume's depth scale (globePerMetre). Placed again on the globe.
     * @param {number} k - At least 1
     */
    setGrowth(k) {
        if (k === this._growth) return;
        this._growth = k;
        this._applyQuakeDepths();
    }

    /** The globe's positions again on the CPU (the features' lifts and heights; the dots' picks), after setGrowth. */
    placeGlobe() {
        for (const layer of this.layers.values()) this._placeLayer(layer, true);
    }

    /**
     * The globe's earthquake dots at their depth on the GPU, every frame the growth or the depth exaggeration
     * changes (their shader: the per-metre scale; at their own depth or as placed on the CPU).
     */
    _applyQuakeDepths() {
        const perMetre = globePerMetre(this._growth, this._seismicityExag || 1);
        for (const layer of this.layers.values()) {
            const u = layer.spherePoints?.material?.uniforms;
            if (!u?.uPerMetre) continue;
            u.uPerMetre.value = perMetre;
            u.uAtDepth.value = layer.placement === 'data' ? 1 : 0;
        }
    }

    /**
     * Globe radius of an earthquake at `depthKm` (Kaveh 2026-11-16, "Like the plane": "Earthquakes follow the
     * volume"): where the reference volume shows that depth (_depthMetres, as on the plane), at true Earth
     * proportions while the plane's exaggerated scale would reach deeper, the plane's scale once it is the shallower.
     */
    _globeQuakeR(depthKm) {
        return 1 + this._depthMetres(depthKm) * globePerMetre(this._growth, this._seismicityExag || 1);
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
     * The earthquakes drawn, in time order: {lon, lat, depthKm, mag, timeNorm}
     * (timeNorm 0..1 over their times), e.g. for the seismology module's shells.
     * @returns {Object[]}
     */
    get quakeCatalog() {
        return this._quakeCatalog;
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

    /** Surface and depth exaggeration: the layer's, else none. */
    _exaggeration() {
        return this.exaggeration ?? { surface: 1, depth: 1 };
    }

    /**
     * Altitude (metres) a placement stands at over (lon, lat), point k of a
     * mesh: the finest reference-terrain ground read there for surface /
     * seabed; for 'data', a point's own altitude, never under the ground (a
     * depth below the sea surface recorded on land stands on the land), none:
     * the surface; else sea level (placement.js).
     */
    _placedMetres(mesh, k, lon, lat, placement) {
        const own = mesh.userData.ownMetres;
        if (placement !== 'surface' && placement !== 'seabed' && !(placement === 'data' && own)) {
            return placementMetres(placement, NaN);
        }
        const ground = (mesh.userData.ground ??= new FinestGround()).at(this.terrain, k, lon, lat);
        if (placement !== 'data') return placementMetres(placement, ground);
        if (!Number.isFinite(own[k])) return placementMetres('surface', ground);
        return Number.isFinite(ground) ? Math.max(own[k], ground) : own[k];
    }

    /**
     * Where a layer's features stand: 'sea-level', 'surface', 'seabed' or
     * 'data' (earthquakes at their own depth, other points at their own
     * altitude). Placed at once.
     */
    setLayerPlacement(name, placement) {
        const layer = this.layers.get(name);
        if (!layer) return;
        layer.placement = placement;
        this._placeLayer(layer);
        this._applyQuakeDepths();
    }

    /** Place every layer again, on both projections (terrain or exaggeration changed). */
    place() {
        for (const layer of this.layers.values()) this._placeLayer(layer);
    }

    /**
     * @param {Object} layer
     * @param {boolean} [globeOnly] - The globe alone (its growth changed)
     */
    _placeLayer(layer, globeOnly = false) {
        const placement = layer.placement;
        // Earthquakes at their own depth
        const quakesAtDepth = !!layer.style?.seismicity && placement === 'data';
        const ownDepth = (key) => quakesAtDepth && key.endsWith('Points');
        if (quakesAtDepth) {
            if (layer.meshPoints && !globeOnly) this._placeQuakesPlanar(layer.meshPoints);
            if (layer.spherePoints) this._placeQuakesGlobe(layer.spherePoints);
        }
        const exag = this._exaggeration();

        // Planar geometry is in lon/lat space (X=lon, Z=-lat)
        for (const key of this._viewport && !globeOnly ? PLANAR_MESH_KEYS : []) {
            const mesh = layer[key];
            if (!mesh || ownDepth(key)) continue;
            const lift = key === 'meshFill' ? PLANAR_FILL_LIFT : PLANAR_LIFT;
            // LineSegments2 uses instanceStart/instanceEnd (interleaved)
            const start = mesh.geometry?.attributes?.instanceStart;
            const pos = start ? start.data.array : mesh.geometry.attributes.position.array;
            for (let i = 0; i < pos.length; i += 3) {
                const metres = this._placedMetres(mesh, i / 3, pos[i], -pos[i + 2], placement);
                pos[i + 1] = placedY(metres, exag) + lift;
            }
            if (start) {
                start.data.needsUpdate = true;
                mesh.computeLineDistances();
            } else {
                mesh.geometry.attributes.position.needsUpdate = true;
            }
            // A raycast tests the bounds first (thick lines a tight box): they follow the placed heights
            mesh.geometry.computeBoundingBox();
            mesh.geometry.computeBoundingSphere();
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
                const metres = this._placedMetres(mesh, i / 3, lon, lat, placement);
                // Lift and height over the globe's growth
                const s = grownRadius(placedR(metres, exag) + GLOBE_LIFT, this._growth) / r;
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

    /** Globe earthquake dots at their depth inside the globe (_globeQuakeR: as the volume shows it). */
    _placeQuakesGlobe(mesh) {
        const depths = mesh.userData.depthKm;
        if (!depths) return;
        const pos = mesh.geometry.attributes.position.array;
        const metres = mesh.geometry.attributes.aDepthM;
        for (let i = 0; i < depths.length; i++) {
            const k = i * 3;
            const r = Math.hypot(pos[k], pos[k + 1], pos[k + 2]);
            if (!(r > 0)) continue;
            if (metres) metres.array[i] = this._depthMetres(depths[i]);
            const s = this._globeQuakeR(depths[i]) / r;
            pos[k] *= s;
            pos[k + 1] *= s;
            pos[k + 2] *= s;
        }
        mesh.geometry.attributes.position.needsUpdate = true;
        if (metres) metres.needsUpdate = true;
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
        const style =
            (await fileStyle(name)) ??
            (data.geomType.includes('Point') ? { ...DEFAULT_POINT_STYLE } : { ...DEFAULT_LINE_STYLE });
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
     * @param {Object} [styleOverride] - Merged over the style file's /
     *   neutral style. `overlay: {y, sphereR}` draws a flat overlay: thin lines,
     *   square points, no fill, always on top.
     */
    async loadLayerFromData(name, data, styleOverride = null) {
        const gt = (data.geomType || '').toUpperCase();
        const style =
            (await fileStyle(name)) ??
            (gt.includes('POINT')
                ? { ...DEFAULT_POINT_STYLE }
                : gt.includes('POLYGON')
                  ? { ...DEFAULT_POLYGON_STYLE }
                  : { ...DEFAULT_LINE_STYLE });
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
        this._sizePoints(layer, px);
    }

    /** A layer's points drawn `factor` times their size, a blink's frame (1: their own size). */
    setLayerPulse(name, factor) {
        const layer = this.layers.get(name);
        if (layer) this._sizePoints(layer, (layer.style.pointSize || DEFAULT_POINT_STYLE.pointSize) * factor);
    }

    _sizePoints(layer, px) {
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
     * _seismicityExag, the layer's depth exaggeration.
     */
    _depthToWorldY(depthKm) {
        return metersToWorldY(this._depthMetres(depthKm));
    }

    /**
     * Earthquake depth (km below surface) as the reference volume shows it, in signed metres: through its depth
     * levels' texture fraction (the volume's top to bottom), else the depth itself. Both projections place the dots
     * with it (the plane in world Y, the globe in its radius).
     */
    _depthMetres(depthKm) {
        // Texture-fraction mapping through the reference volume's depth levels
        const ref = this.depthReference?.();
        if (ref?.levelsKm?.length > 1) {
            const texFrac = depthToTexFrac(depthKm, ref.levelsKm);
            return ref.topM + (ref.bottomM - ref.topM) * texFrac;
        }

        // Fallback: linear physical depth
        return -Math.abs(depthKm) * 1000;
    }

    /** Place the earthquake dots again, after the reference volume or the depth exaggeration changed. */
    refreshSeismicDepths() {
        for (const layer of this.layers.values()) {
            if (layer.placement !== 'data') continue;
            if (layer.meshPoints) this._placeQuakesPlanar(layer.meshPoints);
            if (layer.spherePoints) this._placeQuakesGlobe(layer.spherePoints);
        }
    }

    /** Check if a world-space point falls within the data viewport bounds (on the globe: its box). */
    isPointInViewport(point) {
        if (this._projection === 'spherical') {
            return this.globeClip ? this.globeClip.hasAt(point.x, point.y, point.z) : true;
        }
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
            pointMags = [],
            pointTimes = [];
        const pointData = [],
            lineData = [];
        const decorVerts = [];
        const decorTriVerts = []; // filled triangles for sawteeth decorations
        const fillGeoms = [];
        const isSeismicity = !!style.seismicity;
        const fields = quakeFields(style);
        // Sort seismicity features chronologically so timeNorm is time-proportional
        if (isSeismicity) {
            const time = (f) => f.properties?.[fields.time] || 0;
            features.sort((a, b) => time(a) - time(b));
        }
        const seismicGeo = []; // per-layer catalog for volume ripple
        const seismicDepthKm = []; // per point, to place the dots again (refreshSeismicDepths)
        // Points with their own altitudes (style.ownHeights): each one's, NaN where none (Placement 'data')
        const ownHeights = !!style.ownHeights;
        const ownMetres = [];
        const overlay = style.overlay; // flat overlay (see loadLayerFromData)
        const baseY = overlay ? overlay.y : PLANAR_Y;
        const hasFill = style.fill != null;
        const decorType = style.decor || DECOR.NONE;
        const decorSpacing = style.decorSpacing || 0.5;

        for (let fi = 0; fi < features.length; fi++) {
            const f = features[fi];
            const g = f.geometry;
            if (!g) continue;

            if (g.type === 'Point' || g.type === 'MultiPoint') {
                const pts = g.type === 'Point' ? [g.coordinates] : g.coordinates;
                for (const coord of pts) {
                    if (isSeismicity) {
                        const depth = coord[2] || f.properties?.[fields.depth] || 0;
                        const mag = f.properties?.[fields.magnitude] || 4;
                        pointVerts.push(
                            lonToX(coord[0]),
                            this._depthToWorldY(depth) * (this._seismicityExag || 1),
                            latToZ(coord[1])
                        );
                        seismicDepthKm.push(depth);
                        const [r, gg, b] = this.magnitudeColor(mag);
                        pointColors.push(r, gg, b);
                        pointSizes.push(_magnitudeToSize(mag));
                        pointMags.push(mag);
                        seismicGeo.push({ lon: coord[0], lat: coord[1], depthKm: Math.abs(depth), mag });
                        pointTimes.push(f.properties?.[fields.time] || 0);
                    } else {
                        pointVerts.push(lonToX(coord[0]), baseY, latToZ(coord[1]));
                        if (ownHeights) ownMetres.push(altitudeOf(coord));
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
                mesh.userData.magnitudes = new Float32Array(pointMags);
                mesh.userData.depthKm = new Float32Array(seismicDepthKm);
            } else if (ownHeights) {
                mesh.userData.ownMetres = new Float32Array(ownMetres);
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
        const fields = quakeFields(style);
        // Sort seismicity features chronologically so timeNorm is time-proportional
        if (isSeismicity) {
            const time = (f) => f.properties?.[fields.time] || 0;
            features.sort((a, b) => time(a) - time(b));
        }
        const decorType = style.decor || DECOR.NONE;
        const decorSpacing = style.decorSpacing || 0.5;
        const overlay = style.overlay;
        // Its lift over the globe's growth (placed again on its heights by _placeLayer)
        const R = grownRadius(overlay?.sphereR ?? SPHERE_R, this._growth);

        const lineVerts = [],
            pointVerts = [],
            pointColors = [],
            pointSizes = [],
            pointMags = [],
            pointTimes = [];
        const pointData = [],
            lineData = [],
            decorVerts = [];
        const quakeDepthKm = []; // per seismicity point, to place it at its depth again
        // Points with their own altitudes (style.ownHeights): each one's, NaN where none (Placement 'data')
        const ownHeights = !!style.ownHeights;
        const ownMetres = [];

        const toSphere = (lon, lat, R) => lonLatToSphere(lon, lat, R);

        for (let fi = 0; fi < features.length; fi++) {
            const f = features[fi];
            const g = f.geometry;
            if (!g) continue;

            if (g.type === 'Point' || g.type === 'MultiPoint') {
                const pts = g.type === 'Point' ? [g.coordinates] : g.coordinates;
                for (const coord of pts) {
                    if (isSeismicity) {
                        const depth = coord[2] || f.properties?.[fields.depth] || 0;
                        const mag = f.properties?.[fields.magnitude] || 4;
                        // Place at depth inside the globe
                        const depthR = this._globeQuakeR(depth);
                        const [x, y, z] = toSphere(coord[0], coord[1], depthR);
                        pointVerts.push(x, y, z);
                        quakeDepthKm.push(depth);
                        const [r, gg, b] = this.magnitudeColor(mag);
                        pointColors.push(r, gg, b);
                        pointSizes.push(_magnitudeToSize(mag));
                        pointMags.push(mag);
                        pointTimes.push(f.properties?.[fields.time] || 0);
                    } else {
                        const [x, y, z] = toSphere(coord[0], coord[1], R);
                        pointVerts.push(x, y, z);
                        if (ownHeights) ownMetres.push(altitudeOf(coord));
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
                // Each dot's depth as the volume shows it, in signed metres (_depthMetres): the shader places it
                // every frame as the globe grows (uPerMetre), as the volume's shell follows it
                geom.setAttribute(
                    'aDepthM',
                    new THREE.Float32BufferAttribute(Float32Array.from(quakeDepthKm, (d) => this._depthMetres(d)), 1)
                );
                mat = new THREE.ShaderMaterial({
                    uniforms: {
                        u_timeThreshold: { value: -0.001 },
                        uPerMetre: { value: globePerMetre(this._growth, this._seismicityExag || 1) },
                        uAtDepth: { value: layer.placement === 'data' ? 1 : 0 },
                    },
                    vertexShader: `
                        attribute float pointSize;
                        attribute float timeNorm;
                        attribute vec3 color;
                        attribute float aDepthM;
                        uniform float u_timeThreshold;
                        uniform float uPerMetre;
                        uniform float uAtDepth;
                        varying vec3 vColor;
                        varying float vTimeNorm;
                        void main() {
                            vColor = color;
                            vTimeNorm = timeNorm;
                            // At their own depth: on the volume's depth scale now (the CPU's positions are for picks)
                            vec3 placed = uAtDepth > 0.5 ? normalize(position) * (1.0 + aDepthM * uPerMetre) : position;
                            vec4 mvPosition = modelViewMatrix * vec4(placed, 1.0);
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
            if (isSeismicity) {
                mesh.userData.magnitudes = new Float32Array(pointMags);
                mesh.userData.depthKm = new Float32Array(quakeDepthKm);
            } else if (ownHeights) {
                mesh.userData.ownMetres = new Float32Array(ownMetres);
            }
            mesh.frustumCulled = false;
            mesh.visible = layer.visible;
            layer.spherePoints = mesh;
            this.groupSpherical.add(mesh);
        }

        // On the globe only inside its data viewport box
        for (const key of SPHERE_MESH_KEYS) if (layer[key]) this.globeClip?.patch(layer[key].material);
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
            // A thick line (LineSegments2) hit names its segment; a thin one its first vertex
            const segIdx = hit.faceIndex ?? Math.floor(hit.index / 2);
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

/** A point's own altitude in metres (GeoJSON's third coordinate), NaN when it has none. */
function altitudeOf(coord) {
    return Number.isFinite(coord[2]) ? coord[2] : NaN;
}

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
