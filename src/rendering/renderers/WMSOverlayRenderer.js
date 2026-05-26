/**
 * WMSOverlayRenderer.js — OGC WMS raster overlay.
 *
 * WMS is a raster service: each refresh fetches one PNG/JPEG image from
 * GetMap and uploads it as a THREE.Texture onto a plane (planar projection)
 * or sphere segment (spherical projection) covering the layer's BBox. No
 * numeric data — colour is baked by the remote server.
 *
 * Viewport-reactive: `setViewport(scaleX, scaleZ, lonMin, lonMax, latMin, latMax)`
 * is called from LayerSync on every viewport change. The renderer:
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
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { eventBus } from '../../utils/EventBus.js';
import { credentialManager } from '../../utils/CredentialManager.js';

const log = createLogger('WMSOverlayRenderer');

// Planar Y-slot — just above GEBCO plane (~0.251) and above S-102 (0.253),
// below S-104 (0.254). Sea-level datum is Y=0; 0.255 sits well clear of
// the volume top and provides a dedicated slot for raster overlays.
const DEFAULT_Y_SLOT = 0.255;

// Sphere radius for WMS overlays — matches GEBCO's 1.005 baseline plus a
// small positive offset so raster overlays sit flush above the DEM globe.
const WMS_SPHERE_R = 1.006;
const DEG_TO_RAD = Math.PI / 180;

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
const TILE_MAX_CACHE = 1024; // covers ~4 full zoom levels
const TILE_CONCURRENCY = 4; // parallel GetMap fetches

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
 * Intersect a layer's native BBox with the current viewport BBox. Returns
 * null when the two don't overlap.
 * @private
 */
function _clipBBox(layerBBox, vpLonMin, vpLonMax, vpLatMin, vpLatMax) {
    const west = Math.max(layerBBox.west, vpLonMin);
    const east = Math.min(layerBBox.east, vpLonMax);
    const south = Math.max(layerBBox.south, vpLatMin);
    const north = Math.min(layerBBox.north, vpLatMax);
    if (east <= west || north <= south) return null;
    return { west, east, south, north };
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
     * @param {number} [options.opacity=0.85]
     * @param {number} [options.yPosition=DEFAULT_Y_SLOT]
     * @param {string} [options.projection='planar'] — 'planar' | 'spherical'
     * @param {{serviceId: string} | null} [options.authContext] — when set,
     *     GetMap fetches are authenticated via `credentialManager` lookup of
     *     the named service (Basic auth, HTTP Authorization header). An
     *     Image element cannot carry auth headers, so this flips the load
     *     path to fetch()+Blob URL. No-auth datasets keep the legacy
     *     Image path (preserves CORS posture for anonymous public layers).
     */
    constructor(scene, options = {}) {
        this.scene = scene;
        this.serverUrl = options.serverUrl || '';
        this.layerName = options.layerName || '';
        this.version = options.version || '1.3.0';
        this.bbox = options.bbox || { west: -180, east: 180, south: -90, north: 90 };
        this.formats = options.formats || [];
        this.format = _pickImageFormat(this.formats);

        this.activeStyle = options.activeStyle || '';
        this.activeTime = options.activeTime || '';
        this.activeElevation = options.activeElevation || '';
        this.opacity = Number.isFinite(options.opacity) ? options.opacity : 0.85;
        this.yPosition = Number.isFinite(options.yPosition) ? options.yPosition : DEFAULT_Y_SLOT;
        this.projection = options.projection === 'spherical' ? 'spherical' : 'planar';
        this.authContext = options.authContext && options.authContext.serviceId ? options.authContext : null;
        // Callback for drape-on-terrain mode: called with the CanvasTexture
        // after each tile composite so the DEM shader can use it as an overlay.
        this.onTileComposite = null;
        // Drape mode: when true, setViewport() only stores _vp without
        // scheduling its own refresh timer. The DEM render pipeline drives
        // compositing via refreshFromDEM() — guaranteed sync, no timer gap.
        this.isDrapeMode = false;
        // Track the last blob URL so we can revoke it when a new image
        // replaces it (prevents leaks across repeated GetMap refreshes).
        this._lastBlobUrl = null;

        // Tile mode: when enabled, splits the viewport into a geographic
        // tile grid, caches individual tiles, and only fetches missing ones
        // on pan/zoom. Much faster for repeated panning.
        this.tileMode = !!options.tileMode;
        this._tileCache = new Map(); // key → Image
        this._tileCanvas = null; // offscreen composite canvas
        this._tileCtx = null;
        this._tilePending = new Set(); // keys currently being fetched
        this._tileAbort = null; // AbortController for tile batch
        this._userZoom = null; // locked zoom level (null = auto)

        // Viewport state driven by LayerSync (updated via setViewport()).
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
            side: THREE.DoubleSide,
        });
        this.sphereMesh = new THREE.Mesh(this.sphereGeometry, this.sphereMaterial);
        this.sphereMesh.frustumCulled = false;
        this.sphereMesh.name = `wms-overlay-sphere:${this.layerName}`;
        this.sphereMesh.visible = this.projection === 'spherical';

        this.scene.add(this.planarMesh);
        this.scene.add(this.sphereMesh);

        // Dataset-level visibility — driven by the Outliner eye toggle via
        // prism-app.html's VISIBILITY_CHANGED handler.
        this._datasetVisible = true;

        log.info(`WMSOverlayRenderer created for ${this.layerName} (${this.version})`);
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
     * Accept the current viewport extent + mesh scale from LayerSync. Clips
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
        if (!this._datasetVisible || !this.tileMode || !this._vp) return;

        if (this._refreshTimer) {
            clearTimeout(this._refreshTimer);
            this._refreshTimer = null;
        }

        const clip = _clipBBox(this.bbox, bounds.west, bounds.east, bounds.south, bounds.north);
        if (!clip) return;
        const lonRange = clip.east - clip.west;
        if (lonRange <= 0) return;

        const z =
            this._userZoom != null
                ? Math.max(TILE_MIN_ZOOM, Math.min(TILE_MAX_ZOOM, this._userZoom))
                : this._tileZoom(lonRange);

        const zoomChanged = this._lastTileZoom !== undefined && this._lastTileZoom !== z;
        if (zoomChanged) {
            if (this._tileAbort) {
                try {
                    this._tileAbort.abort();
                } catch {}
            }
            this._tilePending.clear();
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
            this._driftFlushTimer = setTimeout(() => this._settleComposite(bounds), 200);
            return;
        }

        // ── Slow path: zoom change or first texture ───────────────
        const tiles = this._tilesForBounds(z, clip.west, clip.east, clip.south, clip.north);
        if (tiles.length === 0) return;

        this._compositeTiles(tiles, bounds);

        if (isSettled !== false) {
            this._fetchMissingTiles(z, tiles, bounds);
        }

        clearTimeout(this._driftFlushTimer);
        this._driftFlushTimer = setTimeout(() => this._settleComposite(bounds), 200);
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
        if (!this._datasetVisible || !this.tileMode) return;
        const liveBounds = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) || fallbackBounds;
        if (!liveBounds) return;

        // Extend bounds by 50% margin on each side for LOD buffer.
        // Tiles outside the viewport are covered by cached ancestors
        // (blurry but present). The overlay UV can drift further into
        // this buffer before clipping to gradient.
        const lonSpan = liveBounds.east - liveBounds.west;
        const latSpan = liveBounds.north - liveBounds.south;
        const margin = lonSpan * 0.5;
        const marginLat = latSpan * 0.5;
        const extBounds = {
            west: liveBounds.west - margin,
            east: liveBounds.east + margin,
            south: liveBounds.south - marginLat,
            north: liveBounds.north + marginLat,
        };

        const extClip = _clipBBox(this.bbox, extBounds.west, extBounds.east, extBounds.south, extBounds.north);
        if (!extClip) return;
        const z = this._lastTileZoom;
        const tiles = this._tilesForBounds(z, extClip.west, extClip.east, extClip.south, extClip.north);
        if (tiles.length > 0) {
            this._compositeTiles(tiles, extBounds);
            this._fetchMissingTiles(z, tiles, extBounds);
        }
    }

    async _refresh() {
        if (!this._datasetVisible) return;

        // Tile mode: tiled viewport-tracking with per-tile cache.
        if (this.tileMode && this.projection === 'planar' && this._vp) {
            return this._refreshTiled();
        }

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

        const url = this._buildGetMapUrl(fetchBBox, width, height);
        if (!url) return;

        // Cancel any in-flight image load.
        if (this._abortController) {
            try {
                this._abortController.abort();
            } catch {}
        }
        const ctrl = new AbortController();
        this._abortController = ctrl;

        try {
            const img = await this._loadImage(url, ctrl.signal);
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
            const onAbort = () => {
                img.src = '';
                const e = new Error('aborted');
                e.name = 'AbortError';
                reject(e);
            };
            if (signal) {
                if (signal.aborted) {
                    onAbort();
                    return;
                }
                signal.addEventListener('abort', onAbort, { once: true });
            }
            img.onload = () => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve(img);
            };
            img.onerror = () => {
                if (signal) signal.removeEventListener('abort', onAbort);
                reject(new Error(`image load failed for ${url}`));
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
        const raw = Math.log2(360 / lonRange) + 3;
        const z = Math.floor(raw);
        const clamped = Math.max(TILE_MIN_ZOOM, Math.min(TILE_MAX_ZOOM, z));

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

    /** Cache key for a tile. @private */
    _tileKey(z, x, y) {
        return `${z}:${x}:${y}:${this.activeStyle}:${this.activeTime}`;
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

        const lonRange = clip.east - clip.west;
        if (lonRange <= 0) return;

        const z =
            this._userZoom != null
                ? Math.max(TILE_MIN_ZOOM, Math.min(TILE_MAX_ZOOM, this._userZoom))
                : this._tileZoom(lonRange);

        if (this._lastTileZoom !== undefined && this._lastTileZoom !== z) {
            if (this._tileAbort) {
                try {
                    this._tileAbort.abort();
                } catch {}
            }
            this._tilePending.clear();
            this._tileAbort = null;
        }
        this._lastTileZoom = z;

        const tiles = this._tilesForBounds(z, clip.west, clip.east, clip.south, clip.north);
        if (tiles.length === 0) return;

        // Composite bounds: read LIVE from the DEM's current state
        // (not the cached _drapeGeoBounds which may be stale by 350ms
        // after a zoom — the DEM re-renders at 150ms but the WMS
        // settles at 500ms). The getter uses _renderedZoom so the
        // overlay matches the DEM's actually-displayed coverage.
        const compositeBounds = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) ||
            this._drapeGeoBounds || {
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
        if (this._tileAbort) {
            try {
                this._tileAbort.abort();
            } catch {}
        }
        this._tilePending.clear();
        this._tileAbort = new AbortController();

        const needed = tiles.filter((t) => {
            const key = this._tileKey(t.z, t.x, t.y);
            return !this._tileCache.has(key) && !this._tilePending.has(key);
        });
        if (needed.length === 0) return;

        const signal = this._tileAbort.signal;

        const queue = needed.slice();
        const fetchWorker = async () => {
            while (queue.length > 0 && !signal.aborted) {
                const tile = queue.shift();
                const key = this._tileKey(tile.z, tile.x, tile.y);
                if (this._tileCache.has(key)) continue;
                this._tilePending.add(key);
                try {
                    const url = this._buildGetMapUrl(tile.bbox, TILE_SIZE_PX, TILE_SIZE_PX);
                    if (!url) continue;
                    const img = await this._loadImage(url, signal);
                    if (signal.aborted) return;
                    this._tileCache.set(key, img);
                    this._evictTileCache();
                    // Re-composite with LIVE bounds if still at this zoom.
                    if (z === this._lastTileZoom) {
                        const liveBounds = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) || compositeBounds;
                        const liveClip = _clipBBox(
                            this.bbox,
                            liveBounds.west,
                            liveBounds.east,
                            liveBounds.south,
                            liveBounds.north
                        );
                        if (liveClip) {
                            const liveTiles = this._tilesForBounds(
                                z,
                                liveClip.west,
                                liveClip.east,
                                liveClip.south,
                                liveClip.north
                            );
                            this._compositeTiles(liveTiles, liveBounds);
                        }
                    }
                } catch (err) {
                    if (err?.name === 'AbortError') return;
                    log.warn(`WMS tile fetch failed (${key}): ${err?.message || err}`);
                } finally {
                    this._tilePending.delete(key);
                }
            }
        };

        const workers = [];
        for (let i = 0; i < TILE_CONCURRENCY && i < needed.length; i++) {
            workers.push(fetchWorker());
        }
        await Promise.all(workers);

        // Final composite — uses live bounds for correct UV alignment.
        if (z === this._lastTileZoom && !signal.aborted) {
            const finalBounds = (this._getDrapeGeoBounds && this._getDrapeGeoBounds()) || compositeBounds;
            const finalClip =
                this.isDrapeMode && finalBounds
                    ? _clipBBox(this.bbox, finalBounds.west, finalBounds.east, finalBounds.south, finalBounds.north)
                    : this._vp
                      ? _clipBBox(this.bbox, this._vp.lonMin, this._vp.lonMax, this._vp.latMin, this._vp.latMax)
                      : null;
            if (finalClip) {
                const finalTiles = this._tilesForBounds(
                    z,
                    finalClip.west,
                    finalClip.east,
                    finalClip.south,
                    finalClip.north
                );
                this._compositeTiles(finalTiles, finalBounds);
                this._lastCompositedZoom = z;
            }
        }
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
        const lonRange = vpBounds.east - vpBounds.west;
        const latRange = vpBounds.north - vpBounds.south;
        if (lonRange <= 0 || latRange <= 0) return;

        // Canvas is ALWAYS SQUARE — same as the DEM PlaneGeometry. Both
        // axes span `lonRange` degrees (the DEM's square mosaic convention).
        // Latitude data occupies the center band; top/bottom are empty.
        const latCenter = (vpBounds.north + vpBounds.south) / 2;
        const canvasLatMin = latCenter - lonRange / 2;
        const cw = TILE_CANVAS_SIZE;
        const ch = TILE_CANVAS_SIZE;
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
        // Clear to opaque black. In drape mode the overlay REPLACES the
        // gradient — missing tiles must be black, never gradient bleed-through.
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, cw, ch);

        let drawn = 0;
        for (const tile of tiles) {
            const key = this._tileKey(tile.z, tile.x, tile.y);
            let img = this._tileCache.get(key);
            let srcRect = null; // full tile by default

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
            if (!img) continue;

            // Canvas pixel rect — square mosaic convention.
            const tx0 = Math.round(((tile.bbox.west - vpBounds.west) / lonRange) * cw);
            const tx1 = Math.round(((tile.bbox.east - vpBounds.west) / lonRange) * cw);
            const ty0 = Math.round(((tile.bbox.north - canvasLatMin) / lonRange) * ch);
            const ty1 = Math.round(((tile.bbox.south - canvasLatMin) / lonRange) * ch);
            const dw = tx1 - tx0;
            const dh = ty0 - ty1;

            ctx.save();
            ctx.translate(tx0, ty0);
            ctx.scale(1, -1);
            if (srcRect) {
                ctx.drawImage(img, srcRect.sx, srcRect.sy, srcRect.sw, srcRect.sh, 0, 0, dw, dh);
            } else {
                ctx.drawImage(img, 0, 0, dw, dh);
            }
            ctx.restore();
            drawn++;
        }

        // Non-drape: skip if nothing drawn (no visible mesh without tiles).
        if (drawn === 0 && !this.isDrapeMode) return;

        // Quality gate: if nothing was drawn and we already have an overlay,
        // skip the update. The old GPU texture (stale but geographic) is
        // better than a black frame from an empty canvas.
        if (drawn === 0 && this._compositeTexture) return;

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
            this._applyImageTexture(this._compositeTexture);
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
        if (this.onTileComposite) {
            const compositeBounds = {
                west: vpBounds.west,
                east: vpBounds.east,
                south: canvasLatMin,
                north: canvasLatMin + lonRange,
            };
            this.onTileComposite(this._compositeTexture, compositeBounds);
        }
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
        this.forceRefresh();
    }

    setOpacity(opacity) {
        this.opacity = Math.max(0, Math.min(1, Number(opacity) || 0));
        this.planarMaterial.opacity = this.opacity;
        this.sphereMaterial.opacity = this.opacity;
    }

    setStyle(styleName) {
        if (styleName === this.activeStyle) return;
        this.activeStyle = styleName || '';
        this._tileCache.clear(); // style change invalidates all cached tiles
        this.forceRefresh();
    }

    setTime(timeValue) {
        if (timeValue === this.activeTime) return;
        this.activeTime = timeValue || '';
        this._tileCache.clear(); // time change invalidates all cached tiles
        this.forceRefresh();
    }

    setElevation(elevValue) {
        if (elevValue === this.activeElevation) return;
        this.activeElevation = elevValue || '';
        this.forceRefresh();
    }

    setProjection(projection) {
        this.projection = projection === 'spherical' ? 'spherical' : 'planar';
        this.planarMesh.visible = this.projection === 'planar' && this._datasetVisible;
        this.sphereMesh.visible = this.projection === 'spherical' && this._datasetVisible;
    }

    setVisible(visible) {
        this._datasetVisible = !!visible;
        // setProjection updates both meshes against current projection + visibility.
        this.setProjection(this.projection);
    }

    dispose() {
        if (this._refreshTimer) {
            clearTimeout(this._refreshTimer);
            this._refreshTimer = null;
        }
        if (this._tileFetchTimer) {
            clearTimeout(this._tileFetchTimer);
            this._tileFetchTimer = null;
        }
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
        if (this._compositeTexture) {
            try {
                this._compositeTexture.dispose();
            } catch {}
            this._compositeTexture = null;
        }
        this._tileCanvas = null;
        this._tileCtx = null;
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
