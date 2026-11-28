/**
 * WMSOverlayRenderer.js — OGC WMS raster overlay.
 *
 * WMS is a raster service: each refresh fetches one PNG/JPEG image from
 * GetMap and uploads it as a THREE.Texture onto a plane (planar projection)
 * or sphere segment (spherical projection) covering the layer's BBox. No
 * numeric data — colour is baked by the remote server. A picture held in
 * memory (a GeoTIFF import, PictureSource.js) answers the same requests with
 * crops of itself, at its own detail.
 *
 * Viewport-reactive: `setViewport(scaleX, scaleZ, lonMin, lonMax, latMin, latMax)`
 * is called by its layer (WmsLayer) on every viewport change. The renderer:
 *
 *   1. Clips the layer's geographic BBox against the current viewport.
 *   2. Recomputes the plane's scene position + scale to match the clipped
 *      area in the viewport's current mesh projection.
 *   3. Issues GetMap for the clipped BBox at the target pixel resolution
 *      (256..1024 square, based on zoom level), debounced 300 ms so pan/
 *      zoom doesn't fire one fetch per tick.
 *
 * Spherical mode bakes the layer's absolute BBox into a sphere-segment
 * BufferGeometry (S-111 convention, same as S-102/S-104) — no viewport
 * transform needed, because the sphere is world-sized.
 *
 * Draped on the terrain (drape mode), the layer has no mesh of its own: its
 * tile composite goes to the terrain's plane (refreshFromDEM), and on the
 * globe one image of its whole box at the terrain's globe level goes to the
 * terrain's globe (refreshGlobe). Read tile by tile (perTile: the terrain's
 * shader reads its tiles, src/layers/DrapeTiles.js, plane or globe) it makes
 * no picture: the drape asks for tiles (requestTiles) and takes each as it
 * arrives (onTileArrived).
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, LEGACY_PLANAR_Y, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { NETWORK, CACHE_CAPS, MEMORY_CAPS } from '../../utils/EngineConfig.js';
import { eventBus } from '../../utils/EventBus.js';
import { credentialManager } from '../../utils/CredentialManager.js';
import { PictureSource } from '../PictureSource.js';
import { patchPictureMaterial } from '../pictureScale.js';
import { gridPieces } from './tileGrid.js';

const log = createLogger('WMSOverlayRenderer');

// Planar Y-slot when the caller passes none: the pre-S8 slot above the
// GEBCO plane and S-102/S-104 (prism-app passes sea level, 0).
const DEFAULT_Y_SLOT = LEGACY_PLANAR_Y.wms;

// Sphere radius for WMS overlays — just above the DEM globe so raster
// overlays sit flush on it.
const WMS_SPHERE_R = GLOBE_R.wms;

// Tile fetch settle delay — matches GEBCO's 500ms throttle. Tile fetching
// only fires after the viewport stops changing (pan key released). During
// continuous pan, only re-composite from the tile cache (instant, no fetch).
const TILE_FETCH_SETTLE_MS = 500;

// Debounce interval for GetMap re-issue on viewport change (non-tile mode).
const REFRESH_DEBOUNCE_MS = 300;

// Clamp pixel resolution — small enough to avoid GPU upload thrash on
// rapid pans, large enough to look crisp at typical zoom levels.
const MIN_PIXELS = 256;
const MAX_PIXELS = 1024;
const TARGET_PIXELS = 512;

// Tile mode constants — tiled fetching for viewport-tracking WMS layers.
const TILE_SIZE_PX = 256;
const TILE_CANVAS_SIZE = 2048; // composite canvas resolution (higher = sharper)
const TILE_MAX_ZOOM = 10;
const TILE_MIN_ZOOM = 0;
const TILE_MAX_CACHE = CACHE_CAPS.wmsTiles; // covers ~4 full zoom levels
const TILE_CONCURRENCY = NETWORK.wmsTiles.concurrency; // parallel GetMap fetches
const TILE_LOAD_TIMEOUT_MS = NETWORK.wmsTiles.loadTimeoutMs; // per-tile Image load timeout
const TILE_RETRY_BASE_MS = NETWORK.wmsTiles.retryBaseMs; // initial retry backoff after failure
const TILE_RETRY_MAX_MS = NETWORK.wmsTiles.retryMaxMs; // max retry backoff
const TILE_MAX_FAILURES = NETWORK.wmsTiles.maxFailures; // backoff exponent cap (no permanent exclusion)
const TRAVEL_FETCH_THROTTLE_MS = 500; // min interval between fetch rounds during continuous travel

// Draped on the globe: one image of the layer's box, at most GEBCO's globe texture a side
const GLOBE_IMAGE_MAX = MEMORY_CAPS.demTexturePx;
// A tile set kept on another grid (tileGrid): its last tiles kept for the overlay tiles that share them
// (compressed in the browser, tens of KB each: a whole flight's without asking one twice)
const GRID_SOURCE_CACHE = 256;
const GLOBE_REDRAW_MS = 100; // tile arrivals gathered into one redraw (each uploads the whole image)

const DEFAULT_TRANSPARENT_PIXEL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=';

/**
 * Build a sphere-segment BufferGeometry covering a geographic bounding box.
 * Duplicates the `_makeIHOSphereGeom` helper from prism-app.html so the
 * WMS renderer is self-contained. Same S-111 convention: UVs u=west→east,
 * v=south→north; positions bake `(radius, lat, lon)` into XYZ.
 * @private
 */
function _makeSphereSegment(west, east, south, north, wSegs, hSegs, radius) {
    const geom = new THREE.BufferGeometry();
    const nVW = wSegs + 1;
    const nVH = hSegs + 1;
    const count = nVW * nVH;
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    for (let j = 0; j < nVH; j++) {
        const v = j / hSegs;
        const lat = south + v * (north - south);
        for (let i = 0; i < nVW; i++) {
            const u = i / wSegs;
            const idx = j * nVW + i;
            lonLatToSphere(west + u * (east - west), lat, radius, positions, idx * 3);
            uvs[idx * 2] = u;
            uvs[idx * 2 + 1] = v;
        }
    }
    const IndexArray = count > 65535 ? Uint32Array : Uint16Array;
    const indices = new IndexArray(wSegs * hSegs * 6);
    let io = 0;
    // Wound counter-clockwise seen from outside: only the near side is drawn (FrontSide). Drawn after the
    // terrain's depth clear, a double-sided segment showed its far half over its near one, mirrored.
    for (let j = 0; j < hSegs; j++) {
        for (let i = 0; i < wSegs; i++) {
            const a = j * nVW + i;
            const b = a + 1;
            const c = a + nVW;
            const d = c + 1;
            indices[io++] = a;
            indices[io++] = b;
            indices[io++] = c;
            indices[io++] = b;
            indices[io++] = d;
            indices[io++] = c;
        }
    }
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    return geom;
}

/**
 * Intersect a layer's native BBox with the current viewport BBox. Returns
 * null when the two don't overlap.
 * @private
 */
/**
 * Clip viewport bounds against layer bounds, handling dateline crossings.
 * Returns a single clipped bbox for normal views or null when no overlap.
 * For cross-dateline views, returns an object with `_parts` (both halves)
 * and `_totalLonSpan` (the full continuous clipped span across both parts,
 * for LOD zoom calculation).
 */
function _clipBBox(layerBBox, vpLonMin, vpLonMax, vpLatMin, vpLatMax) {
    const south = Math.max(layerBBox.south, vpLatMin);
    const north = Math.min(layerBBox.north, vpLatMax);
    if (north <= south) return null;

    // Normalize lo to [-180, 180) so wrapping views stay contiguous
    let lo = vpLonMin, hi = vpLonMax;
    while (lo < -180) { lo += 360; hi += 360; }
    while (lo >= 180) { lo -= 360; hi -= 360; }

    // If the span exceeds 360° just return the full layer width
    if (hi - lo >= 360) {
        return { west: layerBBox.west, east: layerBBox.east, south, north };
    }

    // Non-wrapping: lo is in [-180,180), hi may exceed 180
    if (hi <= 180) {
        const west = Math.max(layerBBox.west, lo);
        const east = Math.min(layerBBox.east, hi);
        if (east <= west) return null;
        return { west, east, south, north };
    }

    // Dateline crossing: view spans [lo, 180] and [-180, hi-360].
    // Build both halves for full tile coverage.
    const westHalfW = Math.max(layerBBox.west, lo);
    const westHalfE = Math.min(layerBBox.east, 180);
    const eastHalfW = Math.max(layerBBox.west, -180);
    const eastHalfE = Math.min(layerBBox.east, hi - 360);

    const westSpan = westHalfE - westHalfW;
    const eastSpan = eastHalfE - eastHalfW;

    const parts = [];
    if (westSpan > 0) parts.push({ west: westHalfW, east: westHalfE, south, north });
    if (eastSpan > 0) parts.push({ west: eastHalfW, east: eastHalfE, south, north });
    if (parts.length === 0) return null;

    // Total continuous span across both halves — the actual clipped
    // longitude extent of the view, used for LOD zoom calculation so
    // the dateline crossing does not halve the apparent view size.
    const totalLonSpan = westSpan + eastSpan;

    // Primary bbox: use the wider half for west/east (callers that
    // only need a single bbox get the main coverage).
    const primary = westSpan >= eastSpan ? parts[0] : parts[parts.length - 1];
    if (parts.length === 2) {
        return {
            west: primary.west, east: primary.east, south, north,
            _parts: parts, _totalLonSpan: totalLonSpan,
        };
    }
    return primary;
}

/**
 * Pick the first supported image/* MIME type from a server's advertised
 * format list. Falls back to image/png — near-universally supported.
 * @private
 */
function _pickImageFormat(formats) {
    if (Array.isArray(formats)) {
        for (const f of formats) {
            const lf = f.toLowerCase();
            if (lf === 'image/png' || lf === 'image/png; mode=8bit') return f;
        }
        for (const f of formats) {
            if (/^image\/(jpeg|jpg)$/i.test(f)) return f;
        }
    }
    return 'image/png';
}

export class WMSOverlayRenderer {
    /**
     * @param {THREE.Scene} scene
     * @param {Object} options
     * @param {string} options.serverUrl         — WMS service root (no query)
     * @param {string} options.layerName         — LAYERS= parameter
     * @param {string} [options.version='1.3.0'] — WMS version ('1.3.0' | '1.1.1')
     * @param {Object} options.bbox              — { west, south, east, north } layer extent
     * @param {string[]} [options.formats]       — server-advertised image/* list
     * @param {string} [options.activeStyle='']
     * @param {string} [options.activeTime='']
     * @param {string} [options.activeElevation='']
     * @param {number} [options.opacity=1.0]
     * @param {number} [options.yPosition=DEFAULT_Y_SLOT]
     * @param {string} [options.projection='planar'] — 'planar' | 'spherical'
     * @param {{serviceId: string, label?: string} | null} [options.authContext] — when set,
     *     GetMap fetches are authenticated via `credentialManager` lookup of
     *     the named service (Basic auth, HTTP Authorization header). An
     *     Image element cannot carry auth headers, so this flips the load
     *     path to fetch()+Blob URL. No-auth datasets keep the legacy
     *     Image path (preserves CORS posture for anonymous public layers).
     * @param {{matrixSet: string, matrices: string[]} | null} [options.wmts] — a WMTS
     *     layer (serverUrl its GetTile address): each image is drawn from its
     *     tiles on this renderer's tile grid, tile zoom z = matrix z − 1
     * @param {{width: number, height: number, pixels: Uint8ClampedArray, bounds: Object} | null}
     *     [options.picture] — a picture held in memory (PictureSource.js),
     *     drawn whole: no image is fetched
     * @param {Object|null} [options.globeClip] — GlobeBoxClip: on the globe the sphere segment is drawn only
     *     inside its box
     */
    constructor(scene, options = {}) {
        this.scene = scene;
        this.globeClip = options.globeClip ?? null;
        this.serverUrl = options.serverUrl || '';
        this.layerName = options.layerName || '';
        this.version = options.version || '1.3.0';
        this.bbox = options.bbox || { west: -180, east: 180, south: -90, north: 90 };
        this.formats = options.formats || [];
        this.format = _pickImageFormat(this.formats);

        this.activeStyle = options.activeStyle || '';
        this.activeTime = options.activeTime || '';
        this.activeElevation = options.activeElevation || '';
        this.opacity = Number.isFinite(options.opacity) ? options.opacity : 1.0;
        this.yPosition = Number.isFinite(options.yPosition) ? options.yPosition : DEFAULT_Y_SLOT;
        this.projection = options.projection === 'spherical' ? 'spherical' : 'planar';
        this.authContext = options.authContext && options.authContext.serviceId ? options.authContext : null;
        this.wmts = options.wmts?.matrices?.length ? options.wmts : null;
        this.picture = options.picture ? new PictureSource(options.picture) : null;
        // Its own tile pyramid (local: data/…/{z}/{x}/{y}.png): tiles from tileUrl(z, x, y), only
        // those tileExists(z, x, y) says it has (the others known empty), never past maxZoom
        this.tileUrl = typeof options.tileUrl === 'function' ? options.tileUrl : null;
        this.tileExists = typeof options.tileExists === 'function' ? options.tileExists : null;
        this.maxZoom = Number.isFinite(options.maxZoom)
            ? Math.max(TILE_MIN_ZOOM, Math.min(TILE_MAX_ZOOM, Math.floor(options.maxZoom)))
            : TILE_MAX_ZOOM;
        // Clear where it has no pixels (a picture, a transparent pyramid): what lies under it shows
        this.transparent = !!options.transparent || !!this.picture;
        // A tile set kept on another grid (tileGrid.js; NASA's Blue Marble as GIBS serves it, Kaveh 2026-11-12
        // "Our own copy"): each overlay tile cut from its tiles, `url(level, row, col)`
        this.tileGrid = options.tileGrid?.matrices ? options.tileGrid : null;
        this._gridCache = new Map();
        // Callback for drape-on-terrain mode: called with the CanvasTexture
        // after each tile composite so the DEM shader can use it as an overlay.
        this.onTileComposite = null;
        // Called when a new image or tile composite is ready to draw (it lands
        // after the input that asked for it: the host must draw a frame).
        this.onDrawn = null;
        // Draped and read tile by tile (perTile, src/layers/DrapeTiles.js): each tile asked for
        // (requestTiles) handed over as it arrives, no picture made on the plane; onTilesWanted:
        // the tiles to ask for may have changed (its index read, Data Resolution, a style, a retry)
        this._perTile = false;
        this.onTileArrived = null;
        this.onTilesWanted = null;
        // Draped, on the globe: called with the globe image (north up) and its box
        // after each draw (refreshGlobe); its level asked of the host (_getGlobeLevel).
        this.onGlobeComposite = null;
        this._getGlobeLevel = null;
        this._globeLevel = null; // the level the globe image was drawn at
        this._globeBox = null; // the box it covers: the layer's, in degrees
        this._globeCanvas = null;
        this._globeTexture = null;
        this._globeRedrawTimer = null;
        // Drape mode: when true, setViewport() only stores _vp without
        // scheduling its own refresh timer. The DEM render pipeline drives
        // compositing via refreshFromDEM() — guaranteed sync, no timer gap.
        this.isDrapeMode = false;
        // Track the last blob URL so we can revoke it when a new image
        // replaces it (prevents leaks across repeated GetMap refreshes).
        this._lastBlobUrl = null;

        // Tile mode: when enabled, splits the viewport into a geographic
        // tile grid, caches individual tiles, and only fetches missing ones
        // on pan/zoom. Much faster for repeated panning. A WMTS layer draws
        // whole images (each from its tiles).
        this.tileMode = !!options.tileMode && !this.wmts;
        this._tileCache = new Map(); // key → Image
        this._tileCanvas = null; // offscreen composite canvas
        this._tileCtx = null;
        this._tilePending = new Set(); // keys with in-flight loads
        this._tileAbort = null; // AbortController for tile batch
        this._userZoom = null; // locked zoom level (null = auto)
        // The composite canvas a side: its tiles' level follows its pixels
        // over the box (a draped layer's is larger: WmsLayer DRAPE_CANVAS_SIZE)
        this.canvasSize = TILE_CANVAS_SIZE;

        // Lifecycle
        this._disposed = false;

        // Failed-tile cooldown: key → { count, nextRetry (epoch ms) }
        this._failedTiles = new Map();

        // Continuous-travel opt-in: when true, refreshFromDEM schedules
        // throttled visible-tile fetches during movement instead of
        // deferring all work to the settle timer.  Default false preserves
        // shared PRISM drape timing; flight sets this to true.
        this.continuousTravel = false;

        // Latitude wrap opt-in: when true, continuous bounds beyond
        // [-90,90] are split into canonical lat parts for WMS service
        // requests, and tiles placed at repeated ±180° positions in
        // the composite canvas.  Flight sets this to true.
        this.wrapLatitude = false;
        this._lastTravelFetchTime = 0;

        // Single pump scheduling state
        this._fetchQueue = [];
        this._fetchQueueBounds = null;
        this._fetchQueueZoom = null;
        this._recoveryTimer = null;
        // Latest demand: Set of tile keys from the most recent
        // _fetchMissingTiles call — used for A-B-A requeue eligibility.
        this._lastDemandKeys = null;
        // Recovery timer target epoch for advancing-timer comparison.
        this._recoveryTarget = null;

        // Viewport state driven by its layer (updated via setViewport()).
        this._vp = null;

        // Abortable fetch for the in-flight image load.
        this._abortController = null;

        // Debounce timer for viewport-triggered refreshes.
        this._refreshTimer = null;

        // Placeholder transparent texture so the plane isn't black until the
        // first GetMap completes. Reused forever — never disposed.
        this._placeholderTexture = this._makePlaceholderTexture();

        // Planar mesh (PlaneGeometry, rotated flat; scale + position set by setViewport).
        this.planarMaterial = new THREE.MeshBasicMaterial({
            map: this._placeholderTexture,
            transparent: true,
            opacity: this.opacity,
            depthWrite: false,
            side: THREE.DoubleSide,
        });
        this.planarGeometry = new THREE.PlaneGeometry(1, 1, 1, 1);
        this.planarMesh = new THREE.Mesh(this.planarGeometry, this.planarMaterial);
        this.planarMesh.rotation.x = -Math.PI / 2;
        this.planarMesh.position.y = this.yPosition;
        this.planarMesh.frustumCulled = false;
        this.planarMesh.name = `wms-overlay-planar:${this.layerName}`;
        this.planarMesh.visible = this.projection === 'planar';

        // Spherical mesh — baked into the layer's BBox, never re-scaled.
        const wSegs = 64;
        const aspect = Math.max(
            0.01,
            (this.bbox.east - this.bbox.west) / Math.max(0.01, this.bbox.north - this.bbox.south)
        );
        const hSegs = Math.max(1, Math.round(wSegs / aspect));
        this.sphereGeometry = _makeSphereSegment(
            this.bbox.west,
            this.bbox.east,
            this.bbox.south,
            this.bbox.north,
            wSegs,
            hSegs,
            WMS_SPHERE_R
        );
        this.sphereMaterial = new THREE.MeshBasicMaterial({
            map: this._placeholderTexture,
            transparent: true,
            opacity: this.opacity,
            depthWrite: false,
            // Its outward faces only: the globe's far side is not drawn over its near one
            side: THREE.FrontSide,
        });
        this.globeClip?.patch(this.sphereMaterial);
        this.sphereMesh = new THREE.Mesh(this.sphereGeometry, this.sphereMaterial);
        this.sphereMesh.frustumCulled = false;
        this.sphereMesh.name = `wms-overlay-sphere:${this.layerName}`;
        this.sphereMesh.visible = this.projection === 'spherical';

        // Recoloured on another ramp (its layer's Gradient Editor, Kaveh 2026-11-28 "Server Bitmap":
        // pictureScale.js), plane and sphere segment alike; each draw reads whether its map is decoded to linear
        // (a fetched image, a picture) or taken as drawn (a tile composite)
        this._recolours = [
            [this.planarMesh, patchPictureMaterial(this.planarMaterial)],
            [this.sphereMesh, patchPictureMaterial(this.sphereMaterial)],
        ];
        for (const [mesh, u] of this._recolours) {
            mesh.onBeforeRender = () => {
                u.pictureLinear.value = mesh.material.map?.colorSpace === THREE.SRGBColorSpace ? 1 : 0;
            };
        }

        this.scene.add(this.planarMesh);
        this.scene.add(this.sphereMesh);

        // Dataset-level visibility — driven by the Outliner eye toggle via
        // prism-app.html's VISIBILITY_CHANGED handler.
        this._datasetVisible = true;

        if (this.picture) this._showPicture();

        log.info(`WMSOverlayRenderer created for ${this.layerName} (${this.version})`);
    }

    /**
     * Draped and read tile by tile in the terrain's shader (DrapeTiles.js), plane or globe: its tiles go to the
     * terrain's atlas as they arrive; no picture is made (the ones it had go).
     * @type {boolean}
     */
    get perTile() {
        return this._perTile;
    }

    set perTile(on) {
        on = !!on;
        if (on === this._perTile) return;
        this._perTile = on;
        clearTimeout(this._driftFlushTimer);
        this._driftFlushTimer = null;
        clearTimeout(this._globeRedrawTimer);
        this._globeRedrawTimer = null;
        // The tiles were asked at another level, or for a picture
        this._lastTileZoom = undefined;
        if (on) {
            this._compositeTexture?.dispose();
            this._compositeTexture = null;
            this._compositeBounds = null;
            this._tileCanvas = null;
            this._tileCtx = null;
            this._globeTexture?.dispose();
            this._globeTexture = null;
            this._globeCanvas = null;
            this._globeLevel = null;
        }
    }

    /** Read tile by tile now: draped per tile, plane or globe. @private */
    _tilesToTerrain() {
        return this._perTile;
    }

    /**
     * Per tile: fetch these tiles, in this order (several levels: a coarse level's whole first); each arrival
     * goes to onTileArrived. Tiles cached, in flight, cooling down after a failure or known empty are not
     * asked again.
     * @param {{z: number, x: number, y: number, bbox: Object}[]} tiles
     * @param {{west, east, south, north}|null} bounds - The view (retries, priorities)
     */
    requestTiles(tiles, bounds) {
        if (this._disposed || this.picture) return;
        this._fetchQueueBounds = bounds;
        this._lastDemandKeys = new Set(tiles.map((t) => this._tileKey(t.z, t.x, t.y)));
        if (!this._tileAbort || this._tileAbort.signal.aborted) this._tileAbort = new AbortController();
        const now = Date.now();
        this._fetchQueue = tiles.filter((t) => {
            if (this._knownEmpty(t)) return false;
            const key = this._tileKey(t.z, t.x, t.y);
            if (this._tileCache.has(key) || this._tilePending.has(key)) return false;
            const fail = this._failedTiles.get(key);
            return !(fail && now < fail.nextRetry);
        });
        this._pumpQueue();
        this._scheduleRecovery();
    }

    /**
     * A tile held here (its image), the latest used last out; null when not held.
     * @param {number} z
     * @param {number} x
     * @param {number} y
     */
    cachedTile(z, x, y) {
        const key = this._tileKey(z, x, y);
        const image = this._tileCache.get(key);
        if (!image) return null;
        this._tileCache.delete(key);
        this._tileCache.set(key, image);
        return image;
    }

    /** Whether a tile is still wanted: asked for by the drape (per tile), else of the level drawn. @private */
    _wanted(tile, key) {
        return this._tilesToTerrain() ? !!this._lastDemandKeys?.has(key) : tile.z === this._lastTileZoom;
    }

    _makePlaceholderTexture() {
        const tex = new THREE.TextureLoader().load(DEFAULT_TRANSPARENT_PIXEL);
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        return tex;
    }

    /**
     * Accept the current viewport extent + mesh scale from its layer. Clips
     * the layer BBox to the viewport, recomputes plane position/scale, and
     * schedules a debounced GetMap refresh.
     *
     * @param {number} scaleX   — viewport mesh scale along X (lon axis)
     * @param {number} scaleZ   — viewport mesh scale along Z (lat axis)
     * @param {number} lonMin
     * @param {number} lonMax
     * @param {number} latMin
     * @param {number} latMax
     */
    setViewport(scaleX, scaleZ, lonMin, lonMax, latMin, latMax) {
        this._vp = { scaleX, scaleZ, lonMin, lonMax, latMin, latMax };
        if (this.isDrapeMode) return; // DEM drives refresh via refreshFromDEM()
        this._updatePlanarPlacement();
        this._scheduleRefresh();
    }

    _updatePlanarPlacement() {
        const vp = this._vp;
        if (!vp) return;
        const clip = _clipBBox(this.bbox, vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
        if (!clip) {
            this.planarMesh.visible = false;
            return;
        }
        // Restore planar visibility when intersecting + in planar projection + dataset visible.
        this.planarMesh.visible = this.projection === 'planar' && this._datasetVisible;

        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;
        if (lonRange <= 0 || latRange <= 0) return;

        const clipCenterLon = (clip.west + clip.east) / 2;
        const clipCenterLat = (clip.south + clip.north) / 2;

        // Normalized viewport coords for the clipped BBox center (0..1 along each axis).
        const normX = (clipCenterLon - vp.lonMin) / lonRange;
        // v=0 is the north edge (matches S-111 + coastline convention)
        const normY = (vp.latMax - clipCenterLat) / latRange;

        // Scene XZ position (y = plane rotates flat, so X/Z is the plane surface).
        const sceneX = (normX - 0.5) * vp.scaleX;
        const sceneZ = (normY - 0.5) * vp.scaleZ;
        this.planarMesh.position.set(sceneX, this.yPosition, sceneZ);

        // Scale the unit PlaneGeometry to the clipped BBox's fraction of the
        // viewport extent, times the viewport's mesh scale.
        const spanX = (clip.east - clip.west) / lonRange;
        const spanY = (clip.north - clip.south) / latRange;
        // PlaneGeometry is X × Y; after -π/2 X rotation, geometry Y → world Z.
        this.planarMesh.scale.set(spanX * vp.scaleX, spanY * vp.scaleZ, 1);

        // A picture: the plane shows its part in view (v runs south to north)
        if (this.picture) {
            const { west, east, south, north } = this.picture.bounds;
            const map = this.planarMaterial.map;
            map.repeat.set((clip.east - clip.west) / (east - west), (clip.north - clip.south) / (north - south));
            map.offset.set((clip.west - west) / (east - west), (clip.south - south) / (north - south));
        }
    }

    /**
     * A picture in memory on both meshes, uploaded once: whole on the globe
     * segment, its part in view on the plane (_updatePlanarPlacement sets it).
     */
    _showPicture() {
        // Kept: the globe image of a draped picture is these pixels too
        this._pictureCanvas = this.picture.texture();
        const texture = new THREE.CanvasTexture(this._pictureCanvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.magFilter = THREE.LinearFilter;
        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        this.sphereMaterial.map = texture;
        // Its own placement in the picture, the same pixels
        this.planarMaterial.map = texture.clone();
        this.sphereMaterial.needsUpdate = true;
        this.planarMaterial.needsUpdate = true;
        this._updatePlanarPlacement();
    }

    /**
     * Schedule a refresh. In tile mode, this is a 500ms settle timer
     * (matching GEBCO's throttle). During continuous pan, the overlay
     * texture is NOT updated — it slides with the DEM mesh via
     * getOffsetDelta(). Only on settle do we re-composite + fetch.
     */
    _scheduleRefresh() {
        if (this._refreshTimer) clearTimeout(this._refreshTimer);
        const delay = this.tileMode ? TILE_FETCH_SETTLE_MS : REFRESH_DEBOUNCE_MS;
        this._refreshTimer = setTimeout(() => {
            this._refreshTimer = null;
            void this._refresh();
        }, delay);
    }

    /** Force an immediate refresh (used by style/time/elevation changes). */
    forceRefresh() {
        if (this._refreshTimer) {
            clearTimeout(this._refreshTimer);
            this._refreshTimer = null;
        }
        void this._refresh();
    }

    /**
     * The tiles its pyramid has are known now (tileExists): composite and
     * fetch again for the current view, past the same-zoom fast path of
     * refreshFromDEM (its view did not move, its tiles did).
     */
    tilesKnown() {
        if (this._disposed || !this._datasetVisible) return;
        // Per tile: the drape asks for its tiles again
        if (this._perTile) {
            this.onTilesWanted?.();
            return;
        }
        if (this._onGlobe()) {
            this.refreshGlobe(true);
            return;
        }
        const bounds = this.isDrapeMode ? this._getDrapeGeoBounds?.() : null;
        if (!bounds) {
            this.forceRefresh();
            return;
        }
        const clip = this._clipWithLatWrap(bounds.west, bounds.east, bounds.south, bounds.north);
        if (!clip) return;
        const lonRange = clip._totalLonSpan || clip.east - clip.west;
        if (lonRange <= 0) return;
        const z = this._levelFor(lonRange);
        this._lastTileZoom = z;
        const tiles = this._tilesForClip(z, clip);
        this._compositeTiles(tiles, bounds);
        this._fetchMissingTiles(z, tiles, bounds);
    }

    /**
     * DEM-driven refresh for drape-mode overlays. Called by the host on
     * every DEM render complete. Composites immediately using the DEM's
     * geographic bounds — the overlay texture always matches the mesh UV
     * space, eliminating zoom-transition flicker. Missing tiles are
     * fetched in the background (settle-only); arrivals progressively
     * sharpen the overlay.
     * @param {{ west, east, south, north }} bounds — DEM geographic coverage
     * @param {boolean} [isSettled=true] — when false (mid-zoom), skip tile
     *     fetching to avoid wasted network during rapid zoom. Compositing
     *     from cache (LOD fallback) still fires instantly.
     */
    refreshFromDEM(bounds, isSettled) {
        // On the globe the layer's globe image is drawn instead (refreshGlobe); per tile the drape asks
        if (!this._datasetVisible || !this.tileMode || !this._vp || this._disposed || this._onGlobe()) return;
        if (this._perTile) return;

        if (this._refreshTimer) {
            clearTimeout(this._refreshTimer);
            this._refreshTimer = null;
        }

        const clip = this._clipWithLatWrap(bounds.west, bounds.east, bounds.south, bounds.north);
        if (!clip) return;
        const lonRange = clip._totalLonSpan || (clip.east - clip.west);
        if (lonRange <= 0) return;

        const z = this._levelFor(lonRange);

        const zoomChanged = this._lastTileZoom !== undefined && this._lastTileZoom !== z;
        if (zoomChanged) {
            if (this._tileAbort) {
                try {
                    this._tileAbort.abort();
                } catch {}
            }
            // Do NOT clear _tilePending here — in-flight loads retain their
            // pending slot until their finally block settles.  This keeps
            // physical request count bounded at TILE_CONCURRENCY.  The abort
            // signal causes workers to reject quickly and free their slots.
            this._tileAbort = null;
        }
        this._lastTileZoom = z;

        // ── Fast path: pan at same zoom with existing texture ─────
        // Skip tile list computation (~50 object allocs), composite,
        // and fetch entirely. The shader's overlayPanOffset tracks the
        // atlas drift; UV clipping handles edges. The deferred settle
        // timer (below) flushes everything when the user stops.
        if (!zoomChanged && this._compositeTexture) {
            clearTimeout(this._driftFlushTimer);
            if (!this._disposed) {
                this._driftFlushTimer = setTimeout(() => {
                    if (!this._disposed) this._settleComposite(bounds);
                }, 200);
            }
            // Opt-in continuous travel: throttled visible-tile fetch so
            // imagery arrives during flight instead of only after stopping.
            if (this.continuousTravel && !this._disposed) {
                const now = Date.now();
                if (now - this._lastTravelFetchTime >= TRAVEL_FETCH_THROTTLE_MS) {
                    this._lastTravelFetchTime = now;
                    const travelTiles = this._tilesForClip(z, clip);
                    if (travelTiles.length > 0) {
                        this._fetchMissingTiles(z, travelTiles, bounds);
                    }
                }
            }
            return;
        }

        // ── Slow path: zoom change or first texture ───────────────
        const tiles = this._tilesForClip(z, clip);
        if (tiles.length === 0) return;

        this._compositeTiles(tiles, bounds);

        if (isSettled !== false) {
            this._fetchMissingTiles(z, tiles, bounds);
        }

        if (!this._disposed) {
            clearTimeout(this._driftFlushTimer);
            this._driftFlushTimer = setTimeout(() => {
                if (!this._disposed) this._settleComposite(bounds);
            }, 200);
        }
    }

    /**
     * Deferred settle composite — flushes accumulated pan drift.
     * Fires 200ms after the last refreshFromDEM call (user stopped).
     *
     * Composites with a 50% geographic margin around the viewport so
     * the overlay texture has buffer content for future pans. The
     * margin is filled by LOD ancestors (lower-zoom cached tiles) via
     * `_findCachedAncestor` — blurry but recognisable BlueMarble
     * instead of bare GEBCO gradient at drifted edges.
     * @private
     */
    _settleComposite(fallbackBounds) {
        if (!this._datasetVisible || !this.tileMode || this._disposed || this._onGlobe() || this._perTile) return;
        const liveBounds = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) || fallbackBounds;
        if (!liveBounds) return;

        // Extend bounds by a bounded margin for LOD buffer. Tiles
        // outside the viewport are covered by cached ancestors (blurry
        // but present). The margin is capped at one tile width at the
        // current zoom to prevent near-global tile enumeration at low
        // zoom levels (unbounded 50% margin at z4 produced 128 tiles).
        const lonSpan = liveBounds.east - liveBounds.west;
        const latSpan = liveBounds.north - liveBounds.south;
        const z = this._lastTileZoom;
        const tileDeg = 360 / (1 << (z || 0));
        const margin = Math.min(lonSpan * 0.5, tileDeg);
        const marginLat = Math.min(latSpan * 0.5, tileDeg);
        const extBounds = {
            west: liveBounds.west - margin,
            east: liveBounds.east + margin,
            south: liveBounds.south - marginLat,
            north: liveBounds.north + marginLat,
        };

        const extClip = this._clipWithLatWrap(extBounds.west, extBounds.east, extBounds.south, extBounds.north);
        if (!extClip) return;
        const tiles = this._tilesForClip(z, extClip);
        if (tiles.length === 0) return;

        // Flight opt-in: present at live DEM bounds so the published
        // extent stays consistent with travel repaints.  Alternating
        // drape/extended extents caused the shader to switch between
        // equal-size (overlayPanOffset) and changed-size (geographic
        // remapping) paths, producing ~0.4 grid-unit position jumps.
        // Extended tile list is passed to both calls — canvas clips
        // tiles outside the presentation bounds; prefetch margin is
        // demand coverage, not presentation coverage.
        const presentBounds = this.continuousTravel ? liveBounds : extBounds;
        this._compositeTiles(tiles, presentBounds);
        this._fetchMissingTiles(z, tiles, presentBounds);
    }

    /** Draped and on the globe: drawn as the terrain's globe image, not on its plane composite. @private */
    _onGlobe() {
        return this.isDrapeMode && this.projection === 'spherical';
    }

    /**
     * The globe image of a draped layer: its whole box at the terrain's
     * globe level (GEBCO's globe rule, at most GLOBE_IMAGE_MAX a side), from
     * that level's tiles, the missing ones fetched; a picture at its own
     * pixels. Drawn again when the level changes, or when forced (a style,
     * time or elevation change). None while read tile by tile.
     * @param {boolean} [force=false]
     */
    refreshGlobe(force = false) {
        if (this._disposed || !this._datasetVisible || !this._onGlobe() || this._perTile) return;
        if (this.picture) {
            if (force || !this._globeTexture) {
                this._globeBox = { ...this.picture.bounds };
                this._compositeGlobe();
            }
            return;
        }
        // Tiled layers drape, as on the plane
        const level = this.tileMode ? this._getGlobeLevel?.() : null;
        if (level == null) return;
        const z = Math.max(TILE_MIN_ZOOM, Math.min(this.maxZoom, level));
        const box = {
            west: Math.max(-180, this.bbox.west),
            east: Math.min(180, this.bbox.east),
            south: Math.max(-90, this.bbox.south),
            north: Math.min(90, this.bbox.north),
        };
        const tiles = this._tilesForBounds(z, box.west, box.east, box.south, box.north);
        if (tiles.length === 0) return;
        // The plane's tiles in flight are not this level's
        if (z !== this._lastTileZoom) this._abortTileFetches();
        this._lastTileZoom = z;
        if (force || z !== this._globeLevel || !this._globeTexture) {
            this._globeLevel = z;
            this._globeBox = box;
            this._compositeGlobe();
        }
        this._fetchMissingTiles(z, tiles, box);
    }

    /**
     * Draw the globe image, north up, and publish it (onGlobeComposite): the
     * box's tiles at the globe level, a cached coarser or finer tile where
     * one is missing, black where none (as the plane's composite); a picture
     * its own pixels. With nothing to draw over a shown image, it stays.
     * @private
     */
    _compositeGlobe() {
        const box = this._globeBox;
        if (this._disposed || !box || this._perTile) return;
        let canvas = this._pictureCanvas;
        if (!this.picture) {
            const z = this._globeLevel;
            const draws = [];
            const tiles = this._tilesForBounds(z, box.west, box.east, box.south, box.north);
            let empty = 0; // tiles its pyramid knows empty
            for (const tile of tiles) {
                if (this._knownEmpty(tile)) {
                    empty++;
                    continue;
                }
                const key = this._tileKey(tile.z, tile.x, tile.y);
                const img = this._tileCache.get(key);
                if (img) {
                    // LRU touch: move to end of Map iteration order.
                    this._tileCache.delete(key);
                    this._tileCache.set(key, img);
                    draws.push({ img, bbox: tile.bbox });
                    continue;
                }
                const ancestor = this._findCachedAncestor(tile.z, tile.x, tile.y, tile.bbox);
                if (ancestor) draws.push({ img: ancestor.img, src: ancestor, bbox: tile.bbox });
                // Finer cached tiles over the coarser one
                for (const d of this._findCachedDescendants(tile.z, tile.x, tile.y, tile.bbox)) draws.push(d);
            }
            if (draws.length === 0 && this._globeTexture && empty < tiles.length) return;

            const pxPerDeg = (TILE_SIZE_PX * (1 << z)) / 360;
            const side = (deg) => Math.max(1, Math.min(GLOBE_IMAGE_MAX, Math.round(deg * pxPerDeg)));
            const w = side(box.east - box.west);
            const h = side(box.north - box.south);
            canvas = this._globeCanvas;
            if (!canvas || canvas.width !== w || canvas.height !== h) {
                canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                this._globeCanvas = canvas;
            }
            const ctx = canvas.getContext('2d');
            this._ground(ctx, w, h);
            const sx = w / (box.east - box.west);
            const sy = h / (box.north - box.south);
            for (const { img, src, bbox } of draws) {
                const at = [(bbox.west - box.west) * sx, (box.north - bbox.north) * sy];
                const size = [(bbox.east - bbox.west) * sx, (bbox.north - bbox.south) * sy];
                if (src) ctx.drawImage(img, src.sx, src.sy, src.sw, src.sh, ...at, ...size);
                else ctx.drawImage(img, ...at, ...size);
            }
        }
        // One texture per canvas: a new size, a new texture
        if (this._globeTexture?.image !== canvas) {
            this._globeTexture?.dispose();
            this._globeTexture = new THREE.CanvasTexture(canvas);
            this._globeTexture.minFilter = THREE.LinearFilter;
            this._globeTexture.magFilter = THREE.LinearFilter;
            this._globeTexture.generateMipmaps = false;
            // The terrain's shader takes the bytes as drawn, as the plane's composite
            this._globeTexture.colorSpace = THREE.NoColorSpace;
        }
        this._globeTexture.needsUpdate = true;
        this.onGlobeComposite?.(this._globeTexture, { ...box });
        this.onDrawn?.();
    }

    async _refresh() {
        if (!this._datasetVisible) return;

        // Per tile: the drape asks for its tiles again (new keys after a style, time or elevation change)
        if (this._perTile && this.tileMode) {
            this.onTilesWanted?.();
            return;
        }

        // Draped on the globe: its globe image again (a style, time or elevation change)
        if (this._onGlobe()) return this.refreshGlobe(true);

        // Tile mode: tiled viewport-tracking with per-tile cache (a draped picture: its composite).
        if (this.tileMode && this.projection === 'planar' && this._vp) {
            return this._refreshTiled();
        }

        // A picture in memory is drawn whole (_showPicture): nothing to fetch
        if (this.picture) return;

        const vp = this._vp;
        let fetchBBox;
        let pixelSpanLon, pixelSpanLat;
        if (this.projection === 'planar' && vp) {
            fetchBBox = _clipBBox(this.bbox, vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
            if (!fetchBBox) return;
            pixelSpanLon = fetchBBox.east - fetchBBox.west;
            pixelSpanLat = fetchBBox.north - fetchBBox.south;
        } else {
            // Spherical or no-viewport-yet: fetch the full layer BBox.
            fetchBBox = { ...this.bbox };
            pixelSpanLon = fetchBBox.east - fetchBBox.west;
            pixelSpanLat = fetchBBox.north - fetchBBox.south;
        }

        // Pick pixel dims proportional to the BBox aspect ratio, clamped.
        const aspect = pixelSpanLon / Math.max(0.0001, pixelSpanLat);
        let width, height;
        if (aspect >= 1) {
            width = TARGET_PIXELS;
            height = Math.round(TARGET_PIXELS / aspect);
        } else {
            height = TARGET_PIXELS;
            width = Math.round(TARGET_PIXELS * aspect);
        }
        width = Math.max(MIN_PIXELS, Math.min(MAX_PIXELS, width));
        height = Math.max(MIN_PIXELS, Math.min(MAX_PIXELS, height));

        const url = this.wmts ? null : this._buildGetMapUrl(fetchBBox, width, height);
        if (!url && !this.wmts) return;

        // Cancel any in-flight image load.
        if (this._abortController) {
            try {
                this._abortController.abort();
            } catch {}
        }
        const ctrl = new AbortController();
        this._abortController = ctrl;

        try {
            const img = this.wmts
                ? await this._loadWmtsImage(fetchBBox, width, height, ctrl.signal)
                : await this._loadImage(url, ctrl.signal);
            if (ctrl.signal.aborted) return;
            this._applyImageTexture(img);
        } catch (err) {
            if (err?.name === 'AbortError') return;
            log.warn(`WMS GetMap failed for ${this.layerName}: ${err?.message || err}`);
        } finally {
            if (this._abortController === ctrl) this._abortController = null;
        }
    }

    _buildGetMapUrl(bbox, width, height) {
        if (!this.serverUrl) return null;
        let u;
        try {
            u = new URL(this.serverUrl);
        } catch {
            return null;
        }
        const params = u.searchParams;
        params.set('SERVICE', 'WMS');
        params.set('VERSION', this.version);
        params.set('REQUEST', 'GetMap');
        params.set('LAYERS', this.layerName);
        params.set('STYLES', this.activeStyle || '');
        params.set('FORMAT', this.format);
        params.set('TRANSPARENT', 'TRUE');
        params.set('WIDTH', String(width));
        params.set('HEIGHT', String(height));
        // Axis-order footgun: 1.3.0 EPSG:4326 = south,west,north,east;
        // 1.1.1 = west,south,east,north. CRS:84 is always lon-first (safer
        // for 1.3.0 servers that support it), but fall through to EPSG:4326
        // with the right order so both posture servers succeed.
        if (this.version === '1.3.0') {
            params.set('CRS', 'CRS:84');
            params.set('BBOX', `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`);
        } else {
            params.set('SRS', 'EPSG:4326');
            params.set('BBOX', `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`);
        }
        if (this.activeTime) params.set('TIME', this.activeTime);
        if (this.activeElevation) params.set('ELEVATION', this.activeElevation);
        return u.toString();
    }

    /** WMTS GetTile of one tile of the grid: tile zoom z is matrix z − 1 */
    _buildGetTileUrl(tile) {
        const u = new URL(this.serverUrl);
        const params = u.searchParams;
        params.set('SERVICE', 'WMTS');
        params.set('VERSION', '1.0.0');
        params.set('REQUEST', 'GetTile');
        params.set('LAYER', this.layerName);
        params.set('STYLE', this.activeStyle || '');
        params.set('TILEMATRIXSET', this.wmts.matrixSet);
        params.set('TILEMATRIX', this.wmts.matrices[tile.z - 1]);
        params.set('TILEROW', String(tile.y));
        params.set('TILECOL', String(tile.x));
        params.set('FORMAT', this.format);
        if (this.activeTime) params.set('TIME', this.activeTime);
        if (this.activeElevation) params.set('ELEVATION', this.activeElevation);
        return u.toString();
    }

    /**
     * The box as one image, drawn from WMTS tiles about as fine as its pixels
     * (the GetMap a WMTS lacks). A tile that fails stays blank; none drawn throws.
     */
    async _loadWmtsImage(bbox, width, height, signal) {
        const lonSpan = bbox.east - bbox.west;
        const latSpan = bbox.north - bbox.south;
        const fine = Math.ceil(Math.log2((360 * width) / (lonSpan * TILE_SIZE_PX)));
        const z = Math.max(1, Math.min(this.wmts.matrices.length, fine));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        const sx = width / lonSpan;
        const sy = height / latSpan;
        const drawn = await Promise.all(
            this._tilesForBounds(z, bbox.west, bbox.east, bbox.south, bbox.north).map(async (t) => {
                const img = await this._loadImage(this._buildGetTileUrl(t), signal).catch((err) => {
                    if (err?.name === 'AbortError') throw err;
                    return null;
                });
                if (!img) return false;
                const { west, east, south, north } = t.bbox;
                ctx.drawImage(
                    img,
                    (west - bbox.west) * sx,
                    (bbox.north - north) * sy,
                    (east - west) * sx,
                    (north - south) * sy
                );
                return true;
            })
        );
        if (!drawn.includes(true)) throw new Error(`WMTS: no tile of ${this.layerName} loaded`);
        return canvas;
    }

    _loadImage(url, signal) {
        // Authenticated path: fetch the image with an Authorization header,
        // convert to a Blob URL, hand it to an Image. <img src=...> cannot
        // attach request headers, so this is the only way to carry auth.
        if (this.authContext) {
            return this._loadImageAuthenticated(url, signal);
        }
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            let done = false;
            // Detach all DOM handlers before clearing src to prevent
            // recursive onerror → src='' → onerror loops.
            const cleanup = () => {
                img.onload = null;
                img.onerror = null;
                if (signal) signal.removeEventListener('abort', onAbort);
            };
            const settle = (fn, arg) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                cleanup();
                fn(arg);
            };
            const onAbort = () => {
                // Detach handlers BEFORE clearing src so the empty-src
                // error event does not re-enter onerror.
                settle(reject, (() => {
                    const e = new Error('aborted');
                    e.name = 'AbortError';
                    return e;
                })());
                img.src = '';
            };
            // Bounded timeout: prevents a hanging connection from
            // permanently occupying a concurrency slot.
            const timer = setTimeout(() => {
                settle(reject, new Error(`WMS tile load timeout after ${TILE_LOAD_TIMEOUT_MS}ms`));
                img.src = '';
            }, TILE_LOAD_TIMEOUT_MS);
            if (signal) {
                if (signal.aborted) { onAbort(); return; }
                signal.addEventListener('abort', onAbort, { once: true });
            }
            img.onload = () => settle(resolve, img);
            img.onerror = () => {
                // Do NOT set img.src = '' here — the image already failed
                // and resetting src would trigger another onerror recursively.
                settle(reject, new Error(`image load failed for ${url}`));
            };
            img.src = url;
        });
    }

    async _loadImageAuthenticated(url, signal) {
        const authHeader = credentialManager.buildBasicAuthHeader(this.authContext.serviceId);
        const headers = { Accept: 'image/*, */*' };
        if (authHeader) headers.Authorization = authHeader;
        let res;
        try {
            res = await fetch(url, { signal, headers });
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            throw new Error(`WMS GetMap fetch failed: ${err?.message || err}`);
        }
        if (res.status === 401 || res.status === 403) {
            // Stored credentials are stale (or were always wrong). Clear
            // them so the next access prompts afresh, and surface an event
            // the panel listener re-prompts against.
            credentialManager.clearCredentials(this.authContext.serviceId);
            eventBus.emit('credentials:auth-failed', {
                serviceId: this.authContext.serviceId,
                label: this.authContext.label,
                httpStatus: res.status,
            });
            throw new Error(`WMS auth failed: HTTP ${res.status}`);
        }
        if (!res.ok) {
            throw new Error(`WMS GetMap → HTTP ${res.status}: ${res.statusText}`);
        }
        const blob = await res.blob();
        if (signal?.aborted) {
            const e = new Error('aborted');
            e.name = 'AbortError';
            throw e;
        }
        const blobUrl = URL.createObjectURL(blob);
        const prevBlobUrl = this._lastBlobUrl;
        this._lastBlobUrl = blobUrl;
        if (prevBlobUrl) {
            try {
                URL.revokeObjectURL(prevBlobUrl);
            } catch {}
        }
        return new Promise((resolve, reject) => {
            const img = new Image();
            const onAbort = () => {
                const e = new Error('aborted');
                e.name = 'AbortError';
                reject(e);
            };
            if (signal) {
                if (signal.aborted) return onAbort();
                signal.addEventListener('abort', onAbort, { once: true });
            }
            img.onload = () => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve(img);
            };
            img.onerror = () => {
                if (signal) signal.removeEventListener('abort', onAbort);
                reject(new Error(`image decode failed for ${url}`));
            };
            img.src = blobUrl;
        });
    }

    /**
     * Apply a loaded image or pre-built texture to both planar + spherical
     * materials. Disposes the previous texture (unless it's the placeholder).
     * @param {HTMLImageElement|THREE.Texture} imgOrTexture
     */
    _applyImageTexture(imgOrTexture) {
        let texture;
        if (imgOrTexture instanceof THREE.Texture) {
            texture = imgOrTexture;
        } else {
            texture = new THREE.Texture(imgOrTexture);
            texture.minFilter = THREE.LinearFilter;
            texture.magFilter = THREE.LinearFilter;
            texture.wrapS = THREE.ClampToEdgeWrapping;
            texture.wrapT = THREE.ClampToEdgeWrapping;
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.needsUpdate = true;
        }

        // Swap the texture on both materials (planar + spherical share the
        // same image content — different geometry). Dispose the previous
        // non-placeholder texture to free GPU memory.
        const prevPlanar = this.planarMaterial.map;
        const prevSphere = this.sphereMaterial.map;
        this.planarMaterial.map = texture;
        this.sphereMaterial.map = texture;
        this.planarMaterial.needsUpdate = true;
        this.sphereMaterial.needsUpdate = true;
        const keep = [this._placeholderTexture, this._compositeTexture, texture];
        if (prevPlanar && !keep.includes(prevPlanar)) {
            try {
                prevPlanar.dispose();
            } catch {}
        }
        if (prevSphere && prevSphere !== prevPlanar && !keep.includes(prevSphere)) {
            try {
                prevSphere.dispose();
            } catch {}
        }
        this.onDrawn?.();
    }

    // ─── Tile mode methods ───────────────────────────────────────────

    /**
     * Compute the zoom level from the viewport's longitude range.
     * At zoom z, each tile covers 360/2^z degrees of longitude.
     *
     * Includes hysteresis: single-level changes are resisted unless the
     * raw value is firmly past the integer boundary (±0.4). This prevents
     * zoom oscillation from small lonRange fluctuations during DEM render
     * timing or planeSize changes — each oscillation would trigger a
     * re-composite with different tiles → visible flicker.
     * @private
     */
    _tileZoom(lonRange) {
        if (lonRange <= 0) return TILE_MIN_ZOOM;
        // The level whose tiles fill the canvas over the box (+3 on a 2048
        // canvas, +4 on a draped layer's 4096: one level finer than the
        // terrain's on its 2048 plane, Kaveh 2026-11-13)
        const raw = Math.log2(360 / lonRange) + Math.log2(this.canvasSize / TILE_SIZE_PX);
        const z = Math.floor(raw);
        const clamped = Math.max(TILE_MIN_ZOOM, Math.min(this.maxZoom, z));

        if (this._lastTileZoom !== undefined && clamped !== this._lastTileZoom) {
            const delta = clamped - this._lastTileZoom;
            if (Math.abs(delta) === 1) {
                const frac = raw - z;
                // Going up: accept only if fractional ≥ 0.4 (well past boundary)
                if (delta > 0 && frac < 0.4) return this._lastTileZoom;
                // Going down: accept only if fractional ≤ 0.6 (well past boundary)
                if (delta < 0 && frac > 0.6) return this._lastTileZoom;
            }
        }
        return clamped;
    }

    /**
     * The tiles' level for a box `lonRange` wide: Data Resolution's level as
     * far as the canvas holds it (a finer one would only shrink into the same
     * pixels: Kaveh 2026-11-13, "nothing seems to happen" past it), else Auto
     * (_tileZoom).
     * @param {number} lonRange - Degrees
     * @returns {number}
     * @private
     */
    _levelFor(lonRange) {
        if (this._userZoom == null) return this._tileZoom(lonRange);
        const held = Math.floor(Math.log2(360 / lonRange) + Math.log2(this.canvasSize / TILE_SIZE_PX));
        return Math.max(TILE_MIN_ZOOM, Math.min(this.maxZoom, this._userZoom, held));
    }

    /**
     * Return the list of tile {z, x, y, bbox} covering the given geographic
     * bounds at the given zoom level. Uses a simple equirectangular grid:
     * 2^z tiles in longitude, 2^(z-1) in latitude (except z=0 → 1×1).
     * @private
     */
    _tilesForBounds(z, west, east, south, north) {
        const nX = 1 << z; // 2^z tiles in lon
        const nY = Math.max(1, nX >> 1); // 2^(z-1) tiles in lat
        const tileDegLon = 360 / nX;
        const tileDegLat = 180 / nY;

        const x0 = Math.max(0, Math.floor((west + 180) / tileDegLon));
        const x1 = Math.min(nX - 1, Math.floor((east + 180 - 0.0001) / tileDegLon));
        const y0 = Math.max(0, Math.floor((90 - north) / tileDegLat));
        const y1 = Math.min(nY - 1, Math.floor((90 - south - 0.0001) / tileDegLat));

        const tiles = [];
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                tiles.push({
                    z,
                    x,
                    y,
                    bbox: {
                        west: -180 + x * tileDegLon,
                        east: -180 + (x + 1) * tileDegLon,
                        south: 90 - (y + 1) * tileDegLat,
                        north: 90 - y * tileDegLat,
                    },
                });
            }
        }
        return tiles;
    }

    /** Cache key for a tile: its place, style, time and depth. @private */
    _tileKey(z, x, y) {
        return `${z}:${x}:${y}:${this.activeStyle}:${this.activeTime}:${this.activeElevation}`;
    }

    /**
     * Enumerate tiles for a clip result, handling dateline _parts.
     * Returns a single deduplicated tile array covering all parts.
     * @private
     */
    _tilesForClip(z, clip) {
        if (!clip._parts) {
            return this._tilesForBounds(z, clip.west, clip.east, clip.south, clip.north);
        }
        // Dateline: enumerate tiles for both halves, deduplicate by x/y
        const seen = new Set();
        const tiles = [];
        for (const part of clip._parts) {
            for (const t of this._tilesForBounds(z, part.west, part.east, part.south, part.north)) {
                const id = `${t.x}:${t.y}`;
                if (seen.has(id)) continue;
                seen.add(id);
                tiles.push(t);
            }
        }
        return tiles;
    }

    /**
     * Clip bounds with latitude-wrap support.  When `wrapLatitude` is
     * false or bounds are within [-90,90], delegates directly to
     * `_clipBBox`.  Otherwise splits the continuous lat range at ±90°
     * boundaries into canonical [-90,90] parts, clips each through
     * `_clipBBox`, and returns a combined result with `_parts` for
     * deduped tile enumeration via `_tilesForClip`.
     * @private
     */
    _clipWithLatWrap(west, east, south, north) {
        if (!this.wrapLatitude || (south >= -90 && north <= 90)) {
            return _clipBBox(this.bbox, west, east, south, north);
        }

        // Span ≥ 180° covers the full canonical latitude range.
        if (north - south >= 180) {
            return _clipBBox(this.bbox, west, east, -90, 90);
        }

        // Split continuous lat at each 90+180*k boundary into
        // canonical [-90,90] segments.
        const canonParts = [];
        let pos = south;
        while (pos < north) {
            // Next boundary strictly above pos (floor+1 avoids
            // stall when pos lands exactly on a boundary).
            const k = Math.floor((pos - 90) / 180) + 1;
            const boundary = 90 + k * 180;
            const segEnd = Math.min(north, boundary);
            if (segEnd > pos + 1e-10) {
                const segIdx = Math.floor((pos + 90 + 1e-10) / 180);
                const offset = segIdx * 180;
                const cS = Math.max(-90, pos - offset);
                const cN = Math.min(90, segEnd - offset);
                if (cN > cS + 1e-10) {
                    canonParts.push({ south: cS, north: cN });
                }
            }
            pos = boundary;
        }
        if (canonParts.length === 0) return null;

        // Clip each canonical part and collect all sub-parts.
        const allParts = [];
        let firstClip = null;
        for (const cp of canonParts) {
            const clip = _clipBBox(this.bbox, west, east, cp.south, cp.north);
            if (!clip) continue;
            if (!firstClip) firstClip = clip;
            if (clip._parts) {
                for (const p of clip._parts) allParts.push(p);
            } else {
                allParts.push({ west: clip.west, east: clip.east,
                    south: clip.south, north: clip.north });
            }
        }
        if (allParts.length === 0) return null;
        if (allParts.length === 1 && !firstClip._totalLonSpan) {
            return allParts[0];
        }
        return {
            west: allParts[0].west,
            east: allParts[0].east,
            south: allParts[0].south,
            north: allParts[0].north,
            _parts: allParts,
            _totalLonSpan: firstClip._totalLonSpan ||
                (firstClip.east - firstClip.west),
        };
    }

    /**
     * Draw a tile image at every periodic copy (360° X, 180° Y when
     * wrapLatitude) that intersects the canvas.  Returns the number
     * of draw calls issued.
     * @private
     */
    _drawTileCopies(ctx, img, srcRect, bbox, canvasW, canvasLMin, range, cw, ch) {
        const spanX = bbox.east - bbox.west;
        const spanY = bbox.north - bbox.south;
        const canvasE = canvasW + range;
        const canvasLMax = canvasLMin + range;   // square canvas

        // Find leftmost X copy whose east edge enters the canvas
        let x0 = bbox.west;
        while (x0 + spanX <= canvasW) x0 += 360;
        while (x0 - 360 + spanX > canvasW) x0 -= 360;

        // Find bottommost Y copy whose north edge enters the canvas
        let y0 = bbox.south;
        if (this.wrapLatitude) {
            while (y0 + spanY <= canvasLMin) y0 += 180;
            while (y0 - 180 + spanY > canvasLMin) y0 -= 180;
        }

        let n = 0;
        for (let tw = x0; tw < canvasE; tw += 360) {
            const te = tw + spanX;
            const yStep = this.wrapLatitude ? 180 : Infinity;
            for (let ts = y0; ts < canvasLMax; ts += yStep) {
                const tn = ts + spanY;
                const tx0 = Math.round(((tw - canvasW) / range) * cw);
                const tx1 = Math.round(((te - canvasW) / range) * cw);
                const ty0 = Math.round(((tn - canvasLMin) / range) * ch);
                const ty1 = Math.round(((ts - canvasLMin) / range) * ch);
                const dw = tx1 - tx0;
                const dh = ty0 - ty1;
                if (dw <= 0 || dh <= 0) { if (!this.wrapLatitude) break; continue; }
                ctx.save();
                ctx.translate(tx0, ty0);
                ctx.scale(1, -1);
                if (srcRect) {
                    ctx.drawImage(img, srcRect.sx, srcRect.sy,
                        srcRect.sw, srcRect.sh, 0, 0, dw, dh);
                } else {
                    ctx.drawImage(img, 0, 0, dw, dh);
                }
                ctx.restore();
                n++;
                if (!this.wrapLatitude) break;
            }
        }
        return n;
    }

    /** Abort all in-flight tile fetches. Pending slots are freed by
     *  each worker's finally block after the abort signal settles. @private */
    _abortTileFetches() {
        if (this._tileAbort) {
            try { this._tileAbort.abort(); } catch {}
            this._tileAbort = null;
        }
    }

    /**
     * Visible-first, centre-near priority score for a tile.  Tiles
     * overlapping the live view score lower (fetched first); margin
     * tiles score 1e9+.  Used by _fetchMissingTiles for initial sort
     * and by _runTileLoad's finally block for requeued A-B-A work.
     * @private
     */
    _tilePriorityScore(t) {
        const sb = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) ||
            this._fetchQueueBounds;
        if (!sb) return 0;
        const centLon = (sb.west + sb.east) / 2;
        const centLat = (sb.south + sb.north) / 2;
        let tw = t.bbox.west, te = t.bbox.east;
        while (te <= sb.west) { tw += 360; te += 360; }
        while (tw >= sb.east) { tw -= 360; te -= 360; }
        // Y: shift canonical tile lat to nearest periodic copy of
        // the live bounds so wrapped tiles score correctly.
        let ts_ = t.bbox.south, tn_ = t.bbox.north;
        if (this.wrapLatitude) {
            while (tn_ <= centLat - 90) { ts_ += 180; tn_ += 180; }
            while (ts_ > centLat + 90) { ts_ -= 180; tn_ -= 180; }
        }
        const vis = tw < sb.east && te > sb.west &&
                    ts_ < sb.north && tn_ > sb.south;
        const dx = (tw + te) / 2 - centLon;
        const dy = (ts_ + tn_) / 2 - centLat;
        return vis ? dx * dx + dy * dy : 1e9 + dx * dx + dy * dy;
    }

    /**
     * Single renderer-owned pump: start tile loads for available
     * concurrency slots from the existing _fetchQueue.  Called on
     * scheduling (from _fetchMissingTiles) and on every request
     * settlement (from _runTileLoad's finally block).  No polling
     * loops — released slots immediately serve current demand.
     * @private
     */
    _pumpQueue() {
        if (this._disposed) return;
        if (!this._tileAbort || this._tileAbort.signal.aborted) {
            this._tileAbort = new AbortController();
        }
        while (this._fetchQueue.length > 0 && this._tilePending.size < TILE_CONCURRENCY) {
            const tile = this._fetchQueue.shift();
            if (!tile) break;
            const key = this._tileKey(tile.z, tile.x, tile.y);
            if (this._tileCache.has(key) || this._tilePending.has(key)) continue;
            if (!this._wanted(tile, key)) continue;
            this._tilePending.add(key);
            this._runTileLoad(key, tile);
        }
    }

    /**
     * Execute a single tile load.  On settlement (success, failure or
     * abort) the pending slot is freed and _pumpQueue is called so the
     * next queued item starts immediately.  Aborted keys that settle
     * without cached data are re-queued for the current zoom (A-B-A
     * eligibility).  Fire-and-forget — callers do not await.
     * @private
     */
    async _runTileLoad(key, tile) {
        const signal = this._tileAbort?.signal;
        try {
            let img;
            if (this.tileGrid) {
                img = await this._loadGridTile(tile);
            } else {
                const url = this.tileUrl
                    ? this.tileUrl(tile.z, tile.x, tile.y)
                    : this._buildGetMapUrl(tile.bbox, TILE_SIZE_PX, TILE_SIZE_PX);
                if (!url) return;
                img = await this._loadImage(url, signal);
            }
            if (this._disposed) return;
            if (signal?.aborted) return;
            this._tileCache.set(key, img);
            this._failedTiles.delete(key);
            this._evictTileCache();
            // Per tile: to the terrain's atlas while the drape still wants it (else kept here for later)
            if (this._tilesToTerrain()) {
                if (this._lastDemandKeys?.has(key)) this.onTileArrived?.(tile, img);
                return;
            }
            // Re-composite with LIVE bounds if still at this zoom.
            if (tile.z === this._lastTileZoom && this._onGlobe()) {
                // The globe image again, arrivals gathered
                this._globeRedrawTimer ??= setTimeout(() => {
                    this._globeRedrawTimer = null;
                    if (this._onGlobe()) this._compositeGlobe();
                }, GLOBE_REDRAW_MS);
            } else if (tile.z === this._lastTileZoom) {
                const liveBounds = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) || this._fetchQueueBounds;
                if (liveBounds) {
                    const liveClips = this._clipWithLatWrap(liveBounds.west, liveBounds.east, liveBounds.south, liveBounds.north);
                    if (liveClips) {
                        const liveTiles = this._tilesForClip(tile.z, liveClips);
                        this._compositeTiles(liveTiles, liveBounds);
                    }
                }
            }
        } catch (err) {
            if (err?.name === 'AbortError') return; // handled in finally
            // Do not resurrect failure state after disposal or on an
            // aborted signal from a changed style/time context.
            if (this._disposed || signal?.aborted) return;
            const prev = this._failedTiles.get(key) || { count: 0 };
            prev.count = Math.min(prev.count + 1, TILE_MAX_FAILURES);
            prev.nextRetry = Date.now() + Math.min(
                TILE_RETRY_BASE_MS * Math.pow(2, prev.count - 1),
                TILE_RETRY_MAX_MS
            );
            this._failedTiles.set(key, prev);
            if (this._failedTiles.size > TILE_MAX_CACHE) {
                const it = this._failedTiles.keys();
                this._failedTiles.delete(it.next().value);
            }
            this._scheduleRecovery();
            log.warn(`WMS tile fetch failed (${key}, attempt ${prev.count}): ${err?.message || err}`);
        } finally {
            this._tilePending.delete(key);
            // A-B-A: re-queue if this key settled without cached data,
            // the current zoom still matches, and the latest demand from
            // _fetchMissingTiles still requests this exact source key.
            // This prevents stale pan-away tiles from re-entering the
            // queue while preserving returned-to-zoom eligibility.
            if (!this._tileCache.has(key) && this._wanted(tile, key) && !this._disposed &&
                this._lastDemandKeys?.has(key)) {
                const fail = this._failedTiles.get(key);
                if (!fail || Date.now() >= fail.nextRetry) {
                    // Dedup: don't push if already queued
                    if (!this._fetchQueue.some(q => this._tileKey(q.z, q.x, q.y) === key)) {
                        this._fetchQueue.push(tile);
                        // Re-sort so requeued visible work precedes margin
                        this._fetchQueue.sort((a, b) =>
                            this._tilePriorityScore(a) - this._tilePriorityScore(b));
                    }
                }
            }
            this._pumpQueue();
        }
    }

    /**
     * An overlay tile cut from the tile set it keeps (tileGrid): the set's tiles under it, at the coarsest level
     * as fine as its pixels, drawn on a canvas of its size. Its own fetch is never aborted (others may share its
     * tiles); _runTileLoad drops it if the view moved on. @private
     */
    async _loadGridTile(tile) {
        const pieces = gridPieces(this.tileGrid, tile.bbox, TILE_SIZE_PX, TILE_SIZE_PX);
        const images = await Promise.all(pieces.map((p) => this._gridSource(p.level, p.row, p.col)));
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE_PX;
        canvas.height = TILE_SIZE_PX;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        pieces.forEach((p, i) => ctx.drawImage(images[i], p.x, p.y, p.w, p.h));
        return canvas;
    }

    /** One tile of the kept set, loaded once for the overlay tiles that share it (the last few kept). @private */
    _gridSource(level, row, col) {
        const key = `${level}/${row}/${col}`;
        let image = this._gridCache.get(key);
        if (image) {
            // The latest used last out
            this._gridCache.delete(key);
            this._gridCache.set(key, image);
            return image;
        }
        image = this._loadImage(this.tileGrid.url(level, row, col)).catch((err) => {
            this._gridCache.delete(key);
            throw err;
        });
        this._gridCache.set(key, image);
        if (this._gridCache.size > GRID_SOURCE_CACHE) this._gridCache.delete(this._gridCache.keys().next().value);
        return image;
    }

    /** A tile its own pyramid does not have (tileExists): nothing there to draw or fetch. @private */
    _knownEmpty(tile) {
        return !!this.tileExists && !this.tileExists(tile.z, tile.x, tile.y);
    }

    /** A composite's ground before its tiles: black, or clear for a transparent layer. @private */
    _ground(ctx, w, h) {
        if (this.transparent) {
            ctx.clearRect(0, 0, w, h);
        } else {
            ctx.fillStyle = '#000000';
            ctx.fillRect(0, 0, w, h);
        }
    }

    /** Where tiles are wanted: the globe image's box on the globe, else the terrain's plane (draped). @private */
    _demandBounds() {
        return this._onGlobe() ? this._globeBox : this._getDrapeGeoBounds?.() || null;
    }

    /**
     * Schedule a recovery wakeup for the earliest cooling-down tile
     * in the current view.  Uses live drape bounds where available;
     * falls back to actual _vp for independent tiled WMS callers.
     * Re-schedules itself if further tiles are still cooling.
     * @private
     */
    _scheduleRecovery() {
        if (this._disposed) return;

        // Determine current regional demand to scope wakeups.
        let demandKeys;
        if (this._tilesToTerrain()) {
            // Per tile: what the drape asked for last
            demandKeys = this._lastDemandKeys;
            if (!demandKeys?.size) return;
        } else {
            const rb = this._demandBounds();
            const vp = this._vp;
            let rc;
            if (rb) {
                rc = this._clipWithLatWrap(rb.west, rb.east, rb.south, rb.north);
            } else if (vp) {
                rc = _clipBBox(this.bbox, vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
            }
            const rz = this._lastTileZoom;
            if (!rc || rz == null) return;

            // Build the set of current-view tile keys so we only schedule
            // recovery for tiles that are actually in the visible demand.
            const demandTiles = this._tilesForClip(rz, rc);
            demandKeys = new Set(demandTiles.map(
                t => this._tileKey(t.z, t.x, t.y)
            ));
        }

        // Find earliest retry across current-demand failures only.
        let earliest = Infinity;
        const now = Date.now();
        for (const [key, fail] of this._failedTiles) {
            if (!demandKeys.has(key)) continue;
            if (fail.nextRetry > now && fail.nextRetry < earliest) {
                earliest = fail.nextRetry;
            }
        }
        if (earliest === Infinity) return;

        // Permit a newly failed tile to advance an existing later timer.
        if (this._recoveryTimer) {
            if (this._recoveryTarget != null && earliest >= this._recoveryTarget) return;
            clearTimeout(this._recoveryTimer);
            this._recoveryTimer = null;
        }
        this._recoveryTarget = earliest;

        this._recoveryTimer = setTimeout(() => {
            this._recoveryTimer = null;
            this._recoveryTarget = null;
            if (this._disposed) return;
            // Per tile: the drape asks for its tiles again (the cooled ones among them)
            if (this._tilesToTerrain()) {
                this.onTilesWanted?.();
                return;
            }
            // Re-derive regional demand at fire time (view may have moved).
            const rb2 = this._demandBounds();
            const vp2 = this._vp;
            let rc2;
            if (rb2) {
                rc2 = this._clipWithLatWrap(rb2.west, rb2.east, rb2.south, rb2.north);
            } else if (vp2) {
                rc2 = _clipBBox(this.bbox, vp2.lonMin, vp2.lonMax, vp2.latMin, vp2.latMax);
            }
            if (!rc2) return;
            const rz2 = this._lastTileZoom;
            if (rz2 == null) return;
            const rt = this._tilesForClip(rz2, rc2);
            if (rt.length > 0) {
                const bounds = rb2 || { west: vp2.lonMin, east: vp2.lonMax,
                    south: vp2.latMin, north: vp2.latMax };
                this._fetchMissingTiles(rz2, rt, bounds);
            }
            // Re-schedule if more tiles are still cooling
            this._scheduleRecovery();
        }, Math.max(0, earliest - now));
    }

    /**
     * Tiled refresh — mirrors GEBCO's tile streaming policy:
     *
     *   1. IMMEDIATE: re-composite from tile cache (no fetch, no flicker).
     *      Runs on every viewport change — tiles "stick" to the displacement.
     *
     *   2. SETTLE: after 500ms of no viewport changes, fetch missing edge
     *      tiles. In-flight fetches are NEVER aborted by pan — only by zoom
     *      level change. Each tile caches permanently and incrementally
     *      updates the composite as it arrives.
     *
     * @private
     */
    async _refreshTiled() {
        const vp = this._vp;
        const clip = _clipBBox(this.bbox, vp.lonMin, vp.lonMax, vp.latMin, vp.latMax);
        if (!clip) return;

        const lonRange = clip._totalLonSpan || (clip.east - clip.west);
        if (lonRange <= 0) return;

        const z = this._levelFor(lonRange);

        if (this._lastTileZoom !== undefined && this._lastTileZoom !== z) {
            if (this._tileAbort) {
                try {
                    this._tileAbort.abort();
                } catch {}
            }
            // Do NOT clear _tilePending here — in-flight loads retain their
            // pending slot until their finally block settles, keeping the
            // physical request count bounded at TILE_CONCURRENCY.
            this._tileAbort = null;
        }
        this._lastTileZoom = z;

        const tiles = this._tilesForClip(z, clip);
        if (tiles.length === 0) return;

        // Composite bounds: read LIVE from the DEM's current state
        // (the DEM re-renders at 150ms after a zoom but the WMS
        // settles at 500ms). The getter uses _renderedZoom so the
        // overlay matches the DEM's actually-displayed coverage.
        const compositeBounds = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) || {
            west: vp.lonMin,
            east: vp.lonMax,
            south: vp.latMin,
            north: vp.latMax,
        };

        // STEP 1 — IMMEDIATE COMPOSITE: LOD ancestor tiles fill in at the
        // correct positions (blurry but complete). As new tiles arrive,
        // progressive re-composites sharpen the overlay.
        this._compositeTiles(tiles, compositeBounds);

        // STEP 2 — FETCH: start background fetches for missing tiles.
        // Tile arrivals trigger immediate re-composite with live DEM bounds.
        clearTimeout(this._tileFetchTimer);
        this._fetchMissingTiles(z, tiles, compositeBounds);
    }

    /**
     * Fetch tiles that aren't in the cache. Each arrival triggers an
     * immediate re-composite with LIVE DEM bounds — no debounce, no
     * generation counter. Stale-zoom arrivals are ignored via a simple
     * zoom-match check (`z === this._lastTileZoom`).
     * @private
     */
    async _fetchMissingTiles(z, tiles, compositeBounds) {
        // A picture in memory has no tiles to fetch: its composite draws it whole
        if (this._disposed || this.picture) return;

        // Record latest demand bounds and source keys before any early
        // return — pending completions on independent tiled callers
        // need current fallback bounds and A-B-A requeue eligibility.
        this._fetchQueueBounds = compositeBounds;
        this._fetchQueueZoom = z;
        this._lastDemandKeys = new Set(
            tiles.map(t => this._tileKey(t.z, t.x, t.y))
        );

        // Reuse existing abort controller for same-zoom calls so overlapping
        // settle/initial batches share one signal.  Only refreshFromDEM aborts
        // on zoom change — not here.  New controller only if none active.
        if (!this._tileAbort || this._tileAbort.signal.aborted) {
            this._tileAbort = new AbortController();
        }

        const now = Date.now();
        const needed = tiles.filter((t) => {
            // A tile its pyramid does not have: known empty, never asked for
            if (this._knownEmpty(t)) return false;
            const key = this._tileKey(t.z, t.x, t.y);
            if (this._tileCache.has(key) || this._tilePending.has(key)) return false;
            // Failed-tile cooldown: skip tiles still in backoff window.
            // After backoff expires the tile is retried (no permanent exclusion);
            // count is capped so backoff stabilises at TILE_RETRY_MAX_MS.
            const fail = this._failedTiles.get(key);
            if (fail && now < fail.nextRetry) return false;
            return true;
        });
        if (needed.length === 0) {
            // All visible tiles cached or cooling down: composite from
            // cache (pan to fully-cached area should show those tiles
            // immediately), then cull stale prefetch/margin work.
            // The globe image was drawn from the cache just before.
            if (!this._onGlobe()) this._compositeTiles(tiles, compositeBounds);
            this._fetchQueue = [];
            // Schedule recovery for any cooling-down tiles in the new
            // demand — a prefetch failure followed by a pan-to-stop
            // must still retry after backoff expires.
            this._scheduleRecovery();
            return;
        }

        // Visible-first, centre-near: prioritise tiles overlapping the
        // live view, then sort by squared distance from view centre.
        needed.sort((a, b) => this._tilePriorityScore(a) - this._tilePriorityScore(b));

        // Single owned work queue: replace any prior deferred work with
        // the latest-view tiles.  _pumpQueue pulls from this queue and
        // starts individual loads; each load's settlement pumps again.
        this._fetchQueue = needed.slice();
        this._pumpQueue();
        // Schedule recovery for any cooling-down tiles in the current
        // demand alongside the fresh work — a stopped view can contain
        // both fresh missing tiles and a cooling prefetched failure.
        this._scheduleRecovery();
    }

    /**
     * Draw all cached tiles onto the composite canvas and upload as texture.
     * Uses a persistent CanvasTexture to avoid GPU alloc/dealloc churn —
     * the same texture object is reused across composites, with only
     * `needsUpdate` triggering a re-upload.
     *
     * Quality gate: if nothing was drawn (all tiles missing) and an overlay
     * is already active, skip the update — the old overlay (slightly stale)
     * is better than a black flash from an empty canvas.
     * @private
     */
    _compositeTiles(tiles, vpBounds) {
        if (this._disposed) return;
        const lonRange = vpBounds.east - vpBounds.west;
        const latRange = vpBounds.north - vpBounds.south;
        if (lonRange <= 0 || latRange <= 0) return;

        // Canvas is ALWAYS SQUARE — same as the DEM PlaneGeometry. Both
        // axes span `lonRange` degrees (the DEM's square mosaic convention).
        // Latitude data occupies the center band; top/bottom are empty.
        const latCenter = (vpBounds.north + vpBounds.south) / 2;
        let canvasWest = vpBounds.west;
        let canvasLatMin = latCenter - lonRange / 2;
        const cw = this.canvasSize;

        // continuousTravel: snap canvas origin to the texel geographic grid
        // so tile boundaries always land on integer pixel positions across
        // recomposites.  NASA tiles have power-of-two widths commensurate
        // with this spacing, so integer Math.round placement is seam-free.
        // The published bounds shift by at most half a texel; the TerrainScene
        // callback compensates via overlayPanOffset.
        if (this.continuousTravel) {
            const texelDeg = lonRange / cw;
            canvasWest = Math.round(vpBounds.west / texelDeg) * texelDeg;
            canvasLatMin = Math.round(canvasLatMin / texelDeg) * texelDeg;
        }
        const ch = cw;
        if (!this._tileCanvas || this._tileCanvas.width !== cw || this._tileCanvas.height !== ch) {
            this._tileCanvas = document.createElement('canvas');
            this._tileCanvas.width = cw;
            this._tileCanvas.height = ch;
            this._tileCtx = this._tileCanvas.getContext('2d');
            // Canvas changed — invalidate persistent texture
            if (this._compositeTexture) {
                this._compositeTexture.dispose();
                this._compositeTexture = null;
            }
        }
        const ctx = this._tileCtx;

        // Deferred canvas clear: the backing canvas is only filled black
        // when at least one tile is drawable.  This prevents mutating the
        // persistent CanvasTexture's backing image when the quality gate
        // will skip publication — a pending GPU upload would otherwise
        // pick up black pixels instead of the previous valid composite.
        let drawn = 0;
        let empty = 0; // tiles its pyramid knows empty
        let canvasCleared = false;
        // A picture in memory: drawn whole, clear around it, every time (no tiles)
        if (this.picture) {
            drawn = this._drawPicture(ctx, canvasWest, canvasLatMin, lonRange, cw, ch);
            canvasCleared = true;
        }
        for (const tile of this.picture ? [] : tiles) {
            if (this._knownEmpty(tile)) {
                empty++;
                continue;
            }
            const key = this._tileKey(tile.z, tile.x, tile.y);
            let img = this._tileCache.get(key);
            let srcRect = null;

            if (img) {
                // LRU touch: move to end of Map iteration order.
                this._tileCache.delete(key);
                this._tileCache.set(key, img);
            } else {
                // LOD fallback: show a blurry ancestor tile as placeholder
                // (same pattern as GEBCO's _upsampleParentTile).
                const ancestor = this._findCachedAncestor(tile.z, tile.x, tile.y, tile.bbox);
                if (ancestor) {
                    img = ancestor.img;
                    srcRect = ancestor;
                }
            }

            // Draw ancestor/exact tile first (coarser coverage).
            // Multi-copy: draw at every 360° X / 180° Y offset that
            // intersects the canvas (coarse zoom canvases span many periods).
            if (img) {
                if (!canvasCleared) {
                    this._ground(ctx, cw, ch);
                    canvasCleared = true;
                }
                drawn += this._drawTileCopies(
                    ctx, img, srcRect, tile.bbox,
                    canvasWest, canvasLatMin, lonRange, cw, ch);
            }

            // Descendant fallback: draw valid finer cached imagery over
            // the coarser ancestor/placeholder.  When both exist, finer
            // data overwrites coarser — correct paint order.  When no
            // ancestor exists, descendants still fill partial coverage.
            // Exact-tile hit skips this — already at target resolution.
            if (!this._tileCache.has(key)) {
                const descs = this._findCachedDescendants(tile.z, tile.x, tile.y, tile.bbox);
                if (descs.length > 0) {
                    if (!canvasCleared) {
                        this._ground(ctx, cw, ch);
                        canvasCleared = true;
                    }
                    for (const d of descs) {
                        drawn += this._drawTileCopies(
                            ctx, d.img, null, d.bbox,
                            canvasWest, canvasLatMin, lonRange, cw, ch);
                    }
                }
                if (!img) continue;
            }
        }

        // A picture's composite is published even empty: the picture lies elsewhere;
        // so is a view its pyramid knows empty (nothing there: clear)
        const allEmpty = tiles.length > 0 && empty === tiles.length;
        if (drawn === 0 && !this.picture && !allEmpty && !this.isDrapeMode) return;
        if (drawn === 0 && !this.picture && !allEmpty && this._compositeTexture) return;

        // Initial publication (drape mode, no tiles cached yet): canvas was
        // not cleared above because no tiles were drawable. Black is the
        // user's chosen placeholder for missing imagery; clear for a
        // transparent layer.
        if (!canvasCleared) this._ground(ctx, cw, ch);

        // Persistent texture: create once, reuse forever. Only the canvas
        // content changes — `needsUpdate` triggers GPU re-upload without
        // allocating a new texture object (eliminates 16MB alloc/dealloc
        // churn per composite).
        if (!this._compositeTexture) {
            this._compositeTexture = new THREE.CanvasTexture(this._tileCanvas);
            this._compositeTexture.flipY = false;
            this._compositeTexture.minFilter = THREE.LinearFilter;
            this._compositeTexture.magFilter = THREE.LinearFilter;
            this._compositeTexture.colorSpace = THREE.NoColorSpace;
            // Draped, the composite goes to the terrain; the globe segment keeps its own image
            if (!this.isDrapeMode) this._applyImageTexture(this._compositeTexture);
        }
        this._compositeTexture.needsUpdate = true;

        if (tiles.length > 0) {
            this._lastCompositedZoom = tiles[0].z;
            // Record grid key so refreshFromDEM can skip redundant composites
            // during smooth pan (same tile grid, same zoom).
            const t0 = tiles[0],
                tN = tiles[tiles.length - 1];
            this._lastCompositeGridKey = `${t0.z}:${t0.x},${t0.y}-${tN.x},${tN.y}`;
        }

        // Drape callback: push the texture + composite bounds to the DEM
        // shader. The bounds tell the shader where this canvas maps
        // geographically, enabling correct remapping across zoom transitions.
        // Kept for a layer that paints the terrain again later.
        this._compositeBounds = {
            west: canvasWest,
            east: canvasWest + lonRange,
            south: canvasLatMin,
            north: canvasLatMin + lonRange,
        };
        if (this.onTileComposite) {
            this.onTileComposite(this._compositeTexture, this._compositeBounds);
        }
        this.onDrawn?.();
    }

    /**
     * Draw a picture in memory on the composite canvas, rows from the south
     * as tiles go, clear elsewhere; again 360° east and west where the
     * canvas runs past ±180°.
     * @returns {number} Draws made (0: the picture lies outside the canvas)
     * @private
     */
    _drawPicture(ctx, canvasWest, canvasLatMin, range, cw, ch) {
        ctx.clearRect(0, 0, cw, ch);
        ctx.save();
        ctx.translate(0, ch);
        ctx.scale(1, -1);
        let drawn = 0;
        for (const shift of [-360, 0, 360]) {
            const box = {
                west: canvasWest + shift,
                east: canvasWest + range + shift,
                south: canvasLatMin,
                north: canvasLatMin + range,
            };
            if (this.picture.draw(ctx, box, cw, ch)) drawn++;
        }
        ctx.restore();
        return drawn;
    }

    /**
     * LOD fallback: find a cached ancestor tile for a missing tile.
     * Walks up the zoom pyramid (z-1, z-2, ...) looking for a cached
     * parent, grandparent, etc. Returns { img, srcRect } or null.
     * @private
     */
    _findCachedAncestor(z, x, y, tileBbox) {
        for (let pz = z - 1; pz >= TILE_MIN_ZOOM; pz--) {
            const pNX = 1 << pz;
            const pNY = Math.max(1, pNX >> 1);
            const pTileDegLon = 360 / pNX;
            const pTileDegLat = 180 / pNY;
            const px = Math.floor((tileBbox.west + 180) / pTileDegLon);
            const py = Math.floor((90 - tileBbox.north) / pTileDegLat);
            if (px < 0 || px >= pNX || py < 0 || py >= pNY) continue;
            const key = this._tileKey(pz, px, py);
            const img = this._tileCache.get(key);
            if (!img) continue;
            // LRU touch: move to end of Map iteration order.
            this._tileCache.delete(key);
            this._tileCache.set(key, img);
            // Compute the sub-region of the parent image that covers this child.
            const parentBbox = {
                west: -180 + px * pTileDegLon,
                east: -180 + (px + 1) * pTileDegLon,
                south: 90 - (py + 1) * pTileDegLat,
                north: 90 - py * pTileDegLat,
            };
            const imgW = img.naturalWidth || img.width || TILE_SIZE_PX;
            const imgH = img.naturalHeight || img.height || TILE_SIZE_PX;
            const pLonSpan = parentBbox.east - parentBbox.west;
            const pLatSpan = parentBbox.north - parentBbox.south;
            return {
                img,
                sx: ((tileBbox.west - parentBbox.west) / pLonSpan) * imgW,
                sy: ((parentBbox.north - tileBbox.north) / pLatSpan) * imgH,
                sw: ((tileBbox.east - tileBbox.west) / pLonSpan) * imgW,
                sh: ((tileBbox.north - tileBbox.south) / pLatSpan) * imgH,
            };
        }
        return null;
    }

    /**
     * Descendant fallback: scan the bounded existing cache for any finer
     * tile whose geographic bbox overlaps the target tile.  Handles
     * arbitrary zoom jumps (not just z+1/z+2) without exponential
     * enumeration.  Returns an array of { img, bbox, z } sorted by
     * ascending zoom so coarser data is painted first and valid finer
     * data overwrites it — correct paint order.
     *
     * Collects candidates first, then LRU-touches used entries to avoid
     * modifying Map iteration order during the scan.
     * @private
     */
    _findCachedDescendants(z, x, y, tileBbox) {
        const suffix = `:${this.activeStyle}:${this.activeTime}:${this.activeElevation}`;
        const results = [];
        const touchKeys = [];
        for (const [key, img] of this._tileCache) {
            if (!key.endsWith(suffix)) continue;
            const parts = key.split(':');
            const cz = parseInt(parts[0], 10);
            if (isNaN(cz) || cz <= z) continue;
            const cx = parseInt(parts[1], 10);
            const cy = parseInt(parts[2], 10);
            if (isNaN(cx) || isNaN(cy)) continue;
            // Compute this cached tile's geographic bbox
            const numX = 1 << cz;
            const numY = Math.max(1, numX >> 1);
            const tileDegLon = 360 / numX;
            const tileDegLat = 180 / numY;
            const cBbox = {
                west: -180 + cx * tileDegLon,
                east: -180 + (cx + 1) * tileDegLon,
                south: 90 - (cy + 1) * tileDegLat,
                north: 90 - cy * tileDegLat,
            };
            // Check geographic overlap with target tile
            if (cBbox.east <= tileBbox.west || cBbox.west >= tileBbox.east ||
                cBbox.north <= tileBbox.south || cBbox.south >= tileBbox.north) continue;
            results.push({ img, bbox: cBbox, z: cz, key });
            touchKeys.push(key);
        }
        // LRU touch: move used entries to end of Map iteration order
        // after scan completes (avoids modifying Map during iteration).
        for (const k of touchKeys) {
            const img = this._tileCache.get(k);
            if (img) {
                this._tileCache.delete(k);
                this._tileCache.set(k, img);
            }
        }
        // Sort ascending zoom: coarser first, finer overwrites
        results.sort((a, b) => a.z - b.z);
        return results;
    }

    /**
     * Evict oldest tiles when cache exceeds max size. Tiles at zoom 0-3
     * are pinned (never evicted) — they serve as LOD fallback anchors
     * during zoom transitions. Without them, extended exploration evicts
     * all ancestors, and the next zoom transition flashes to black.
     * @private
     */
    _evictTileCache() {
        if (this._tileCache.size <= TILE_MAX_CACHE) return;
        const toRemove = this._tileCache.size - TILE_MAX_CACHE;
        let removed = 0;
        for (const key of this._tileCache.keys()) {
            if (removed >= toRemove) break;
            const z = parseInt(key.split(':')[0], 10);
            if (z <= 3) continue; // pin low-zoom LOD anchors
            this._tileCache.delete(key);
            removed++;
        }
    }

    /**
     * Lock the tile zoom level (Data Resolution). Pass null for auto.
     * @param {number|null} zoom
     */
    setDataResolution(zoom) {
        this._userZoom = zoom;
        // Per tile the drape asks; draped on the globe: at the terrain's globe level, drawn again if it changed
        if (this._perTile) this.onTilesWanted?.();
        else if (this._onGlobe()) this.refreshGlobe();
        else this.forceRefresh();
    }

    setOpacity(opacity) {
        this.opacity = Math.max(0, Math.min(1, Number(opacity) || 0));
        this.planarMaterial.opacity = this.opacity;
        this.sphereMaterial.opacity = this.opacity;
    }

    /**
     * Its own plane and sphere segment recoloured on its layer's ramp (pictureScale.js)
     * @param {number[]|null} rc - [its scale: 0 as drawn, 1 its legend's, 2 its brightness; its slot]
     */
    setRecolour(rc) {
        for (const [, u] of this._recolours) u.pictureRc.value.set(rc?.[0] ?? 0, rc?.[1] ?? 0);
    }

    setStyle(styleName) {
        if (styleName === this.activeStyle) return;
        this.activeStyle = styleName || '';
        // Abort active fetches — late old-style responses must not enter
        // the new style's cache (tile key includes style, but the physical
        // request may complete after the cache clear and re-insert stale data).
        this._abortTileFetches();
        this._tileCache.clear();
        this._failedTiles.clear();
        this.forceRefresh();
    }

    setTime(timeValue) {
        if (timeValue === this.activeTime) return;
        this.activeTime = timeValue || '';
        this._abortTileFetches();
        this._tileCache.clear();
        this._failedTiles.clear();
        this.forceRefresh();
    }

    setElevation(elevValue) {
        if (elevValue === this.activeElevation) return;
        this.activeElevation = elevValue || '';
        this._abortTileFetches();
        this._tileCache.clear();
        this._failedTiles.clear();
        this.forceRefresh();
    }

    setProjection(projection) {
        const wasOnGlobe = this._onGlobe();
        this.projection = projection === 'spherical' ? 'spherical' : 'planar';
        this.planarMesh.visible = this.projection === 'planar' && this._datasetVisible;
        this.sphereMesh.visible = this.projection === 'spherical' && this._datasetVisible;
        // Draped: the tiles one projection asked for are not the other's (per tile the drape's next ask says which
        // it still wants: the world's at level 5 are both's)
        if (wasOnGlobe !== this._onGlobe() && !this._perTile) {
            this._abortTileFetches();
            clearTimeout(this._driftFlushTimer);
            clearTimeout(this._globeRedrawTimer);
            this._globeRedrawTimer = null;
        }
    }

    setVisible(visible) {
        this._datasetVisible = !!visible;
        // setProjection updates both meshes against current projection + visibility.
        this.setProjection(this.projection);
    }

    dispose() {
        this._disposed = true;
        if (this._refreshTimer) {
            clearTimeout(this._refreshTimer);
            this._refreshTimer = null;
        }
        if (this._driftFlushTimer) {
            clearTimeout(this._driftFlushTimer);
            this._driftFlushTimer = null;
        }
        if (this._tileFetchTimer) {
            clearTimeout(this._tileFetchTimer);
            this._tileFetchTimer = null;
        }
        if (this._recoveryTimer) {
            clearTimeout(this._recoveryTimer);
            this._recoveryTimer = null;
            this._recoveryTarget = null;
        }
        clearTimeout(this._globeRedrawTimer);
        this._globeRedrawTimer = null;
        if (this._abortController) {
            try {
                this._abortController.abort();
            } catch {}
            this._abortController = null;
        }
        if (this._tileAbort) {
            try {
                this._tileAbort.abort();
            } catch {}
            this._tileAbort = null;
        }
        this._tileCache.clear();
        this._tilePending.clear();
        this._failedTiles.clear();
        this._fetchQueue = [];
        this._fetchQueueBounds = null;
        this._lastDemandKeys = null;
        if (this._compositeTexture) {
            try {
                this._compositeTexture.dispose();
            } catch {}
            this._compositeTexture = null;
        }
        this._tileCanvas = null;
        this._tileCtx = null;
        this._globeTexture?.dispose();
        this._globeTexture = null;
        this._globeCanvas = null;
        if (this.planarMesh) this.scene.remove(this.planarMesh);
        if (this.sphereMesh) this.scene.remove(this.sphereMesh);
        const disposeMap = (mat) => {
            if (mat?.map && mat.map !== this._placeholderTexture) {
                try {
                    mat.map.dispose();
                } catch {}
            }
            mat?.dispose?.();
        };
        disposeMap(this.planarMaterial);
        disposeMap(this.sphereMaterial);
        this.planarGeometry?.dispose?.();
        this.sphereGeometry?.dispose?.();
        // Intentionally leaving placeholderTexture for potential reuse if
        // a new WMS overlay is created in the same session — but it'll be
        // GC'd anyway once refs drop. Explicit dispose for cleanliness.
        this._placeholderTexture?.dispose?.();
        this._placeholderTexture = null;
        if (this._lastBlobUrl) {
            try {
                URL.revokeObjectURL(this._lastBlobUrl);
            } catch {}
            this._lastBlobUrl = null;
        }
        log.info(`WMSOverlayRenderer disposed for ${this.layerName}`);
    }
}

export default WMSOverlayRenderer;
