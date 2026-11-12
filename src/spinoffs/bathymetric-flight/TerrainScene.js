/**
 * TerrainScene.js — Streaming terrain of a tiled DEM.
 *
 * The DEM is the one the page's manifest names (FlightManifest.js); its
 * tile pyramid is read from the `pyramid` block of its metadata
 * (demPyramid.js: tile folder, zoom range, formats, alignment), as the
 * app's DEM layer reads it.  An optional imagery drape (a WMS entry of the
 * manifest) can replace the DEM's own colour ramp.
 *
 * Creates a DEMTileRenderer and streams tiles as the geographic center
 * moves.  The mesh is reparented into a _yawPivot group at the world
 * origin; the pivot rotates by geographic heading while the camera
 * quaternion contains only pitch and roll (rigid-parent-yaw).  Mesh
 * position within the pivot is set per-frame from the sub-pixel
 * offsetDelta (getOffsetDelta or cold-LOD mosaicOrigin displacement).
 * The mesh scale maps DEM pixels to scene units: horizontal via
 * viewScale (DEM coverage / viewScale) uniform on both axes,
 * vertical fixed at 1.0 (independent surface/depth exaggeration
 * factors, default 4/4, control relief via shader uniforms).  Y=2 is a
 * presentation anchor, not a physical altitude.  A circular clip in
 * world XZ defines the visible boundary instead of per-latitude mesh
 * scaling.  Its radius is progressive: R(S) = FIXED_SUPPORT_RADIUS *
 * m(S), growing as geographic zoom increases so the terrain boundary
 * recedes (see the progressive-support block below).  This is a
 * horizontal presentation policy only — it never reintroduces the
 * removed zoom-linked vertical gain.
 *
 * Uses DemSync.syncStandaloneDEM() (DemSync.js) for zoom calculation,
 * center update, mesh displacement, and throttled tile renders.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { DEMTileRenderer } from '../../rendering/renderers/DEMTileRenderer.js';
import { WMSOverlayRenderer } from '../../rendering/renderers/WMSOverlayRenderer.js';
import { readTileGrid } from '../../rendering/renderers/tileGrid.js';
import { dataUrl } from '../../utils/appUrls.js';
import { demPyramid } from '../../utils/demPyramid.js';
import { DemSync } from './DemSync.js';

// ── Constants ────────────────────────────────────────────────────────

// Scene reference: how many scene units the viewable longitude range
// maps to.  Camera at Y=2, FOV 70°, ~15° downward pitch intersects Y=0
// at ~7.4 units forward.  16.0 gives ±12 units half-width at initial
// conditions (viewScale=30, demCoverage=45°), comfortably covering
// the oblique frustum including roll and yaw at any heading.
const SCENE_EXTENT = 16.0;

// Vertical: 1 mesh Y unit = 100 km
const METRES_PER_SCENE_UNIT = 100000;

// DEM configuration: the only tile size PRISM draws (demPyramid refuses others)
const TILE_SIZE     = 256;

// ── Mosaic resolution ────────────────────────────────────────────────
// Mosaic size in texels per side.  The flight displays far more geography
// per view than the main viewport — ~132° of longitude at the startup
// scale against ~22° there — so at the shared 2048 default it resolved
// ~11 px/° (≈9.8 km/texel) where the main app reaches ~186 px/° (≈0.6
// km/texel).  Raising it is the direct lever on that.
//
// Set once at construction and passed as BOTH planeSize and snapshotSize,
// so the renderer's auto sizing agrees with the constructed size and
// _updateSnapshotResolution() is never triggered — that path's fast
// branch skips _createPlaneGeometry(), which would leave _geoPhysSize
// stale against a mesh still built at the previous extent.
// Measured 2026-09-28 (Chrome, RTX 5080), panning with tiles settled:
//   2048 / 4096 / 8192  →  120 FPS, main thread 0% blocked, GPU atlas path
// 8192 previously collapsed to 5.8 FPS at 98% blocked because the atlas
// indirection map was a fixed uniform int[256]; any view needing more than
// 256 visible tiles fell back to CPU assembly.  That map is a lookup
// texture now (DEMTileRenderer._tileMapTex), so the remaining bound is
// atlas layers — 2048 on this GPU, i.e. up to 8192 mosaic (33×32 = 1056
// tiles).  16384 needs 65×65 = 4225 layers and still falls back to the
// CPU path, so it stays selectable but is not expected to perform.
// 32768 is listed so the HUD can show where the wall is, but it cannot
// work on WebGL2/ANGLE: the mosaic texture alone exceeds MAX_TEXTURE_SIZE
// (16384 at D3D11 feature level 11_0), its snapshot buffer would be a 4 GB
// TypedArray, and its 16,641 visible tiles need 4.06 GB of atlas against a
// ~1.1 GB single-resource ceiling.  The select disables it with the reason.
const MOSAIC_OPTIONS = [2048, 4096, 8192, 16384, 32768];
const DEFAULT_MOSAIC = 8192;
const INITIAL_ZOOM  = 6;   // within the pyramid's own zoom range
const DEFAULT_SEGMENTS = 1023;   // 1024x1024 vertices, single mesh
const RESOLUTION_OPTIONS = [256, 512, 1024, 1536, 2048, 4096]; // backing vertices per side

// Practical ceiling for the wireframe companion's edge cache.  Unlike the
// vertex and index buffers it is allocated upfront at the WORST case
// (segs² × 12 Uint32 entries, ~27% more than the disk actually needs), in
// one contiguous block before any GPU work:
//
//   N=1024 →  48 MB      N=2048 → 192 MB      N=4096 → 768 MB
//
// 256 MB admits every N through 2048 and refuses 4096 for Wireframe only —
// the solid mesh at 4096 is ~813 MB of GPU buffers, which is fine, but a
// 768 MB single CPU allocation on top of it is not worth risking.
const MAX_WIRE_CACHE_BYTES = 256 * 1024 * 1024;

// Firefox validates every drawElements call against
// webgl.max-vert-ids-per-draw (default 30,000,000) before it reaches the
// driver.  It is a browser robustness policy — one unbounded indexed draw
// can stall the GPU long enough to trip the OS watchdog — NOT a GPU or
// VRAM limit: the N=2048 wireframe index buffer is only ~151 MB.  The cap
// applies to any draw; it is simply that only the wireframe companion is
// large enough to reach it, because LineSegments emits 3 edges x 2
// endpoints per triangle — exactly twice the solid triangle index count.
// Chrome/ANGLE does not apply it, so every N stays available there.
const FIREFOX_MAX_DRAW_INDICES = 30_000_000;

// Memoized quad counts for the circular disk index.  Shared by
// _buildDiskIndexOn and the draw-size predicates so the predicted index
// count can never drift from the geometry actually built.
const _diskQuadCache = new Map();

/**
 * Number of quads inside the disk for a given segment count.
 * @param {number} segs - segment count (vertices - 1)
 * @param {number} cosLat - aspect factor (1.0 for the fixed circle)
 * @returns {number}
 */
function diskQuadCount(segs, cosLat) {
    const key = `${segs}:${cosLat}`;
    const hit = _diskQuadCache.get(key);
    if (hit !== undefined) return hit;

    const S = segs;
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
    _diskQuadCache.set(key, count);
    return count;
}

// Vertical
const DEFAULT_VERT_EXAG = 4;
const MAX_EXAG = 500;

/** An exaggeration factor as applied: clamped 0–MAX_EXAG, 0.1 precision. */
function exagFactor(v) {
    return Math.round(Math.max(0, Math.min(MAX_EXAG, v)) * 10) / 10;
}

// Conservative global elevation envelope used only for frustum fitting
// (metres).  Earth's real extremes are ~-10935 m and ~+8849 m; rounded
// outward so the derived bound can never under-estimate the displaced
// relief and slice terrain at the far plane.  Other DEMs' values (VGG,
// within ±1012 E) are drawn as metres and stay inside it.  Displacement is
// elevation_m * exaggeration / METRES_PER_SCENE_UNIT (baseRescaleY), and
// the mesh's vertical scale is exactly 1.0, so this converts directly to
// scene units.
const ELEV_ENVELOPE_M = 11000;

// ── Fixed viewport support ────────────────────────────────────────────
// Visible terrain is clipped to a fixed circle in scene space.
// The backing grid (mesh scale + position) preserves geographic mapping
// and lattice compensation; the clip determines the visible boundary.
// Policy: 48 * cos(42.9°), chosen once from the original startup latitude —
// a presentation constant, not the start pose of the page's manifest.
const FIXED_SUPPORT_RADIUS = 48 * Math.cos(42.9 * Math.PI / 180); // ≈ 35.162

// ── Progressive horizontal support ───────────────────────────────────
// The visible support radius grows as geographic zoom increases, so the
// terrain boundary recedes instead of holding a constant apparent size.
//
//   m(S) = clamp((S_ref / S)^SUPPORT_ALPHA, SUPPORT_M_MIN, SUPPORT_M_MAX)
//   R(S) = FIXED_SUPPORT_RADIUS * m(S)
//
// S is the current viewScale (degrees of longitude displayed, decreasing
// on zoom-in).  R(S) is an ABSOLUTE function of S — never accumulated on
// key events — so returning to a scale returns to the same radius with
// no drift, and re-entering Debug mode cannot reset or compound it.
//
// Strictly horizontal: the single multiplier feeds the world-space XZ
// circular clip radius and the backing-coverage demand, both derived from
// one R(S).  The mesh transform is NOT touched, so vertical relief stays
// owned by the independent surface/depth exaggeration uniforms and the
// geographic mapping stays viewScale/SCENE_EXTENT degrees per scene unit
// — growth reveals more ground, it does not rescale the picture.
//
// SUPPORT_M_MAX is the cost knob.  Because the backing demand grows with
// R, each doubling of the radius costs one DEM level against the fixed
// 2048 px mosaic: m_max 4 bounds that at 2 levels.  Clipping is not the
// limit here — R_max ≈ 140.6 su puts the worst-case rim (max depth at
// 500x exaggeration) at ~152 su against far = 200.
const SUPPORT_ALPHA = 0.5;   // provisional visual tuning, not an optimum
const SUPPORT_M_MIN = 1.0;   // never smaller than the established baseline
const SUPPORT_M_MAX = 4.0;   // R_max ≈ 140.6 scene units
const DEFAULT_SUPPORT_REF_VIEW_SCALE = 30;   // the flight's canonical startup scale

// Lattice coverage margin: at exact zoom thresholds the source circle needs
// room for snap residual + cell-boundary geometry.  Based on worst supported
// N=256 (255 segments): diagonal residual = sqrt(2) * (planeSize / 255) per
// side → demand factor = 255 / (255 - 2*sqrt(2)) ≈ 1.0112.
//
// The tessellation grid is UNIFORM.  A radially graded (centre-dense)
// variant was tried and reverted — see docs/bathymetric-flight.md.
const COVERAGE_MARGIN = 255 / (255 - 2 * Math.SQRT2); // ≈ 1.0112

// Surface modes: the DEM's own colour ramp, the imagery drape (only when
// the manifest names one), the debug wireframe.
const SURFACE_MODES = ['ramp', 'imagery', 'wireframe'];

// Debug wireframe ramp: N=7 equidistant stops at positions i/(N-1).
// Stored as a 7-texel DataTexture; fragment shader remaps UV to texel
// centers via debugRampStops uniform for exact stop/interpolation.
// Domain mapped by the DEM metadata's normMin/normMax (or mean ± k·stdDev).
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
     * @param {{name: string, metadataPath: string, tileFolder?: string|null}} [opts.dem] -
     *        the DEM flown (FlightManifest); required by init()
     * @param {{name: string, serverUrl: string, layerName: string, version: string,
     *        formats: string[]}|null} [opts.imagery] - the imagery drape, or none
     * @param {'ramp'|'imagery'|'wireframe'} [opts.surfaceMode='ramp'] - mode on boot
     *        ('imagery' only with a drape)
     * @param {number} [opts.verticalExaggeration] - both factors, default 4
     * @param {{surface: number, depth: number}} [opts.exaggeration] - default factors
     *        (instead of verticalExaggeration)
     * @param {number} [opts.startLat] - latitude of the start pose (degrees)
     * @param {THREE.PerspectiveCamera} [opts.camera] - camera for frustum footprint computation
     * @param {number} [opts.fixedSupportRadius] - clip radius (scene units) that
     *        replaces the progressive support law; used by the spy view
     * @param {number} [opts.verticalGain=1] - multiplies metres → scene Y on
     *        top of the exaggerations; see setVerticalGain()
     */
    constructor(scene, renderer, opts = {}) {
        this.scene    = scene;
        this.renderer = renderer;
        this.vertExag = opts.verticalExaggeration ?? DEFAULT_VERT_EXAG;
        this._surfExag  = exagFactor(opts.exaggeration?.surface ?? this.vertExag);
        this._depthExag = exagFactor(opts.exaggeration?.depth ?? this.vertExag);
        this._demSource = opts.dem ?? null;
        this._imagery   = opts.imagery ?? null;
        this.dem      = null;
        this.wms      = null;
        this._ready   = false;
        this._disposed = false;
        this._tilesRendered = false;

        // Camera reference for frustum footprint computation.  This is the
        // LOGICAL geographic reference and always stays the flight camera:
        // DEM level selection and streaming must never follow a Debug-mode
        // observer.
        this._camera = opts.camera ?? null;

        // Camera the scene is actually rendered with.  Null = flight camera.
        // Set by Debug mode so render-time matrices and camera-dependent
        // material state use the real viewing camera.
        this._viewCamera = null;

        // Mosaic resolution (texels per side).  Construction-time only.
        //
        // NOT clamped to MAX_TEXTURE_SIZE.  That limit bounds the CPU
        // assembly path, which materialises the mosaic as a real texture;
        // this spin-off runs atlas-first (releaseSnapshotOnAtlas), where
        // planeSize is a virtual extent used only to derive tile
        // coordinates.  The HUD disables sizes the atlas cannot hold.
        const ms = opts.mosaicSize;
        this._planeSize = MOSAIC_OPTIONS.includes(ms) ? ms : DEFAULT_MOSAIC;

        // Fixed reference scale for the progressive support law.  Taken
        // from the canonical startup configuration, never from whatever
        // zoom happens to be active when a mode is entered.
        const refScale = opts.supportRefViewScale;
        this.supportRefViewScale =
            Number.isFinite(refScale) && refScale > 0
                ? refScale
                : DEFAULT_SUPPORT_REF_VIEW_SCALE;

        // Live horizontal support radius (scene units).  Recomputed from
        // viewScale every update(); starts at the baseline (m = 1).
        // A fixed radius (spy view) bypasses the progressive law.
        const fixedR = opts.fixedSupportRadius;
        this._fixedSupportRadius = Number.isFinite(fixedR) && fixedR > 0 ? fixedR : null;
        this._supportRadius = this._fixedSupportRadius ?? FIXED_SUPPORT_RADIUS;

        // Extra vertical scale for views far from the flight's scale.
        const gain = opts.verticalGain;
        this._verticalGain = Number.isFinite(gain) && gain > 0 ? gain : 1;


        // Last known latitude for footprint and geographic state
        this._lastLat = opts.startLat ?? 0;

        // DEM streaming from the flight's own geographic state
        this._demSync = new DemSync();

        // Surface mode: 'ramp' | 'imagery' | 'wireframe'
        this._surfaceMode = TerrainScene._modeAvailable(opts.surfaceMode, this._imagery)
            ? opts.surfaceMode
            : 'ramp';

        // The DEM's tile pyramid as its metadata describes it (set by init)
        this.pyramid = null;

        // Ramp texture references (set after DEM init)
        this._ownRamp = null;     // DEM's own gradientTexture (from its metadata)
        this._debugRamp = null;   // lazy-created 7-texel debug ramp

        // Callback for programmatic mode changes (HUD sync)
        this.onSurfaceModeChange = null;

        // Fired after each DEM commit (tiles on screen); see _demCommittedBounds.
        this.onTilesRendered = null;

        // Last known state for WMS refresh
        this._lastGeoBounds = null;

        // Yaw pivot: terrain-only parent at world origin, rotating +heading
        this._yawPivot = new THREE.Group();
        scene.add(this._yawPivot);

        // Mesh resolution (segments = vertices − 1)
        this._segments = DEFAULT_SEGMENTS;

        // Disk index state — fixed circle (cosLat=1), rebuilt only on N change
        this._diskCosLat = 1.0;
        this._diskTriCount = 0;
        this._wireEdgeArray = null;  // lazy Uint32Array for precomputed wireframe edges
        this._wireEdgeAttr = null;   // lazy BufferAttribute wrapping edge array
        this._wireCompanion = null;  // lazy LineSegments companion for wireframe mode

        // Resolution-change callbacks
        this.onResolutionChange = null;
        this.onSamplingInvalidate = null;
        this.onExaggerationChange = null;
        this._exagSamplingDirty = false;
    }

    // ── Initialisation ───────────────────────────────────────────────

    async init() {
        const source = this._demSource;
        if (!source?.metadataPath) throw new Error('No DEM to fly');
        const dem = new DEMTileRenderer(this.scene, {
            planeSize: this._planeSize,
            // Pin the renderer's auto sizing to the same value, so
            // _computeOptimalSnapshotSize() agrees with planeSize and
            // _updateSnapshotResolution() is never triggered (which would
            // rescale or rebuild the mesh this spin-off owns).
            snapshotSize: this._planeSize,
            // The flight renders from the atlas whenever it fits, and the
            // CPU snapshot buffer is planeSize² Float32 — 1 GB at a 16384
            // mosaic, held and never read.  Let the renderer drop it while
            // the atlas path is active; it is rebuilt on CPU fallback.
            releaseSnapshotOnAtlas: true,
            tileSize: TILE_SIZE,
            initialZoom: INITIAL_ZOOM,
            // Older entries name their tile folder; the pyramid block wins (below)
            folder: source.tileFolder ? dataUrl(source.tileFolder) : '',
            coordinateScale: 1.0,
            planarSegments: DEFAULT_SEGMENTS,
        });
        this.dem = dem;
        dem.init();

        // Snap atlas commits to the vertex sampling stride so the
        // sampling grid stays phase-locked across origin changes.
        dem._latticeAlignedPan = true;

        // Continuous Y scrolling: repeat data from opposite edge.
        dem._wrapLatitude = true;

        const gl = this.renderer.getContext();
        dem.setGLContext(gl, this.renderer);

        await dem.loadMetadata(dataUrl(source.metadataPath));

        if (this._disposed) {
            dem.setVisible(false);
            dem.dispose();
            this.dem = null;
            return;
        }

        // What the pyramid says of itself (its metadata's `pyramid` block),
        // read as the app's DEM layer reads it (DemLayer._load): its tile
        // folder a path beside the metadata's, fetched through dataUrl.
        const p = demPyramid(dem.metadata, source.metadataPath);
        const refused = p.unsupported.length ? p.unsupported.join('; ')
            : (!p.tileFolder && !dem.options.folder ? 'no tile folder' : null);
        if (refused) {
            dem.setVisible(false);
            dem.dispose();
            this.dem = null;
            throw new Error(`${source.name || source.metadataPath} cannot be flown: ${refused}`);
        }
        this.pyramid = p;
        if (p.tileFolder) dem.options.folder = dataUrl(p.tileFolder);
        dem.formats = p.formats;
        dem.minZoom = p.zoom.min;
        dem.maxZoom = p.zoom.max;
        dem.zoom = Math.max(p.zoom.min, Math.min(p.zoom.max, INITIAL_ZOOM));
        // Source pixels the tiles are shifted by (pixel-area registration)
        dem.alignmentOffset = { x: p.alignment?.x ?? 0, y: p.alignment?.y ?? 0 };

        // Vertical scale: 1 scene Y unit = 100 km
        const baseRescaleY = this._verticalGain / METRES_PER_SCENE_UNIT;
        dem.setBaseRescales(baseRescaleY, baseRescaleY);
        dem.setElevationExaggeration(this._surfExag, this._depthExag);

        // Shading
        dem.setShadingModel('blinn-phong');
        dem.setDiffuseIntensity(1.0);
        dem.setAmbient(0.05);
        dem.setSpecularIntensity(0.5);
        dem.setGlossiness(0.2);

        // Per-fragment DEM sampling (default is 0 = per-vertex).
        //
        // With per-vertex sampling the elevation is read once per vertex and
        // interpolated across the triangle, so the visible colour resolution
        // is capped by the MESH, not by the data: at N=1024 across a 2048 px
        // mosaic only every 2nd texel is ever read.  Per-fragment makes the
        // shader read displacementMap per pixel, so the full mosaic
        // resolution already in memory is used — no extra tiles streamed.
        //
        // Improves the elevation colour ramp and the gradient term.  It does
        // NOT sharpen the Blinn-Phong hillshade: lighting uses vNormal, which
        // remains a per-vertex varying.  Displacement is likewise unchanged —
        // that happens in the vertex shader and stays mesh-limited.
        dem.setSamplingMode(1);

        // Ready callback — fires after DEM commits mosaicOrigin and
        // _renderedZoom, so _demCommittedBounds() returns coherent
        // geography for the just-committed atlas.
        dem.onTilesRendered = () => {
            this._tilesRendered = true;
            this._ready = !this._disposed;
            this.onTilesRendered?.();
            // Refresh WMS overlay with bounds derived from the committed DEM
            // state (not the cached _lastGeoBounds which may be one frame stale).
            if (this.wms && this._surfaceMode === 'imagery') {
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

        // Reparent mesh into yaw pivot and rebuild disk (cosLat=1 fixed circle)
        this._yawPivot.add(dem.planeMesh);
        this._buildDiskIndex(1.0);

        // Circular clip — fragments outside R are discarded.  Seeded at the
        // baseline radius; update() drives the progressive value from the
        // live viewScale before the first frame is rendered.
        dem.setCircularClipping(true, 0, 0, this._supportRadius);

        // Save the DEM's own colour ramp (from its metadata) from the DEM's
        // owned property (not from a material uniform, which may be
        // overridden by mode changes).
        this._ownRamp = dem.gradientTexture ?? null;

        // Apply the surface mode that was stored before DEM existed.
        // Default is the ramp — DEM init already leaves it in that state.
        if (this._surfaceMode !== 'ramp') {
            this._applySurfaceMode();
        }
    }

    _initWMS(dem) {
        const im = this._imagery;
        const wms = new WMSOverlayRenderer(this.scene, {
            serverUrl: im.serverUrl,
            layerName: im.layerName,
            version: im.version,
            bbox: { west: -180, east: 180, south: -90, north: 90 },
            formats: im.formats,
            tileMode: true,
            yPosition: 0,
            ...(Number.isFinite(im.maxZoom) ? { maxZoom: im.maxZoom } : {}),
        });
        // A tile set kept on another grid (NASA's Blue Marble, PRISM's own copy, Kaveh 2026-11-12 "Our own
        // copy"): no tile asked for before its description is read, then the view's tiles at once
        if (im.tileGrid) {
            wms.tileExists = () => false;
            readTileGrid(im.tileGrid).then(
                (grid) => {
                    if (this.wms !== wms || this._disposed) return;
                    wms.tileGrid = grid;
                    wms.tileExists = null;
                    if (this._tilesRendered && wms._datasetVisible) wms.tilesKnown();
                },
                (err) => console.warn(`Flight imagery: ${im.tileGrid} not read (${err.message})`)
            );
        }
        // Drape mode: no separate mesh — texture composited onto DEM
        wms.planarMesh.visible = false;
        wms.sphereMesh.visible = false;
        this.scene.remove(wms.planarMesh);
        this.scene.remove(wms.sphereMesh);
        wms.isDrapeMode = true;

        // Flight opt-in: schedule visible-tile fetches during continuous
        // movement instead of deferring all work to the settle timer.
        wms.continuousTravel = true;
        wms.wrapLatitude = true;

        wms.onTileComposite = (canvasTex, compositeBounds) => {
            if (!this.dem || this._surfaceMode !== 'imagery') return;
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
                    while (dLon > 180) dLon -= 360;
                    while (dLon < -180) dLon += 360;
                    let dLat = demCLat - olCLat;
                    if (this.dem._wrapLatitude) {
                        while (dLat > 90) dLat -= 180;
                        while (dLat < -90) dLat += 180;
                    }
                    const mats = [this.dem.planeMaterial,
                                  this.dem._cpuMaterial,
                                  this.dem._atlasMaterial];
                    for (const mat of mats) {
                        if (mat?.uniforms?.overlayPanOffset) {
                            mat.uniforms.overlayPanOffset.value.set(
                                dLon / olW,
                                dLat / olH);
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
     * Derive geographic bounds from the DEM's committed rendering state
     * — read-only, no DEM mutation.  For atlas material, reads
     * mosaicOrigin.  For CPU material, derives the equivalent origin
     * from _renderedOffset (mo = alignmentPixels - renderedOffset).
     * Falls back to cached _lastGeoBounds only when no committed state.
     * @private
     */
    _demCommittedBounds() {
        const dem = this.dem;
        if (!dem?.metadata || dem._renderedZoom == null) {
            return this._lastGeoBounds;
        }
        const z = dem._renderedZoom;
        const ts = dem.tileSize;
        const ps = dem.planeSize;
        const md = dem.metadata;
        const ms = (ts * (1 << z)) / md.width;
        const ax = Math.round((dem.alignmentOffset?.x || 0) * ms);
        const ay = Math.round((dem.alignmentOffset?.y || 0) * ms);

        // Committed mosaic origin: atlas reads the uniform directly;
        // CPU derives the equivalent from _renderedOffset.
        let moX, moY;
        const moUniform = dem.planeMaterial?.uniforms?.mosaicOrigin?.value;
        if (dem.useAtlas && moUniform) {
            moX = moUniform.x;
            moY = moUniform.y;
        } else if (dem._renderedOffset) {
            moX = ax - dem._renderedOffset.x;
            moY = ay - dem._renderedOffset.y;
        } else {
            return this._lastGeoBounds;
        }

        const mosaicSize = ts * (1 << z);
        const oYPad = (mosaicSize - md.height * ms) / 2;
        const cpx = (moX - ax) + ps / 2;
        const cpy = (moY - ay) + ps / 2;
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
        if (!this.dem || this._disposed) { this._syncWireCompanion(); return null; }
        if (!this.dem.metadata) { this._syncWireCompanion(); return null; }

        this._lastLat = lat;

        // Rotate terrain pivot to geographic heading
        this._yawPivot.rotation.y = heading;

        // Disk index is a static circle (cosLat=1) — no per-frame rebuild.
        // The index clips at the mesh's own inscribed circle; the visible
        // boundary is the world-space clip radius below, which stays
        // inside it by COVERAGE_MARGIN at every multiplier (both sides
        // derive from the same R, so the invariant cannot drift).

        // Progressive horizontal support: one absolute value per frame,
        // driven by the continuous geographic scale — not by integer level
        // changes or tile arrivals.  Applied once here, to the world-space
        // XZ clip and to the backing demand; the mesh transform, vertical
        // scale and exaggeration uniforms are untouched.
        const supportRadius = this._fixedSupportRadius ?? this.supportRadiusFor(viewScale);
        this._supportRadius = supportRadius;
        // Re-asserted every frame rather than on change: setCircularClipping
        // writes the atlas/CPU/plane materials, and a surface-mode swap can
        // change which of those is live.  Nine uniform writes, no buffers.
        this.dem.setCircularClipping(true, 0, 0, supportRadius);

        // Represented geographic diameter: the clip circle covers this many
        // degrees in both axes, independent of latitude.  Same multiplier as
        // the radius — the diameter is 2R, never scaled a second time.
        const reprDiameter = 2 * supportRadius * viewScale / SCENE_EXTENT;

        // Backing demand: circle diameter + lattice margin for snap
        // residual and cell-boundary geometry at any supported N.
        const backingDemand = reprDiameter * COVERAGE_MARGIN;

        // Heading-independent frustum footprint for LOD selection.
        // Camera has pitch/roll only; terrain pivot applies heading.
        const footprint = this._computeFootprint(viewScale, lat);
        const lodRange = Math.max(footprint.lonRange, footprint.latRange, backingDemand);

        const info = this._demSync.syncStandaloneDEM(
            this.dem, lat, lon, lodRange, lodRange, viewScale);
        if (!info) { this._syncWireCompanion(); return null; }

        // Viewport-relative scale: DEM coverage / view range, scaled to
        // SCENE_EXTENT scene units.  As viewScale decreases (zoom in),
        // the mesh grows — continuous descent/ascent effect.
        const geoSize = this.dem._geoPhysSize ?? this.mosaicSize;
        const scalePerPixel = SCENE_EXTENT * (info.demLonCoverage / viewScale) / geoSize;

        // Vertical scale fixed at 1.0 — geographic zoom (F/R keys) changes
        // only horizontal extent; relief controlled independently by the
        // surface/depth exaggeration shader uniforms (rescaleYSurface/Depth).
        this.dem.planeMesh.scale.set(
            scalePerPixel,           // X → E-W (no cosLat — clip defines boundary)
            scalePerPixel,           // Z → N-S (after -PI/2 rotation)
            1.0                      // Y → vertical (exag via shader uniforms)
        );

        // Sub-tile position offset in pivot's local frame (mesh displacement)
        const d = info.offsetDelta;
        this.dem.planeMesh.position.set(
            d.dx * scalePerPixel, 0, d.dy * scalePerPixel);

        // Cache geo bounds for WMS — use atlas-aligned center (accounts
        // for integer mosaicOrigin rounding) so the imagery composition
        // aligns with the DEM texture on the same mesh.
        const dpx = info.degPerPix || 0;
        let aLon = lon + info.offsetDelta.dx * dpx;
        let aLat = lat - info.offsetDelta.dy * dpx;
        // Continuous presentation bounds — WMS renderer canonicalizes
        // internally for service requests (flight-opt-in Y split).
        this._lastGeoBounds = {
            west:  aLon - info.demLonCoverage / 2,
            east:  aLon + info.demLonCoverage / 2,
            south: aLat - info.demLatCoverage / 2,
            north: aLat + info.demLatCoverage / 2,
        };

        this._syncWireCompanion();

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
     * Scene-to-geographic conversion (uniform mesh scale):
     *   degrees = sceneXZ * viewScale / SCENE_EXTENT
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
        // No cosLat — mesh scale is uniform (clip boundary is the circle).
        const lonRange = 2 * maxDist * viewScale / SCENE_EXTENT;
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

    /**
     * Fill edge-index array from triangle indices.
     * Keeps BufferAttribute.count at full array capacity; callers set
     * drawRange on the companion geometry.
     * @returns {number} activeEdgeCount — entries written
     */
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
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, w);
        attr.needsUpdate = true;
        return w;
    }

    /**
     * Create a LineSegments companion that renders wireframe edges using
     * the DEM material's vertex-displacement shader.  Borrows vertex
     * attributes from the DEM geometry; owns only the edge index.
     * @param {number} activeEdges - drawRange count from _computeWireEdges
     * @private
     */
    _createWireCompanion(activeEdges) {
        const demGeom = this.dem.planeMesh.geometry;
        const cg = new THREE.BufferGeometry();
        cg.setAttribute('position', demGeom.getAttribute('position'));
        cg.setAttribute('normal', demGeom.getAttribute('normal'));
        cg.setAttribute('uv', demGeom.getAttribute('uv'));
        cg.setIndex(this._wireEdgeAttr);
        cg.setDrawRange(0, activeEdges);
        const c = new THREE.LineSegments(cg, this.dem.planeMaterial);
        c.visible = false;
        this._yawPivot.add(c);
        this._wireCompanion = c;
        this._syncWireCompanion();
    }

    /**
     * Dispose the wire companion geometry (cleans edge-index GPU buffer).
     * @param {boolean} detachBorrowed - true to detach shared vertex
     *   attributes before disposal (companion-only retirement); false
     *   when both companion and DEM owner are retiring together —
     *   the registered companion releases shared GPU buffers first,
     *   then the owner disposes and finds them absent.
     * @private
     */
    _disposeWireCompanion(detachBorrowed) {
        const c = this._wireCompanion;
        if (!c) return;
        if (detachBorrowed) {
            c.geometry.deleteAttribute('position');
            c.geometry.deleteAttribute('normal');
            c.geometry.deleteAttribute('uv');
        }
        c.geometry.dispose();
        this._yawPivot?.remove(c);
        this._wireCompanion = null;
    }

    /**
     * Centralized full-pose, material and render-policy sync from the
     * DEM planeMesh to the wire companion.  Called on creation, mode
     * switch, every update() exit (including early returns), and before
     * resolution probe renders.
     * @private
     */
    _syncWireCompanion() {
        const c = this._wireCompanion;
        if (!c || !this.dem?.planeMesh) return;
        const m = this.dem.planeMesh;
        c.position.copy(m.position);
        c.scale.copy(m.scale);
        c.quaternion.copy(m.quaternion);
        c.renderOrder = m.renderOrder;
        c.layers.mask = m.layers.mask;
        c.frustumCulled = m.frustumCulled;
        if (c.material !== this.dem.planeMaterial) {
            c.material = this.dem.planeMaterial;
        }
    }

    // ── Disk index ───────────────────────────────────────────────────

    /**
     * Arithmetic disk-index builder.  Derives vertex indices from the
     * PlaneGeometry winding formula (a,b,d / b,c,d) — no stored original
     * index copy needed.  Sets the index on the supplied geometry.
     *
     * @param {THREE.BufferGeometry} geom
     * @param {number} segs  - segment count (vertices − 1)
     * @param {number} cosLat - aspect ratio factor (1.0 for fixed circle)
     * @returns {{ triCount:number, indexArray:Uint32Array, indexCount:number }}
     * @private
     */
    _buildDiskIndexOn(geom, segs, cosLat) {
        const S = segs;
        const S1 = S + 1;
        const R2 = 0.25;
        const invCL2 = 1 / (cosLat * cosLat);

        // Same predicate the fill loop below uses — shared and memoized so
        // the draw-size guards cannot disagree with the built geometry.
        const count = diskQuadCount(S, cosLat);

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
     * instance state.  Called on init and resolution change (cosLat=1 fixed).
     * @param {number} cosLat - aspect ratio factor (1.0 for fixed circle)
     * @private
     */
    _buildDiskIndex(cosLat) {
        const geom = this.dem.planeMesh.geometry;
        const result = this._buildDiskIndexOn(geom, this._segments, cosLat);
        this._diskCosLat = cosLat;
        this._diskTriCount = result.triCount;

        if (this._wireCompanion?.visible) {
            this._ensureWireEdgeCache();
            const w = this._computeWireEdges(result.indexArray, result.indexCount);
            this._wireCompanion.geometry.setDrawRange(0, w);
        }
    }

    // ── Resolution change ─────────────────────────────────────────────

    /** Current mesh resolution (vertices per side). */
    get resolution() { return this._segments + 1; }

    /** Available resolution options (vertices per side). */
    static get resolutionOptions() { return RESOLUTION_OPTIONS; }

    /** Available mosaic sizes (texels per side). */
    static get mosaicOptions() { return MOSAIC_OPTIONS; }

    /** Default mosaic size (texels per side). */
    static get defaultMosaicSize() { return DEFAULT_MOSAIC; }

    /**
     * Live mosaic size in texels per side.
     *
     * Reads the DEM's actual planeSize once it exists, not the requested
     * one: DEMTileRenderer clamps to MAX_TEXTURE_SIZE and its OOM guard
     * halves on allocation failure, so the two can diverge. Everything
     * that must agree with the mosaic — mesh extent, geographic scale,
     * the resolution-change guard — reads this, so a driver-imposed
     * downgrade stays self-consistent instead of rendering at the wrong
     * scale.
     */
    get mosaicSize() { return this.dem?.planeSize ?? this._planeSize; }

    /**
     * Cost of a mosaic size, for UI labelling.
     * @param {number} n - texels per side
     * @returns {{tiles:number, snapshotMB:number}}
     */
    static mosaicCost(n) {
        // Visible range spans a partial row and column, so it is one tile
        // wider than the mosaic divides into — this is the count that must
        // fit in the atlas (one layer per visible tile).
        const perSide = Math.floor(n / TILE_SIZE) + 1;
        return {
            tiles: (n / TILE_SIZE) ** 2,
            visibleTiles: perSide * perSide,
            snapshotMB: (n * n * 4) / (1024 * 1024),   // Float32 snapshot buffer
        };
    }

    /**
     * BASELINE circular support radius in scene units — the value at the
     * reference scale (m = 1).  Deliberately static and constant: Debug
     * mode's orbit-target clamp and the flight-camera gizmo range are
     * fixed references and must not scale with the terrain.  For the live
     * radius use the `supportRadius` instance getter.
     */
    static get baseSupportRadius() { return FIXED_SUPPORT_RADIUS; }

    /** Live horizontal support radius in scene units. */
    get supportRadius() { return this._supportRadius; }

    /**
     * Geographic → pivot-local mapping for overlays (feature labels):
     *   x = Δlon · sceneExtent / viewScale   (+X east)
     *   z = −Δlat · sceneExtent / viewScale  (−Z north)
     *   y = elevation_m · exaggeration / metresPerSceneUnit
     */
    static get sceneExtent() { return SCENE_EXTENT; }
    static get metresPerSceneUnit() { return METRES_PER_SCENE_UNIT; }

    /** Heading pivot the terrain hangs from; overlays parent to its frame. */
    get yawPivot() { return this._yawPivot; }

    /** Live horizontal support multiplier m(S) relative to the baseline. */
    get supportMultiplier() { return this._supportRadius / FIXED_SUPPORT_RADIUS; }

    /**
     * Scene-space bounds of the displaced support: the live horizontal
     * clip radius, and the vertical envelope the relief can reach at the
     * current independent exaggerations.  The vertical figures are an
     * upper bound from ELEV_ENVELOPE_M, not a measurement of the loaded
     * tile — displacement happens on the GPU, and over-estimating here is
     * harmless while under-estimating would clip terrain.
     *
     * @returns {{radius:number, yMin:number, yMax:number}} scene units
     */
    getSupportBounds() {
        const k = ELEV_ENVELOPE_M * this._verticalGain / METRES_PER_SCENE_UNIT;
        return {
            radius: this._supportRadius,
            yMin: -k * this._depthExag,
            yMax:  k * this._surfExag,
        };
    }

    /**
     * Far distance a camera at `pos` needs for the whole displaced support
     * to stay inside its frustum.
     *
     * The flight camera sits at the sheet centre, so its fixed far only
     * ever had to cover the radius.  The Debug observer can orbit well
     * outside the sheet, where the far corner is |P_xz| + radius away —
     * that is what slices the terrain on a fixed far.
     *
     * @param {THREE.Vector3} pos - camera world position
     * @returns {number} distance in scene units
     */
    requiredFarFor(pos) {
        const b = this.getSupportBounds();
        if (!pos) return b.radius;
        const horiz = Math.hypot(pos.x, pos.z) + b.radius;
        const vert  = Math.max(Math.abs(pos.y - b.yMin), Math.abs(pos.y - b.yMax));
        const d = Math.hypot(horiz, vert);
        return Number.isFinite(d) && d > 0 ? d : b.radius;
    }

    /**
     * Horizontal support radius for a geographic scale, in scene units.
     *
     * Absolute and stateless: R depends only on S and the fixed reference,
     * so it is monotonically non-increasing in S, exactly reversible, and
     * free of accumulation. An invalid or non-positive S falls back to the
     * reference multiplier rather than producing NaN or collapsing the
     * support to zero.
     *
     * @param {number} viewScale - degrees of longitude displayed (S)
     * @returns {number} radius in scene units
     */
    supportRadiusFor(viewScale) {
        let m = 1;
        if (Number.isFinite(viewScale) && viewScale > 0) {
            m = Math.pow(this.supportRefViewScale / viewScale, SUPPORT_ALPHA);
            if (!Number.isFinite(m) || m <= 0) m = 1;
        }
        m = Math.min(SUPPORT_M_MAX, Math.max(SUPPORT_M_MIN, m));
        return FIXED_SUPPORT_RADIUS * m;
    }

    /**
     * Set the camera the scene is actually rendered with (Debug mode's
     * observer), or null to fall back to the flight camera.  Does NOT
     * change the frustum-footprint reference used for DEM level
     * selection — that stays the flight camera by design.
     * @param {THREE.Camera|null} cam
     */
    setViewCamera(cam) { this._viewCamera = cam ?? null; }

    /**
     * Camera the scene is currently rendered with.
     * @returns {THREE.Camera|null}
     */
    get viewCamera() { return this._viewCamera ?? this._camera; }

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
        const ps = this.mosaicSize;
        const half = ps / 2;
        const step = ps / S;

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
            width: ps, height: ps,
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
     * N=2048 wire draw: ~39.5M indices, over Firefox's 30M per-draw
     * cap (bug 2024851).  The same N as a filled mesh is ~19.7M and
     * fits, so on Firefox 2048 is refused only for Wireframe — see
     * resolutionUnsupportedReason / surfaceModeUnsupportedReason.
     * All five N verified on Chrome 153.
     *
     * Transition-peak memory at 42.9°N (CPU typed arrays).
     * GPU buffers: shared vertex 32*N*N + edge 48*(N-1)^2 bytes
     * per side; triangle index only if filled mesh rendered.
     * Excludes atlas textures, driver overhead, GC temporaries:
     *
     *   N      no-wire CPU    with-wire CPU
     *   512     11.994 MB        —
     *   1024    48.005 MB        —
     *   1536       —          221.132 MB
     *   2048       —          393.207 MB
     *
     * Neighbor 1536→2048 with wire: ~614 MB total CPU (old +
     * new alive during GPU probe); GPU = shared vertex 32*N*N +
     * edge 48*(N-1)^2 per grid, summed old+new during probe,
     * plus uploaded triangle indices. Not a device VRAM measurement.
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
        // Mode-aware: the draw cap is only reachable by the wireframe
        // companion, so 2048 is refused for Wireframe but allowed for
        // the ramp and the imagery drape.
        if (TerrainScene.resolutionUnsupportedReason(n, this._surfaceMode)) return false;

        const dem  = this.dem;
        const mesh = dem.planeMesh;
        const oldGeom = mesh.geometry;
        const gl = this.renderer.getContext();
        if (!gl || gl.isContextLost()) return false;
        const cosLat = 1.0; // fixed circle — no latitude compression
        const wireActive = this._surfaceMode === 'wireframe';

        // Physical dimensions must match the DEM's planeSize (both
        // derived from the mosaic size).  Guard against drift.
        if (dem.planeSize !== this.mosaicSize) return false;

        // Invalidate performance sampling before any allocation or
        // GPU probe so no prior-resolution Potential FPS persists,
        // even on a failed CPU or GPU transition.
        this.onSamplingInvalidate?.();

        // ── Build complete candidate pair (all CPU allocations guarded) ──
        let candidate, diskResult, wireCache, candidateCompanion;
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
                wAt.clearUpdateRanges();
                wAt.addUpdateRange(0, w);
                wAt.needsUpdate = true;
                wireCache = { array: wa, attr: wAt, activeEdges: w };
                // Build candidate LineSegments for the GPU probe
                const ccg = new THREE.BufferGeometry();
                ccg.setAttribute('position', candidate.getAttribute('position'));
                ccg.setAttribute('normal', candidate.getAttribute('normal'));
                ccg.setAttribute('uv', candidate.getAttribute('uv'));
                ccg.setIndex(wAt);
                ccg.setDrawRange(0, w);
                candidateCompanion = new THREE.LineSegments(ccg, dem.planeMaterial);
                candidateCompanion.visible = true;
            }
        } catch (e) {
            console.warn('Resolution change failed (CPU allocation):', e);
            if (candidateCompanion) {
                candidateCompanion.geometry.deleteAttribute('position');
                candidateCompanion.geometry.deleteAttribute('normal');
                candidateCompanion.geometry.deleteAttribute('uv');
                candidateCompanion.geometry.dispose();
            }
            if (candidate) candidate.dispose();
            return false;
        }

        // ── GPU upload test render ──────────────────────────────────
        // Wireframe probes render the candidate LineSegments companion
        // (filled mesh stays hidden); filled probes swap candidate
        // geometry onto the mesh normally.  Old state stays alive for
        // rollback in both paths.
        const oldCompanion = this._wireCompanion;
        if (wireActive && candidateCompanion) {
            // Owner mesh is the authoritative pose source
            candidateCompanion.position.copy(mesh.position);
            candidateCompanion.scale.copy(mesh.scale);
            candidateCompanion.quaternion.copy(mesh.quaternion);
            candidateCompanion.renderOrder = mesh.renderOrder;
            candidateCompanion.layers.mask = mesh.layers.mask;
            candidateCompanion.frustumCulled = mesh.frustumCulled;
            // Swap: hide old companion, add candidate companion
            if (oldCompanion) oldCompanion.visible = false;
            this._yawPivot.add(candidateCompanion);
        } else {
            // Filled probe: swap geometry on mesh
            mesh.geometry    = candidate;
            dem.planeGeometry = candidate;
        }

        // Bounded stale-error drain (max 8)
        for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) {}

        let glErr = gl.NO_ERROR;
        try {
            this.renderer.render(this.scene, this.viewCamera);
            glErr = gl.isContextLost()
                ? gl.CONTEXT_LOST_WEBGL
                : gl.getError();
        } catch (renderEx) {
            console.warn('Resolution probe render threw:', renderEx);
            glErr = gl.isContextLost()
                ? gl.CONTEXT_LOST_WEBGL
                : (gl.getError() || 0xFFFF);
        }

        if (glErr !== gl.NO_ERROR) {
            // ── Rollback — retire candidate pair, restore old ───────
            if (wireActive && candidateCompanion) {
                this._yawPivot.remove(candidateCompanion);
                // Dispose with borrowed attrs so registered listener
                // cleans GPU buffers for candidate vertex + edge data
                candidateCompanion.geometry.dispose();
                if (oldCompanion) oldCompanion.visible = true;
            } else {
                mesh.geometry    = oldGeom;
                dem.planeGeometry = oldGeom;
            }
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
        // Retire old companion pair: companion disposes with borrowed
        // attrs still attached so its registered listener releases
        // shared GPU buffers; then owner disposes and finds them absent.
        if (oldCompanion) {
            oldCompanion.geometry.dispose();
            this._yawPivot.remove(oldCompanion);
            this._wireCompanion = null;
        }

        // For filled probes mesh.geometry is already candidate;
        // for wire probes swap it now.
        if (wireActive) {
            mesh.geometry    = candidate;
            dem.planeGeometry = candidate;
        }

        const dIdx = dem._disposables.indexOf(oldGeom);
        if (dIdx !== -1) dem._disposables.splice(dIdx, 1);
        oldGeom.dispose();
        dem.trackDisposable(candidate);

        this._segments        = segs;
        dem._planarSegments   = segs;
        this._diskCosLat      = cosLat;
        this._diskTriCount    = diskResult.triCount;

        if (wireCache) {
            this._wireEdgeArray = wireCache.array;
            this._wireEdgeAttr  = wireCache.attr;
            // Adopt candidate companion as the live companion
            this._wireCompanion = candidateCompanion;
            this._syncWireCompanion();
            mesh.visible = false;
        } else {
            this._wireEdgeArray = null;
            this._wireEdgeAttr  = null;
            this._wireCompanion = null;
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

    // ── Draw-size limits ─────────────────────────────────────────────

    /**
     * Index count a single drawElements call issues at resolution N.
     * The wireframe companion is LineSegments — 3 edges x 2 endpoints per
     * triangle, undeduplicated — so it is exactly twice the solid count.
     * @param {number} n - vertices per side
     * @param {string} [surfaceMode] - 'ramp' | 'imagery' | 'wireframe'
     * @returns {number}
     */
    static drawIndexCount(n, surfaceMode) {
        const tris = diskQuadCount(n - 1, 1.0) * 2;
        return surfaceMode === 'wireframe' ? tris * 6 : tris * 3;
    }

    /**
     * Per-draw index cap this browser enforces, or Infinity when none.
     * UA-based: the actual pref value is not readable from script, so a
     * user who raised webgl.max-vert-ids-per-draw is still treated as
     * capped.  Deliberately conservative.
     * @returns {number}
     */
    static get drawIndexCap() {
        const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '';
        return /Firefox\//i.test(ua) ? FIREFOX_MAX_DRAW_INDICES : Infinity;
    }

    /** Largest RESOLUTION_OPTIONS entry whose draw fits the cap, or null. */
    /**
     * Upfront worst-case byte size of the wireframe companion's edge cache
     * at resolution N.  Zero for non-wireframe modes, which build no cache.
     * @param {number} n - vertices per side
     * @returns {number} bytes
     */
    static wireCacheBytes(n) {
        const segs = n - 1;
        return segs * segs * 12 * 4;   // Uint32 entries
    }

    /**
     * Single predicate behind both public guards: is (N, surfaceMode)
     * supported here?  Two independent ceilings —
     *   1. the browser's per-draw index cap (Firefox only), and
     *   2. the wireframe edge cache's upfront allocation.
     * @returns {'draw'|'wire'|null} which ceiling is exceeded, or null
     * @private
     */
    static _exceededCeiling(n, surfaceMode) {
        const cap = TerrainScene.drawIndexCap;
        if (Number.isFinite(cap) && TerrainScene.drawIndexCount(n, surfaceMode) > cap) {
            return 'draw';
        }
        if (surfaceMode === 'wireframe' &&
            TerrainScene.wireCacheBytes(n) > MAX_WIRE_CACHE_BYTES) {
            return 'wire';
        }
        return null;
    }

    /** Largest RESOLUTION_OPTIONS entry supported for a mode, or null. */
    static maxResolutionFor(surfaceMode) {
        let best = null;
        for (const n of RESOLUTION_OPTIONS) {
            if (!TerrainScene._exceededCeiling(n, surfaceMode)) best = n;
        }
        return best;
    }

    /**
     * Short reason string if resolution N is unsupported for the given
     * surface mode on this browser, or null if supported.
     *
     * Both ceilings are reached only by the wireframe companion, because
     * it emits twice the solid index count and additionally allocates an
     * edge cache: N=2048 wireframe is ≈39.5M indices (over Firefox's cap)
     * and N=4096 wireframe needs a 768 MB cache.  Solid draws stay
     * available at every N.
     *
     * @param {number} n - vertices per side
     * @param {string} [surfaceMode='ramp'] - mode the draw would use
     * @returns {string|null}
     */
    static resolutionUnsupportedReason(n, surfaceMode = 'ramp') {
        switch (TerrainScene._exceededCeiling(n, surfaceMode)) {
            case 'draw':
                return `${n} wireframe exceeds Firefox ` +
                       `${Math.round(TerrainScene.drawIndexCap / 1e6)}M draw cap`;
            case 'wire':
                return `${n} wireframe needs ` +
                       `${Math.round(TerrainScene.wireCacheBytes(n) / 1048576)} MB edge cache`;
            default:
                return null;
        }
    }

    /**
     * Short reason string if a surface mode is unsupported at resolution
     * N on this browser, or null if supported.  Mirror of
     * resolutionUnsupportedReason — the two guards keep the selects
     * consistent so an unsupported pairing can never be entered from
     * either direction.
     *
     * @param {string} surfaceMode - 'ramp' | 'imagery' | 'wireframe'
     * @param {number} n - current vertices per side
     * @returns {string|null}
     */
    static surfaceModeUnsupportedReason(surfaceMode, n) {
        if (!TerrainScene._exceededCeiling(n, surfaceMode)) return null;
        const max = TerrainScene.maxResolutionFor(surfaceMode);
        return max ? `needs ${max}×${max} or lower` : 'exceeds draw limits';
    }

    /**
     * Whether a surface mode exists for this terrain: 'imagery' needs a drape.
     * @private
     */
    static _modeAvailable(mode, imagery) {
        return SURFACE_MODES.includes(mode) && (mode !== 'imagery' || !!imagery);
    }

    // ── Surface mode ─────────────────────────────────────────────────

    get surfaceMode() { return this._surfaceMode; }

    /** Surface modes this terrain offers ('imagery' only with a drape). */
    get surfaceModes() { return SURFACE_MODES.filter((m) => TerrainScene._modeAvailable(m, this._imagery)); }

    /** The DEM flown ({name, metadataPath, tileFolder}), as given by the manifest. */
    get demSource() { return this._demSource; }

    /** The imagery drape ({name, serverUrl, layerName, version, formats}), or null. */
    get imagerySource() { return this._imagery; }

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
     * (indicated by _ownRamp being non-null).
     * Camera, heading, speed, nav, mesh geometry, DEM resolution are unchanged.
     * @param {'ramp'|'imagery'|'wireframe'} mode - 'imagery' only with a drape
     */
    setSurfaceMode(mode) {
        if (this._disposed) return;
        if (!TerrainScene._modeAvailable(mode, this._imagery)) return;
        if (mode === this._surfaceMode) return;
        // Other half of the pairing guard: switching to Wireframe at a
        // resolution whose wire draw exceeds the cap is refused, so the
        // combination cannot be reached from this direction either.
        if (TerrainScene.surfaceModeUnsupportedReason(mode, this.resolution)) return;
        this._surfaceMode = mode;
        // Material changes require fully-initialised DEM (metadata loaded,
        // gradient available).  _ownRamp is set at the end of init() after
        // metadata; if null, init() will call _applySurfaceMode() itself.
        if (this._ownRamp) this._applySurfaceMode();
        this.onSurfaceModeChange?.(mode);
    }

    /**
     * Apply _surfaceMode to materials, overlay, WMS.  Called from init()
     * (post-metadata) and from setSurfaceMode() (live switch).
     * Requires _ownRamp and this.dem to be ready.
     * @private
     */
    _applySurfaceMode() {
        const dem = this.dem;
        if (!dem || !this._ownRamp) return;
        const geom = dem.planeMesh?.geometry;
        const mode = this._surfaceMode;
        const mats = [dem.planeMaterial,
                      dem._cpuMaterial,
                      dem._atlasMaterial].filter(Boolean);

        switch (mode) {
            case 'ramp':
                // Restore the DEM's own ramp on its own property (material-swap safe)
                dem.gradientTexture = this._ownRamp;
                for (const m of mats) {
                    if (m.uniforms.rampTexture) m.uniforms.rampTexture.value = this._ownRamp;
                    if (m.uniforms.debugRampStops) m.uniforms.debugRampStops.value = 0;
                    if (m.uniforms.overlayOpacity) m.uniforms.overlayOpacity.value = 0;
                    m.wireframe = false;
                }
                if (this.wms) this.wms._datasetVisible = false;
                if (this._wireCompanion) this._wireCompanion.visible = false;
                if (dem.planeMesh) dem.planeMesh.visible = true;
                break;

            case 'imagery': {
                dem.gradientTexture = this._ownRamp;
                for (const m of mats) {
                    if (m.uniforms.rampTexture) m.uniforms.rampTexture.value = this._ownRamp;
                    if (m.uniforms.debugRampStops) m.uniforms.debugRampStops.value = 0;
                    m.wireframe = false;
                }
                // Lazy-init WMS on first imagery selection
                if (!this.wms) this._initWMS(dem);
                this.wms._datasetVisible = true;
                // Clear any stale overlay from previous imagery session — its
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
                // commits, matching the original imagery startup timing.
                if (this._tilesRendered) {
                    const bounds = this._demCommittedBounds();
                    if (bounds) this.wms.refreshFromDEM(bounds);
                }
                if (this._wireCompanion) this._wireCompanion.visible = false;
                if (dem.planeMesh) dem.planeMesh.visible = true;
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
                    m.wireframe = false;
                }
                if (this.wms) this.wms._datasetVisible = false;
                // Create/update LineSegments companion for wireframe rendering
                if (geom) {
                    this._ensureWireEdgeCache();
                    const w = this._computeWireEdges(geom.index.array, geom.index.count);
                    if (!this._wireCompanion) {
                        this._createWireCompanion(w);
                    } else {
                        const cg = this._wireCompanion.geometry;
                        cg.setAttribute('position', geom.getAttribute('position'));
                        cg.setAttribute('normal', geom.getAttribute('normal'));
                        cg.setAttribute('uv', geom.getAttribute('uv'));
                        cg.setIndex(this._wireEdgeAttr);
                        cg.setDrawRange(0, w);
                        this._syncWireCompanion();
                    }
                    this._wireCompanion.visible = true;
                    dem.planeMesh.visible = false;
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
        surface = exagFactor(surface);
        depth   = exagFactor(depth);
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

    /**
     * Vertical gain: metres → scene Y is elevation · exaggeration · gain /
     * METRES_PER_SCENE_UNIT.  The flight keeps 1.  The spy view sets
     * S_ref / S so a feature framed at scale S keeps the relief proportion
     * the flight shows at its reference scale — otherwise relief flattens
     * as the horizontal scale grows.  Not clamped like the exaggerations.
     * @param {number} g
     */
    setVerticalGain(g) {
        if (!Number.isFinite(g) || g <= 0 || g === this._verticalGain) return;
        this._verticalGain = g;
        if (!this.dem) return;
        const base = g / METRES_PER_SCENE_UNIT;
        this.dem.setBaseRescales(base, base);
        this.dem.setElevationExaggeration(this._surfExag, this._depthExag);
    }

    get verticalGain() { return this._verticalGain; }

    /**
     * Geographic bounds of the committed (on-screen) DEM mosaic, or null.
     * @returns {{west:number, east:number, south:number, north:number}|null}
     */
    getCommittedBounds() { return this._demCommittedBounds(); }

    // ── Accessors ────────────────────────────────────────────────────

    get ready() { return this._ready; }

    // ── Lifecycle ────────────────────────────────────────────────────

    dispose() {
        this._disposed = true;
        this._ready = false;
        this.onSurfaceModeChange = null;
        this.onTilesRendered = null;
        if (this.wms) {
            if (this.dem) this.dem.setOverlayTexture(null);
            this.wms.dispose();
            this.wms = null;
        }
        if (this.dem) {
            // Dispose companion with shared attributes still attached —
            // both companion and DEM owner are retiring.  Companion's
            // registered listener deletes shared GPU buffers once;
            // DEM's subsequent dispose finds them absent and skips.
            this._disposeWireCompanion(false);
            // Restore DEM's owned gradientTexture before disposal so the
            // debug ramp texture is disposed exactly once by TerrainScene.
            if (this._ownRamp) this.dem.gradientTexture = this._ownRamp;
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
        this._ownRamp = null;
    }
}
