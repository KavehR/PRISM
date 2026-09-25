/**
 * TerrainScene.js — Streaming GEBCO 2024 bathymetric terrain.
 *
 * Creates a DEMTileRenderer and streams tiles as the geographic center
 * moves.  The mesh is reparented into a _yawPivot group at the world
 * origin; the pivot rotates by geographic heading while the camera
 * quaternion contains only pitch and roll (rigid-parent-yaw).  Mesh
 * position within the pivot is set per-frame from the sub-pixel
 * offsetDelta (getOffsetDelta or cold-LOD mosaicOrigin displacement).
 * The mesh scale maps DEM pixels to scene units: horizontal via
 * viewScale (DEM coverage / viewScale) with local cos(lat) correction,
 * vertical via independent surface/depth exaggeration factors
 * (default 4/4) and startViewScale / viewScale.  Y=2 is a
 * presentation anchor, not a physical altitude.
 *
 * Uses LayerSync.syncStandaloneDEM() for zoom calculation, center
 * update, mesh displacement, and throttled tile renders — the same
 * DEM streaming operations that the main PRISM viewport uses.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { DEMTileRenderer } from '../../rendering/renderers/DEMTileRenderer.js';
import { WMSOverlayRenderer } from '../../rendering/renderers/WMSOverlayRenderer.js';
import { LayerSync } from '../../app/LayerSync.js';

// ── Constants ────────────────────────────────────────────────────────

// Scene reference: how many scene units the viewable longitude range
// maps to.  Camera at Y=2, FOV 70°, ~15° downward pitch intersects Y=0
// at ~7.4 units forward.  16.0 gives ±12 units half-width at initial
// conditions (viewScale=30, demCoverage=45°), comfortably covering
// the oblique frustum including roll and yaw at any heading.
const SCENE_EXTENT = 16.0;

// Vertical: 1 mesh Y unit = 100 km
const METRES_PER_SCENE_UNIT = 100000;

// DEM configuration
const TILE_SIZE     = 256;
const PLANE_SIZE    = 2048;
const INITIAL_ZOOM  = 6;
const DEFAULT_SEGMENTS = 1023;   // 1024x1024 vertices, single mesh
const RESOLUTION_OPTIONS = [256, 512, 1024, 1536, 2048]; // backing vertices per side
const METADATA_URL  = '/prism/data/GEBCO_2024_metadata.json';
const TILE_FOLDER   = '/prism/data/GEBCO_2024_tile_lz4';

// Vertical
const DEFAULT_VERT_EXAG = 4;

// NASA Blue Marble WMS (approved endpoint)
const WMS_URL   = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
const WMS_LAYER = 'BlueMarble_ShadedRelief_Bathymetry';

// Debug wireframe ramp: N=7 equidistant stops at positions i/(N-1).
// Stored as a 7-texel DataTexture; fragment shader remaps UV to texel
// centers via debugRampStops uniform for exact stop/interpolation.
// Domain mapped by existing normMin/normMax from GEBCO metadata.
const DEBUG_RAMP_STOPS = [
    [0,   0,   0.4],   // 0/6  dark blue
    [0,   0,   1.0],   // 1/6  blue
    [0,   1.0, 1.0],   // 2/6  cyan
    [0,   1.0, 0  ],   // 3/6  green
    [1.0, 1.0, 0  ],   // 4/6  yellow
    [1.0, 0,   0  ],   // 5/6  red
    [1.0, 1.0, 1.0],   // 6/6  white
];

// Reusable temporaries for camera frustum footprint (avoids per-frame alloc)
const _invProjView = new THREE.Matrix4();
const _ndcPt = new THREE.Vector4();

export class TerrainScene {
    /**
     * @param {THREE.Scene} scene
     * @param {THREE.WebGLRenderer} renderer
     * @param {Object} [opts]
     * @param {number} [opts.verticalExaggeration] - default 4
     * @param {number} [opts.startViewScale] - initial view scale for vertical reference (default 30)
     * @param {THREE.PerspectiveCamera} [opts.camera] - camera for frustum footprint computation
     * @param {string|null} [opts.imagery] - 'nasa' selects NASA mode on boot; default uses GEBCO gradient
     */
    constructor(scene, renderer, opts = {}) {
        this.scene    = scene;
        this.renderer = renderer;
        this.vertExag = opts.verticalExaggeration ?? DEFAULT_VERT_EXAG;
        this._surfExag  = this.vertExag;
        this._depthExag = this.vertExag;
        this.dem      = null;
        this.wms      = null;
        this._ready   = false;
        this._disposed = false;
        this._tilesRendered = false;

        // Reference view scale for vertical zoom proportionality
        this._startViewScale = opts.startViewScale ?? 30;

        // Camera reference for frustum footprint computation
        this._camera = opts.camera ?? null;

        // Last known latitude for cos(lat) metric correction
        this._lastLat = 42.9;

        // LayerSync instance (standalone — no ViewportManager needed)
        this._layerSync = new LayerSync({}, null);

        // Surface mode: 'gebco' | 'nasa' | 'wireframe'
        this._surfaceMode = opts.imagery === 'nasa' ? 'nasa' : 'gebco';

        // Ramp texture references (set after DEM init)
        this._gebcoRamp = null;   // DEM's original gradientTexture
        this._debugRamp = null;   // lazy-created 7-texel debug ramp

        // Callback for programmatic mode changes (HUD sync)
        this.onSurfaceModeChange = null;

        // Last known state for WMS refresh
        this._lastGeoBounds = null;

        // Yaw pivot: terrain-only parent at world origin, rotating +heading
        this._yawPivot = new THREE.Group();
        scene.add(this._yawPivot);

        // Mesh resolution (segments = vertices − 1)
        this._segments = DEFAULT_SEGMENTS;

        // Disk index state
        this._diskCosLat = 0;
        this._diskTriCount = 0;
        this._lastIndexVersion = 0;  // monotonic counter for wireframe cache invalidation
        this._wireEdgeArray = null;  // lazy Uint32Array for precomputed wireframe edges
        this._wireEdgeAttr = null;   // lazy BufferAttribute wrapping edge array

        // Resolution-change callbacks
        this.onResolutionChange = null;
        this.onSamplingInvalidate = null;
        this.onExaggerationChange = null;
        this._exagSamplingDirty = false;
    }

    // ── Initialisation ───────────────────────────────────────────────

    async init() {
        const dem = new DEMTileRenderer(this.scene, {
            planeSize: PLANE_SIZE,
            tileSize: TILE_SIZE,
            initialZoom: INITIAL_ZOOM,
            folder: TILE_FOLDER,
            coordinateScale: 1.0,
            planarSegments: DEFAULT_SEGMENTS,
        });
        this.dem = dem;
        dem.init();

        // Snap atlas commits to the vertex sampling stride so the
        // sampling grid stays phase-locked across origin changes.
        dem._latticeAlignedPan = true;

        const gl = this.renderer.getContext();
        dem.setGLContext(gl, this.renderer);

        await dem.loadMetadata(METADATA_URL);

        if (this._disposed) {
            dem.setVisible(false);
            dem.dispose();
            this.dem = null;
            return;
        }

        // Vertical scale: 1 scene Y unit = 100 km
        const baseRescaleY = 1.0 / METRES_PER_SCENE_UNIT;
        dem.setBaseRescales(baseRescaleY, baseRescaleY);
        dem.setElevationExaggeration(this._surfExag, this._depthExag);

        // Shading
        dem.setShadingModel('blinn-phong');
        dem.setDiffuseIntensity(1.0);
        dem.setAmbient(0.05);
        dem.setSpecularIntensity(0.5);
        dem.setGlossiness(0.2);

        // Ready callback — fires after DEM commits mosaicOrigin and
        // _renderedZoom, so _demCommittedBounds() returns coherent
        // geography for the just-committed atlas.
        dem.onTilesRendered = () => {
            this._tilesRendered = true;
            this._ready = !this._disposed;
            // Refresh WMS overlay with bounds derived from the committed DEM
            // state (not the cached _lastGeoBounds which may be one frame stale).
            if (this.wms && this._surfaceMode === 'nasa') {
                const bounds = this._demCommittedBounds();
                if (bounds) {
                    this.wms.refreshFromDEM(bounds, !!dem._isSettled);
                }
            }
        };

        dem.planeMesh.visible = true;
        dem.planeMesh.frustumCulled = false;
        dem._datasetVisible = true;
        dem.setVisible(true);

        // Reparent mesh into yaw pivot and build circular disk index
        this._yawPivot.add(dem.planeMesh);
        this._buildDiskIndex(
            Math.max(Math.cos(this._lastLat * Math.PI / 180), 0.01));

        // Save GEBCO gradient ramp from the DEM's owned property (not from
        // a material uniform, which may be overridden by mode changes).
        this._gebcoRamp = dem.gradientTexture ?? null;

        // Apply the surface mode that was stored before DEM existed.
        // Default is gebco — DEM init already leaves it in that state.
        if (this._surfaceMode !== 'gebco') {
            this._applySurfaceMode();
        }
    }

    _initWMS(dem) {
        const wms = new WMSOverlayRenderer(this.scene, {
            serverUrl: WMS_URL,
            layerName: WMS_LAYER,
            version: '1.1.1',
            bbox: { west: -180, east: 180, south: -90, north: 90 },
            formats: ['image/jpeg', 'image/png'],
            tileMode: true,
            yPosition: 0,
        });
        // Drape mode: no separate mesh — texture composited onto DEM
        wms.planarMesh.visible = false;
        wms.sphereMesh.visible = false;
        this.scene.remove(wms.planarMesh);
        this.scene.remove(wms.sphereMesh);
        wms.isDrapeMode = true;

        // Flight opt-in: schedule visible-tile fetches during continuous
        // movement instead of deferring all work to the settle timer.
        wms.continuousTravel = true;

        wms.onTileComposite = (canvasTex, compositeBounds) => {
            if (!this.dem || this._surfaceMode !== 'nasa') return;
            // setOverlayTexture resets overlayPanOffset to (0,0) and records
            // _overlayCompositeGeoCenter from compositeBounds.
            this.dem.setOverlayTexture(canvasTex, 1.0, compositeBounds);
            // The compositor may snap the canvas origin to the texel grid
            // for seam-free integer placement, shifting the published bounds
            // by up to half a texel from the DEM's committed geography.
            // Apply the initial offset so this frame renders correctly;
            // subsequent frames' updateAtlasView tracks from the recorded
            // _overlayCompositeGeoCenter.
            const demBounds = this._demCommittedBounds();
            if (demBounds) {
                const olW = compositeBounds.east - compositeBounds.west;
                const olH = compositeBounds.north - compositeBounds.south;
                if (olW > 0 && olH > 0) {
                    const demCLon = (demBounds.west + demBounds.east) / 2;
                    const demCLat = (demBounds.south + demBounds.north) / 2;
                    const olCLon = (compositeBounds.west + compositeBounds.east) / 2;
                    const olCLat = (compositeBounds.south + compositeBounds.north) / 2;
                    let dLon = demCLon - olCLon;
                    if (dLon > 180) dLon -= 360;
                    if (dLon < -180) dLon += 360;
                    const mats = [this.dem.planeMaterial,
                                  this.dem._cpuMaterial,
                                  this.dem._atlasMaterial];
                    for (const mat of mats) {
                        if (mat?.uniforms?.overlayPanOffset) {
                            mat.uniforms.overlayPanOffset.value.set(
                                dLon / olW,
                                (demCLat - olCLat) / olH);
                        }
                    }
                }
            }
        };

        // Provide live geo bounds derived from committed DEM state so
        // settle-composite, recovery and per-arrival re-composite all use
        // geography coherent with the actually-displayed atlas.
        wms._getDrapeGeoBounds = () => this._demCommittedBounds();

        // Store a viewport state so refreshFromDEM has a _vp to check
        wms._vp = { scaleX: 1, scaleZ: 1, lonMin: -180, lonMax: 180,
                     latMin: -90, latMax: 90 };

        this.wms = wms;
    }

    /**
     * Derive geographic bounds from the DEM's committed mosaicOrigin and
     * _renderedZoom — read-only, no DEM mutation.  Matches the formula
     * used by the DEM's own overlayPanOffset computation so overlay
     * publication bounds are coherent with the displayed atlas.
     * Falls back to cached _lastGeoBounds if DEM state is unavailable.
     * @private
     */
    _demCommittedBounds() {
        const dem = this.dem;
        if (!dem?.metadata || !dem.planeMaterial?.uniforms?.mosaicOrigin) {
            return this._lastGeoBounds;
        }
        const z = dem._renderedZoom ?? dem.zoom;
        const ts = dem.tileSize;
        const ps = dem.planeSize;
        const md = dem.metadata;
        const ms = (ts * (1 << z)) / md.width;
        const ax = Math.round((dem.alignmentOffset?.x || 0) * ms);
        const ay = Math.round((dem.alignmentOffset?.y || 0) * ms);
        const mo = dem.planeMaterial.uniforms.mosaicOrigin.value;
        const mosaicSize = ts * (1 << z);
        const oYPad = (mosaicSize - md.height * ms) / 2;
        const cpx = (mo.x - ax) + ps / 2;
        const cpy = (mo.y - ay) + ps / 2;
        const centerLon = md.minX + (cpx / ms) * md.resX;
        const centerLat = md.maxY + ((cpy - oYPad) / ms) * md.resY;
        const covLon = (ps / ms) * md.resX;
        const covLat = (ps / ms) * Math.abs(md.resY);
        if (covLon <= 0 || covLat <= 0) return this._lastGeoBounds;
        return {
            west:  centerLon - covLon / 2,
            east:  centerLon + covLon / 2,
            south: centerLat - covLat / 2,
            north: centerLat + covLat / 2,
        };
    }

    // ── Per-frame streaming update ───────────────────────────────────

    /**
     * Sync DEM tiles to the given geographic state.  Call once per frame.
     * @param {number} lat - degrees
     * @param {number} lon - degrees
     * @param {number} viewScale - longitude degrees visible
     * @returns {{ effectiveZoom:number,
     *             footprintLon:number, footprintLat:number }|null}
     */
    update(lat, lon, viewScale, heading) {
        if (!this.dem || this._disposed) return null;
        if (!this.dem.metadata) return null;

        this._lastLat = lat;
        const cosLat = Math.max(Math.cos(lat * Math.PI / 180), 0.01);

        // Rotate terrain pivot to geographic heading
        this._yawPivot.rotation.y = heading;

        // Rebuild disk index when cos(lat) shifts by one quad at the
        // boundary — 1/segments in the normalised grid metric.
        if (Math.abs(cosLat - this._diskCosLat) > 1.0 / this._segments) {
            this._buildDiskIndex(cosLat);
        }

        // Heading-independent frustum footprint for LOD selection.
        // Camera has pitch/roll only; terrain pivot applies heading.
        const footprint = this._computeFootprint(viewScale, lat);
        const lodRange = Math.max(footprint.lonRange, footprint.latRange);

        const info = this._layerSync.syncStandaloneDEM(
            this.dem, lat, lon, lodRange, footprint.latRange);
        if (!info) return null;

        // Viewport-relative scale: DEM coverage / view range, scaled to
        // SCENE_EXTENT scene units.  As viewScale decreases (zoom in),
        // the mesh grows — continuous descent/ascent effect.
        const geoSize = this.dem._geoPhysSize ?? PLANE_SIZE;
        const scalePerPixel = SCENE_EXTENT * (info.demLonCoverage / viewScale) / geoSize;

        // Vertical: proportional to horizontal zoom so terrain relief
        // tracks the descent/ascent and exaggeration stays consistent.
        const vertZoom = this._startViewScale / viewScale;
        this.dem.planeMesh.scale.set(
            scalePerPixel * cosLat,  // X → E-W (longitude compressed)
            scalePerPixel,           // Z → N-S (after -PI/2 rotation)
            vertZoom                 // Y → vertical
        );

        // Sub-tile position offset in pivot's local frame (mesh displacement)
        const d = info.offsetDelta;
        this.dem.planeMesh.position.set(
            d.dx * scalePerPixel * cosLat, 0, d.dy * scalePerPixel);

        // Cache geo bounds for WMS — use atlas-aligned center (accounts
        // for integer mosaicOrigin rounding) so the imagery composition
        // aligns with the DEM texture on the same mesh.
        const dpx = info.degPerPix || 0;
        const aLon = lon + info.offsetDelta.dx * dpx;
        const aLat = lat - info.offsetDelta.dy * dpx;
        this._lastGeoBounds = {
            west:  aLon - info.demLonCoverage / 2,
            east:  aLon + info.demLonCoverage / 2,
            south: aLat - info.demLatCoverage / 2,
            north: aLat + info.demLatCoverage / 2,
        };

        return {
            effectiveZoom: info.effectiveZoom,
            footprintLon: footprint.lonRange,
            footprintLat: footprint.latRange,
        };
    }

    // ── Camera frustum footprint ──────────────────────────────────────

    /**
     * Conservative camera frustum footprint at Y=0 ground plane.
     *
     * Densely samples all four frustum edges (not just corners) because a
     * near-horizon grazing ray can intersect Y=0 much farther than any
     * corner.  Each edge is subdivided into EDGE_SUBDIVS segments; the
     * extremal ground-plane hit across all samples defines the bbox.
     *
     * For each frustum edge, the point where the ray direction crosses
     * dy=0 (horizon) is the analytical maximum-distance point on that edge.
     * We find this by interpolating the two NDC endpoints and computing the
     * t where dy=0 — the intersection just inside the horizon is the
     * farthest ground hit on that edge.
     *
     * Scene-to-geographic conversion:
     *   degreesLon = sceneX * viewScale / (SCENE_EXTENT * cos(lat))
     *   degreesLat = sceneZ * viewScale / SCENE_EXTENT
     *
     * Ground distance is capped at SCENE_EXTENT (finite mesh boundary).
     * @private
     */
    _computeFootprint(viewScale, lat) {
        const cam = this._camera;
        if (!cam) {
            return { lonRange: viewScale, latRange: viewScale * 0.75 };
        }

        cam.updateMatrixWorld();
        _invProjView.copy(cam.projectionMatrix).invert();
        _invProjView.premultiply(cam.matrixWorld);

        const camY = cam.position.y;
        let maxDist = 0;
        let hitCount = 0;

        // Unproject NDC point to world direction (relative to camera)
        const unproject = (nx, ny) => {
            _ndcPt.set(nx, ny, 1, 1).applyMatrix4(_invProjView);
            _ndcPt.divideScalar(_ndcPt.w);
            return {
                dx: _ndcPt.x - cam.position.x,
                dy: _ndcPt.y - cam.position.y,
                dz: _ndcPt.z - cam.position.z,
            };
        };

        // Track the maximum ground-plane distance from the camera's
        // nadir.  A single scalar is heading-independent: the terrain
        // pivot can rotate to any heading, so the farthest scene-space
        // hit can align with any geographic axis.
        const processRay = (dx, dy, dz) => {
            if (dy >= -0.001) return; // above or at horizon
            const t = -camY / dy;
            const ix = dx * t;
            const iz = dz * t;
            const d = Math.min(Math.sqrt(ix * ix + iz * iz), SCENE_EXTENT);
            if (d > maxDist) maxDist = d;
            hitCount++;
        };

        // Four far-plane corners
        const corners = [
            unproject(-1, -1), unproject(1, -1),
            unproject(1,  1),  unproject(-1, 1),
        ];
        for (const c of corners) processRay(c.dx, c.dy, c.dz);

        // Edge subdivisions and analytical horizon-crossing points
        const EDGE_SUBDIVS = 8;
        const edges = [[0,1],[1,2],[2,3],[3,0]];
        for (const [ai, bi] of edges) {
            const a = corners[ai], b = corners[bi];
            for (let k = 1; k < EDGE_SUBDIVS; k++) {
                const s = k / EDGE_SUBDIVS;
                const dx = a.dx + (b.dx - a.dx) * s;
                const dy = a.dy + (b.dy - a.dy) * s;
                const dz = a.dz + (b.dz - a.dz) * s;
                processRay(dx, dy, dz);
            }
            const ddy = b.dy - a.dy;
            if (Math.abs(ddy) > 1e-10) {
                const sHorizon = -a.dy / ddy;
                const sClamp = Math.min(Math.max(sHorizon - 0.001, 0), 1);
                const dx = a.dx + (b.dx - a.dx) * sClamp;
                const dy = a.dy + (b.dy - a.dy) * sClamp;
                const dz = a.dz + (b.dz - a.dz) * sClamp;
                processRay(dx, dy, dz);
            }
        }

        if (hitCount === 0) {
            return { lonRange: viewScale, latRange: viewScale * 0.75 };
        }

        // 20% margin for tile-border prefetch
        maxDist *= 1.2;

        // Heading-independent geographic ranges: maxDist can align with
        // any geographic axis due to the yaw pivot, so use it for both.
        // cosLat compression on longitude gives the worst-case range.
        const cosLat = Math.max(Math.cos(lat * Math.PI / 180), 0.01);
        const lonRange = 2 * maxDist * viewScale / (SCENE_EXTENT * cosLat);
        const latRange = 2 * maxDist * viewScale / SCENE_EXTENT;

        return {
            lonRange: Math.max(viewScale * 0.3, lonRange),
            latRange: Math.max(viewScale * 0.3, latRange),
        };
    }

    // ── Wireframe edge cache (lazy — allocated on first wireframe use) ─

    _ensureWireEdgeCache() {
        const needed = this._segments * this._segments * 12;
        if (this._wireEdgeAttr && this._wireEdgeArray.length >= needed) return;
        this._wireEdgeArray = new Uint32Array(needed);
        this._wireEdgeAttr = new THREE.BufferAttribute(this._wireEdgeArray, 1);
    }

    _computeWireEdges(triIndices, triIndexCount) {
        const wa = this._wireEdgeArray;
        let w = 0;
        for (let i = 0; i < triIndexCount; i += 3) {
            const a = triIndices[i], b = triIndices[i + 1], c = triIndices[i + 2];
            wa[w++] = a; wa[w++] = b;
            wa[w++] = b; wa[w++] = c;
            wa[w++] = c; wa[w++] = a;
        }
        const attr = this._wireEdgeAttr;
        attr.count = w;
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, w);
        attr.needsUpdate = true;
    }

    // ── Disk index ───────────────────────────────────────────────────

    /**
     * Arithmetic disk-index builder.  Derives vertex indices from the
     * PlaneGeometry winding formula (a,b,d / b,c,d) — no stored original
     * index copy needed.  Sets the index on the supplied geometry.
     *
     * @param {THREE.BufferGeometry} geom
     * @param {number} segs  - segment count (vertices − 1)
     * @param {number} cosLat - clamped cos(latitude)
     * @returns {{ triCount:number, indexArray:Uint32Array, indexCount:number }}
     * @private
     */
    _buildDiskIndexOn(geom, segs, cosLat) {
        const S = segs;
        const S1 = S + 1;
        const R2 = 0.25;
        const invCL2 = 1 / (cosLat * cosLat);

        let count = 0;
        for (let iy = 0; iy < S; iy++) {
            const ny = (iy + 0.5) / S - 0.5;
            const nyTerm = ny * ny * invCL2;
            if (nyTerm > R2) continue;
            for (let ix = 0; ix < S; ix++) {
                const nx = (ix + 0.5) / S - 0.5;
                if (nx * nx + nyTerm <= R2) count++;
            }
        }

        const disk = new Uint32Array(count * 6);
        let out = 0;
        for (let iy = 0; iy < S; iy++) {
            const ny = (iy + 0.5) / S - 0.5;
            const nyTerm = ny * ny * invCL2;
            if (nyTerm > R2) continue;
            const rowBase = S1 * iy;
            const nextRow = S1 * (iy + 1);
            for (let ix = 0; ix < S; ix++) {
                const nx = (ix + 0.5) / S - 0.5;
                if (nx * nx + nyTerm <= R2) {
                    const a = rowBase + ix;
                    const b = nextRow + ix;
                    const c = b + 1;
                    const d = a + 1;
                    disk[out++] = a; disk[out++] = b; disk[out++] = d;
                    disk[out++] = b; disk[out++] = c; disk[out++] = d;
                }
            }
        }

        geom.setIndex(new THREE.BufferAttribute(disk, 1));
        return { triCount: count * 2, indexArray: disk, indexCount: out };
    }

    /**
     * Build circular disk index on the live mesh geometry and update
     * instance state.  Called from update() on latitude-band changes.
     * @param {number} cosLat - clamped cos(latitude)
     * @private
     */
    _buildDiskIndex(cosLat) {
        const geom = this.dem.planeMesh.geometry;
        const result = this._buildDiskIndexOn(geom, this._segments, cosLat);
        this._lastIndexVersion++;
        geom.index.version = this._lastIndexVersion;
        this._diskCosLat = cosLat;
        this._diskTriCount = result.triCount;

        if (geom._precomputedWireframe) {
            this._ensureWireEdgeCache();
            this._computeWireEdges(result.indexArray, result.indexCount);
            geom._precomputedWireframe = this._wireEdgeAttr;
        }
    }

    // ── Resolution change ─────────────────────────────────────────────

    /** Current mesh resolution (vertices per side). */
    get resolution() { return this._segments + 1; }

    /** Available resolution options (vertices per side). */
    static get resolutionOptions() { return RESOLUTION_OPTIONS; }

    /**
     * Build a BufferGeometry matching PlaneGeometry layout with bounded
     * typed-array construction (no JS-array intermediaries).
     * @param {number} segs - segment count
     * @returns {THREE.BufferGeometry}
     * @private
     */
    _buildCandidateGeometry(segs) {
        const S = segs;
        const S1 = S + 1;
        const vertCount = S1 * S1;
        const half = PLANE_SIZE / 2;
        const step = PLANE_SIZE / S;

        const positions = new Float32Array(vertCount * 3);
        const normals   = new Float32Array(vertCount * 3);
        const uvs       = new Float32Array(vertCount * 2);

        let pI = 0, nI = 0, uI = 0;
        for (let iy = 0; iy <= S; iy++) {
            const py = -(iy * step - half);
            const v  = 1 - iy / S;
            for (let ix = 0; ix <= S; ix++) {
                positions[pI++] = ix * step - half;
                positions[pI++] = py;
                positions[pI++] = 0;
                normals[nI++] = 0; normals[nI++] = 0; normals[nI++] = 1;
                uvs[uI++] = ix / S;
                uvs[uI++] = v;
            }
        }

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geom.setAttribute('normal',   new THREE.BufferAttribute(normals, 3));
        geom.setAttribute('uv',       new THREE.BufferAttribute(uvs, 2));
        geom.parameters = {
            width: PLANE_SIZE, height: PLANE_SIZE,
            widthSegments: S,  heightSegments: S,
        };
        return geom;
    }

    /**
     * Change mesh resolution.  Builds a complete candidate (geometry,
     * disk index, wire cache) before mutating any live state.  Forces
     * a GPU upload via a test render; rolls back on recoverable GL
     * errors or renderer exceptions.  Old geometry is kept alive
     * until the test succeeds.
     *
     * Synchronous — no async stale-completion risk.
     * True WebGL context loss is not recoverable by JS try/catch;
     * reported but not claimed as rolled back.
     *
     * N=2048 equatorial wire draw: ~39.5M indices.  Exceeds
     * Firefox's documented 30M draw cap (bug 2024851).
     * All five N verified on Chrome 153.
     *
     * Transition-peak memory at 42.9°N (CPU typed arrays; GPU
     * mirrors approximately equal.  Excludes atlas textures,
     * driver overhead, GC temporaries):
     *
     *   N      no-wire CPU    with-wire CPU
     *   512     11.994 MB        —
     *   1024    48.005 MB        —
     *   1536       —          221.132 MB
     *   2048       —          393.207 MB
     *
     * Neighbor 1536→2048 with wire: ~614 MB CPU per side (old +
     * new alive during GPU probe); GPU mirrors add approximately
     * equal.
     *
     * @param {number} n - vertices per side (must be in RESOLUTION_OPTIONS)
     * @returns {boolean} true on successful commit, false on any failure
     */
    setResolution(n) {
        if (this._disposed || !this._ready) return false;
        if (!this.dem?.planeMesh?.geometry) return false;
        const segs = n - 1;
        if (segs === this._segments) return true;
        if (!RESOLUTION_OPTIONS.includes(n)) return false;
        if (TerrainScene.resolutionUnsupportedReason(n)) return false;

        const dem  = this.dem;
        const mesh = dem.planeMesh;
        const oldGeom = mesh.geometry;
        const gl = this.renderer.getContext();
        if (!gl || gl.isContextLost()) return false;
        const cosLat = Math.max(Math.cos(this._lastLat * Math.PI / 180), 0.01);
        const wireActive = !!oldGeom._precomputedWireframe;

        // Physical dimensions must match the DEM's planeSize (both
        // derived from PLANE_SIZE = 2048).  Guard against drift.
        if (dem.planeSize !== PLANE_SIZE) return false;

        // Invalidate performance sampling before any allocation or
        // GPU probe so no prior-resolution Potential FPS persists,
        // even on a failed CPU or GPU transition.
        this.onSamplingInvalidate?.();

        // ── Build complete candidate (all CPU allocations guarded) ──
        let candidate, diskResult, wireCache;
        try {
            candidate  = this._buildCandidateGeometry(segs);
            diskResult = this._buildDiskIndexOn(candidate, segs, cosLat);
            if (wireActive) {
                const cap = segs * segs * 12;
                const wa  = new Uint32Array(cap);
                const wAt = new THREE.BufferAttribute(wa, 1);
                let w = 0;
                const di = diskResult.indexArray;
                const dc = diskResult.indexCount;
                for (let i = 0; i < dc; i += 3) {
                    const a = di[i], b = di[i+1], c = di[i+2];
                    wa[w++] = a; wa[w++] = b;
                    wa[w++] = b; wa[w++] = c;
                    wa[w++] = c; wa[w++] = a;
                }
                wAt.count = w;
                wAt.clearUpdateRanges();
                wAt.addUpdateRange(0, w);
                wAt.needsUpdate = true;
                wireCache = { array: wa, attr: wAt };
            }
        } catch (e) {
            console.warn('Resolution change failed (CPU allocation):', e);
            if (candidate) candidate.dispose();
            return false;
        }

        // Set wire opt-in on candidate BEFORE the test render so
        // Three.js uses precomputed edges, not auto-generation.
        if (wireCache) candidate._precomputedWireframe = wireCache.attr;

        // ── GPU upload test render ──────────────────────────────────
        // Swap geometry onto mesh and render one frame to force GPU
        // buffer upload.  Old geometry stays alive for rollback.
        const oldWireRef = wireActive ? this._wireEdgeAttr : null;
        oldGeom._precomputedWireframe = null;
        mesh.geometry    = candidate;
        dem.planeGeometry = candidate;

        // Bounded stale-error drain (max 8)
        for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) {}

        let glErr = gl.NO_ERROR;
        try {
            this.renderer.render(this.scene, this._camera);
            glErr = gl.isContextLost()
                ? gl.CONTEXT_LOST_WEBGL
                : gl.getError();
        } catch (renderEx) {
            // renderer.render threw — treat as failed probe
            console.warn('Resolution probe render threw:', renderEx);
            glErr = gl.isContextLost()
                ? gl.CONTEXT_LOST_WEBGL
                : (gl.getError() || 0xFFFF);
        }

        if (glErr !== gl.NO_ERROR) {
            // ── Rollback — old geometry still alive ─────────────────
            mesh.geometry    = oldGeom;
            dem.planeGeometry = oldGeom;
            if (wireActive && oldWireRef) {
                oldGeom._precomputedWireframe = oldWireRef;
            }
            candidate._precomputedWireframe = null;
            candidate.dispose();

            if (glErr === gl.CONTEXT_LOST_WEBGL) {
                console.error('WebGL context lost during resolution change');
            } else {
                console.warn('Resolution change failed (GL 0x' +
                    glErr.toString(16) + ')');
            }
            return false;
        }

        // ── GPU upload succeeded — full commit ──────────────────────
        const dIdx = dem._disposables.indexOf(oldGeom);
        if (dIdx !== -1) dem._disposables.splice(dIdx, 1);
        oldGeom.dispose();
        dem.trackDisposable(candidate);

        this._segments        = segs;
        dem._planarSegments   = segs;
        this._diskCosLat      = cosLat;
        this._diskTriCount    = diskResult.triCount;
        this._lastIndexVersion++;
        candidate.index.version = this._lastIndexVersion;

        if (wireCache) {
            this._wireEdgeArray = wireCache.array;
            this._wireEdgeAttr  = wireCache.attr;
        } else {
            this._wireEdgeArray = null;
            this._wireEdgeAttr  = null;
        }

        // Invalidate in-flight DEM renders and explicitly schedule a
        // fresh render at the new stride.  Stationary
        // syncStandaloneDEM may not trigger one when center/LOD/range
        // are unchanged.  Committed atlas/offset/cold-LOD state is
        // preserved until the new render completes.
        dem._renderVersion++;
        clearTimeout(dem._settleTimer);
        clearTimeout(dem._renderTimer);
        clearTimeout(dem._postRenderFillTimer);
        if (dem._fetchAbort) dem._fetchAbort.abort();
        dem.renderTiles();

        this.onResolutionChange?.(n);
        return true;
    }

    /**
     * Return a short reason string if resolution N is unsupported on
     * this browser, or null if supported.  Firefox enforces a 30M
     * draw-index cap (bug 2024851); N=2048 equatorial wire exceeds
     * it, so 2048 is disabled there for all surfaces.  Every enabled
     * N must support GEBCO, NASA and Wireframe.  All five N are
     * preserved on Chrome.
     * @param {number} n - vertices per side
     * @returns {string|null}
     */
    static resolutionUnsupportedReason(n) {
        if (n < 2048) return null;
        if (/Firefox\//i.test(navigator.userAgent || ''))
            return `${n} exceeds Firefox 30M draw cap`;
        return null;
    }

    // ── Surface mode ─────────────────────────────────────────────────

    get surfaceMode() { return this._surfaceMode; }

    /**
     * Build a 7-texel 1D DataTexture with exact stop colors.
     * GPU LINEAR filter gives exact adjacent-stop interpolation when the
     * fragment shader remaps UV to texel centers via debugRampStops uniform.
     * Created once and cached.
     * @private
     */
    _createDebugRamp() {
        if (this._debugRamp) return this._debugRamp;
        const N = DEBUG_RAMP_STOPS.length; // 7
        const data = new Uint8Array(N * 4);
        for (let i = 0; i < N; i++) {
            const s = DEBUG_RAMP_STOPS[i];
            const idx = i * 4;
            data[idx]     = (s[0] * 255 + 0.5) | 0;
            data[idx + 1] = (s[1] * 255 + 0.5) | 0;
            data[idx + 2] = (s[2] * 255 + 0.5) | 0;
            data[idx + 3] = 255;
        }
        const tex = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat);
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        this._debugRamp = tex;
        return tex;
    }

    /**
     * Switch the authoritative surface mode.  Records selection immediately;
     * material changes are deferred until DEM metadata is fully loaded
     * (indicated by _gebcoRamp being non-null).
     * Camera, heading, speed, nav, mesh geometry, DEM resolution are unchanged.
     * @param {'gebco'|'nasa'|'wireframe'} mode
     */
    setSurfaceMode(mode) {
        if (this._disposed) return;
        if (mode !== 'gebco' && mode !== 'nasa' && mode !== 'wireframe') return;
        if (mode === this._surfaceMode) return;
        this._surfaceMode = mode;
        // Material changes require fully-initialised DEM (metadata loaded,
        // gradient available).  _gebcoRamp is set at the end of init() after
        // metadata; if null, init() will call _applySurfaceMode() itself.
        if (this._gebcoRamp) this._applySurfaceMode();
        this.onSurfaceModeChange?.(mode);
    }

    /**
     * Apply _surfaceMode to materials, overlay, WMS.  Called from init()
     * (post-metadata) and from setSurfaceMode() (live switch).
     * Requires _gebcoRamp and this.dem to be ready.
     * @private
     */
    _applySurfaceMode() {
        const dem = this.dem;
        if (!dem || !this._gebcoRamp) return;
        const geom = dem.planeMesh?.geometry;
        if (geom) geom._precomputedWireframe = null;
        const mode = this._surfaceMode;
        const mats = [dem.planeMaterial,
                      dem._cpuMaterial,
                      dem._atlasMaterial].filter(Boolean);

        switch (mode) {
            case 'gebco':
                // Restore GEBCO gradient on DEM's own property (material-swap safe)
                dem.gradientTexture = this._gebcoRamp;
                for (const m of mats) {
                    if (m.uniforms.rampTexture) m.uniforms.rampTexture.value = this._gebcoRamp;
                    if (m.uniforms.debugRampStops) m.uniforms.debugRampStops.value = 0;
                    if (m.uniforms.overlayOpacity) m.uniforms.overlayOpacity.value = 0;
                    m.wireframe = false;
                }
                if (this.wms) this.wms._datasetVisible = false;
                break;

            case 'nasa': {
                dem.gradientTexture = this._gebcoRamp;
                for (const m of mats) {
                    if (m.uniforms.rampTexture) m.uniforms.rampTexture.value = this._gebcoRamp;
                    if (m.uniforms.debugRampStops) m.uniforms.debugRampStops.value = 0;
                    m.wireframe = false;
                }
                // Lazy-init WMS on first NASA selection
                if (!this.wms) this._initWMS(dem);
                this.wms._datasetVisible = true;
                // Clear any stale overlay from previous NASA session — its
                // geographic registration may no longer match the current DEM
                // position.  With null texture + overlayOpacity=1 the shader
                // suppresses gradient to black (immediate black fallback).
                dem.setOverlayTexture(null);
                for (const m of mats) {
                    if (m.uniforms.overlayOpacity) m.uniforms.overlayOpacity.value = 1.0;
                }
                // Trigger fresh tile fetch — but only if the DEM has
                // already committed its first tiles (valid mosaicOrigin).
                // During init(), _tilesRendered is still false; the first
                // valid refresh comes via onTilesRendered once the DEM
                // commits, matching the old _imagery startup timing.
                if (this._tilesRendered) {
                    const bounds = this._demCommittedBounds();
                    if (bounds) this.wms.refreshFromDEM(bounds);
                }
                break;
            }

            case 'wireframe': {
                const debugRamp = this._createDebugRamp();
                // Swap DEM's owned gradientTexture so _ensurePlanarMaterial
                // and setUseAtlas material syncs pick up the debug ramp.
                dem.gradientTexture = debugRamp;
                for (const m of mats) {
                    if (m.uniforms.rampTexture) m.uniforms.rampTexture.value = debugRamp;
                    if (m.uniforms.debugRampStops) m.uniforms.debugRampStops.value = DEBUG_RAMP_STOPS.length;
                    if (m.uniforms.overlayOpacity) m.uniforms.overlayOpacity.value = 0;
                    m.wireframe = true;
                }
                if (this.wms) this.wms._datasetVisible = false;
                // Catch up from current disk index and activate opt-in
                if (geom) {
                    this._ensureWireEdgeCache();
                    this._computeWireEdges(geom.index.array, geom.index.count);
                    geom._precomputedWireframe = this._wireEdgeAttr;
                }
                break;
            }
        }
    }

    // ── Exaggeration ─────────────────────────────────────────────────

    /**
     * Set independent surface/depth exaggeration factors.
     * Validates, clamps 0–500, rounds to 0.1 precision, skips unchanged.
     * @param {number} surface - topography multiplier (0 = flat, 4 = default)
     * @param {number} depth   - bathymetry multiplier (0 = flat, 4 = default)
     */
    setExaggeration(surface, depth) {
        if (this._disposed) return;
        if (typeof surface !== 'number' || !Number.isFinite(surface)) return;
        if (typeof depth   !== 'number' || !Number.isFinite(depth))   return;
        surface = Math.round(Math.max(0, Math.min(500, surface)) * 10) / 10;
        depth   = Math.round(Math.max(0, Math.min(500, depth))   * 10) / 10;
        if (surface === this._surfExag && depth === this._depthExag) return;
        this._surfExag  = surface;
        this._depthExag = depth;
        if (this.dem) this.dem.setElevationExaggeration(surface, depth);
        this._exagSamplingDirty = true;
        this.onExaggerationChange?.(surface, depth);
    }

    getExaggeration() {
        return { surface: this._surfExag, depth: this._depthExag };
    }

    // ── Accessors ────────────────────────────────────────────────────

    get ready() { return this._ready; }

    // ── Lifecycle ────────────────────────────────────────────────────

    dispose() {
        this._disposed = true;
        this._ready = false;
        this.onSurfaceModeChange = null;
        if (this.wms) {
            if (this.dem) this.dem.setOverlayTexture(null);
            this.wms.dispose();
            this.wms = null;
        }
        if (this.dem) {
            // Clear wireframe opt-in before geometry disposal so
            // onGeometryDispose handles GPU buffer cleanup normally.
            if (this.dem.planeMesh?.geometry)
                this.dem.planeMesh.geometry._precomputedWireframe = null;
            // Restore DEM's owned gradientTexture before disposal so the
            // debug ramp texture is disposed exactly once by TerrainScene.
            if (this._gebcoRamp) this.dem.gradientTexture = this._gebcoRamp;
            this.dem.onTilesRendered = null;
            this.dem._renderVersion++;
            clearTimeout(this.dem._postRenderFillTimer);
            if (this.dem._fetchAbort) this.dem._fetchAbort.abort();
            if (this.dem._tileAtlas) this.dem._tileAtlas.dispose();
            this.dem.setVisible(false);
            this.dem.dispose();
            this.dem = null;
        }
        // Release yaw pivot and index backing (safe during init too —
        // pivot exists from constructor, mesh may not yet be reparented)
        if (this._yawPivot) {
            this.scene.remove(this._yawPivot);
            this._yawPivot = null;
        }
        this.onResolutionChange = null;
        this.onSamplingInvalidate = null;
        this.onExaggerationChange = null;
        this._wireEdgeAttr = null;
        this._wireEdgeArray = null;
        if (this._debugRamp) {
            this._debugRamp.dispose();
            this._debugRamp = null;
        }
        this._gebcoRamp = null;
    }
}
