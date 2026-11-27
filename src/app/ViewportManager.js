/**
 * ViewportManager.js — Shared viewport state, texture creation, mesh scaling,
 * coordinate helpers, and keyboard navigation.
 *
 * Used by both prism-app.html and spin-off generated HTML so that viewport
 * logic is never duplicated.
 *
 * @license MIT
 */

import { createLogger } from '../utils/Logger.js';
import { MIN_VIEWPORT_CELLS } from '../utils/CoordinateTransforms.js';
import { GlobeViewport, planeFit } from './GlobeViewport.js';

const log = createLogger('ViewportManager');

// Exponential zoom rate constant.  At 60 fps (dt = 1/60):
//   zoomFactor(-1, ZOOM_RATE, 1/60) ≈ 0.97   (zoom in)
//   zoomFactor(+1, ZOOM_RATE, 1/60) ≈ 1.0309  (zoom out)
// Exported so FlightNavigation can use the same rate.
export const ZOOM_RATE = -Math.log(0.97) * 60;  // ≈ 1.827

export class ViewportManager {
    /**
     * @param {Object} APP - The global APP state object
     */
    constructor(APP) {
        this.APP = APP;

        // ── Viewport state (previously on APP, now owned here) ──
        this.sourceRegion = APP.sourceRegion || {
            offsetX: 0,
            offsetY: 0,
            offsetZ: 0,
            sizeX: 720,
            sizeY: 360,
            sizeZ: 29,
        };
        this.viewportSize = APP.viewportSize || { x: 720, y: 360, z: 29 };
        this.fractionalOffsetX = APP.fractionalOffsetX ?? 0.0;
        this.fractionalOffsetY = APP.fractionalOffsetY ?? 0.0;
        this.keys = APP.keys || {};
        // The arrows' pace when set: cells a frame (tests, a page's own); null: by the zoom, a share of the view's width
        // a second (Kaveh 2026-11-27: App.js linkViewport hands it to processKeyboardInput)
        this.moveSpeed = APP.moveSpeed ?? null;
        this._zoomCenter = APP._zoomCenter ?? null;

        // ── Volume world data of a spin-off page (normalized Float32Array) ──
        // prism-app's volumes are layers: each extracts its own window.
        this.worldData = null;

        // ── Tier 3: Budget-aware zoom throttle ──
        this._prevFrameStart = 0;
        this._budgetSkippedTexture = false;

        // ── Tier 4: Idle prefetch callback ──
        this._idleTimer = null;
        this.onIdlePrefetch = null;

        // ── Per-axis resolution override (set by UI sliders) ──
        // When non-null, the 3D texture uses min(override, sourceRegion.size*)
        // instead of full sourceRegion dimensions. Null = native resolution.
        this._resolutionOverride = { x: null, y: null, z: null };

        // ── Continuous zoom level (smooth mesh scale) ──
        // Float counterpart to the integer sourceRegion.sizeX/Y. The mesh
        // scale derives from these so it changes smoothly during zoom,
        // while the integer sizes still control texture extraction.
        this._continuousSizeX = this.sourceRegion.sizeX;
        this._continuousSizeY = this.sourceRegion.sizeY;

        // The data viewport on the globe (Kaveh 2026-11-14): its centre and box, handed over at each switch
        this.globe = new GlobeViewport();

        // Expose coordinate helpers on APP for external access
        APP.viewportManager = this;
        APP.xToLon = (x) => this.xToLon(x);
        APP.yToLat = (y) => this.yToLat(y);

        // Callback fired after recreateTexture completes.
        // Wired by the host (prism-app or spin-off) to sync dependent layers.
        this.onViewportChanged = null;
    }

    /** True when the active volume slot has its own regional texture (spin-off pages). */
    _isActiveSlotRegional() {
        const vr = this.APP.volumeRenderer;
        const slot = vr?._datasetSlots?.get(vr?._activeDatasetId);
        return slot?.viewportGeo != null;
    }

    // ====================================================================
    // COORDINATE CONVERSION HELPERS
    // ====================================================================

    lonToX(lonDeg) {
        const { lonMin, lonMax } = this.APP.DATA_EXTENTS;
        const lonRange = lonMax - lonMin;
        const x = Math.floor(((lonDeg - lonMin) / lonRange) * this.APP.WORLD_SIZE.x);
        return Math.max(0, Math.min(this.APP.WORLD_SIZE.x - 1, x));
    }

    latToY(latDeg) {
        const { latMax, latMin } = this.APP.DATA_EXTENTS;
        const latRange = latMax - latMin;
        const y = Math.floor(((latMax - latDeg) / latRange) * this.APP.WORLD_SIZE.y);
        return Math.max(0, Math.min(this.APP.WORLD_SIZE.y - 1, y));
    }

    xToLon(x) {
        const { lonMin, lonMax } = this.APP.DATA_EXTENTS;
        const lonRange = lonMax - lonMin;
        return lonMin + (x + 0.5) * (lonRange / this.APP.WORLD_SIZE.x);
    }

    yToLat(y) {
        const { latMax, latMin } = this.APP.DATA_EXTENTS;
        const latRange = latMax - latMin;
        return latMax - (y + 0.5) * (latRange / this.APP.WORLD_SIZE.y);
    }

    // ====================================================================
    // EFFECTIVE ROI / SUB-RECTANGLE
    // ====================================================================
    //
    // setViewportFromGeo clamps sourceRegion to [0,W]×[0,H], so xToLon/
    // yToLat already produce bounds equal to (requested ROI) ∩ world
    // bounds. The sub-rectangle is the aspect-preserved fit of that
    // effective ROI inside the Three.js grid (gridSize × gridSize
    // square, centered at scene origin). Mesh IS the data area; outside
    // the sub-rect, grid lines show through.

    /**
     * The view's edges: its first and last cells' outer sides (Kaveh 2026-11-14, "Strike the frame": the whole world
     * 180°W to 180°E, 90°S to 90°N); getEffectiveLatLonRange gives their centres.
     * @returns {{lonMin:number, lonMax:number, latMin:number, latMax:number}}
     */
    getViewEdges() {
        const { lonMin, lonMax, latMin, latMax } = this.APP.DATA_EXTENTS;
        const cellLon = (lonMax - lonMin) / this.APP.WORLD_SIZE.x;
        const cellLat = (latMax - latMin) / this.APP.WORLD_SIZE.y;
        const sr = this.sourceRegion;
        return {
            lonMin: lonMin + sr.offsetX * cellLon,
            lonMax: lonMin + (sr.offsetX + sr.sizeX) * cellLon,
            latMin: latMax - (sr.offsetY + sr.sizeY) * cellLat,
            latMax: latMax - sr.offsetY * cellLat,
        };
    }

    /**
     * Geographic bounds of current viewport, clamped to world bounds: its first and last cells' centres (a saved
     * view comes back cell for cell: setViewportToRange).
     * @returns {{lonMin:number, lonMax:number, latMin:number, latMax:number}}
     */
    getEffectiveLatLonRange() {
        const sr = this.sourceRegion;
        return {
            lonMin: this.xToLon(sr.offsetX),
            lonMax: this.xToLon(sr.offsetX + sr.sizeX - 1),
            latMin: this.yToLat(sr.offsetY + sr.sizeY - 1),
            latMax: this.yToLat(sr.offsetY),
        };
    }

    /**
     * Aspect-preserved fit of effective ROI inside gridSize × gridSize.
     * Uses _continuousSizeX/Y for geographic extent so the mesh scale
     * changes smoothly during zoom (no integer-quantization jitter).
     * Returned shape is the layers' view (Host.js `view`, LayerList.setViewport).
     */
    getSubRectDims(gridSize = this.APP.SCENE_GRID_SIZE ?? 2) {
        // Derive geographic extent from the continuous (float) zoom level
        // centered on stableGeoCenter. This eliminates the ±3% scale jumps
        // that occurred when integer sizeX changed by 1 at deep zoom.
        const center = this.getStableGeoCenter();
        const APP = this.APP;
        const dppLon = (APP.DATA_EXTENTS.lonMax - APP.DATA_EXTENTS.lonMin) / APP.WORLD_SIZE.x || 1;
        const dppLat = (APP.DATA_EXTENTS.latMax - APP.DATA_EXTENTS.latMin) / APP.WORLD_SIZE.y || 1;
        const lonRange = this._continuousSizeX * dppLon;
        const latRange = this._continuousSizeY * dppLat;
        const lonMin = center.lon - lonRange / 2;
        const lonMax = center.lon + lonRange / 2;
        const latMin = center.lat - latRange / 2;
        const latMax = center.lat + latRange / 2;
        const geoAR = lonRange / latRange;

        let scaleX, scaleZ;
        if (geoAR > 1) {
            scaleX = gridSize;
            scaleZ = scaleX / geoAR;
        } else {
            scaleZ = gridSize;
            scaleX = scaleZ * geoAR;
        }

        return {
            scaleX,
            scaleZ,
            width: scaleX,
            height: scaleZ,
            lonMin,
            lonMax,
            latMin,
            latMax,
            lonRange,
            latRange,
        };
    }

    // ====================================================================
    // STABLE GEO CENTER (jitter-free)
    // ====================================================================

    /**
     * Floating-point geographic center immune to integer-rounding jitter.
     *
     * During zoom, `_zoomCenter` is fixed (set once, never updated until
     * pan or setViewportFromGeo) → the returned center is perfectly stable
     * even while `zoomViewport()` oscillates sourceRegion offsets ±1 pixel.
     *
     * During pan, includes the fractional sub-pixel offset so all layers
     * (volume, DEM, coastlines, tracking) slide smoothly between integer
     * grid jumps instead of jumping discretely.
     *
     * @returns {{lon: number, lat: number}}
     */
    getStableGeoCenter() {
        const APP = this.APP;
        const { lonMin, lonMax, latMax, latMin } = APP.DATA_EXTENTS;
        const lonRange = lonMax - lonMin;
        const latRange = latMax - latMin;
        const W = APP.WORLD_SIZE.x;
        const H = APP.WORLD_SIZE.y;

        let cx, cy;
        if (this._zoomCenter) {
            cx = this._zoomCenter.x;
            cy = this._zoomCenter.y;
        } else {
            // Include fractional pan offset for sub-pixel smooth sliding.
            // fractionalOffsetX/Y accumulate per-frame while arrow keys are
            // held; injecting them here makes all dependent layers (DEM,
            // coastlines, tracking, volume mesh) track the sub-pixel shift.
            cx = this.sourceRegion.offsetX + this.sourceRegion.sizeX / 2 + this.fractionalOffsetX;
            cy = this.sourceRegion.offsetY + this.sourceRegion.sizeY / 2 + this.fractionalOffsetY;
        }

        // Clamp so the viewport centered on (cx, cy) stays within world
        // bounds. When zooming out, _zoomCenter may be stale (e.g. centered
        // on the Med while the viewport has expanded to the full globe) —
        // the offset gets clamped in zoomViewport but _zoomCenter doesn't
        // track that clamping. Without this, DEM/coastlines shift to the
        // stale center while the volume shows the clamped (correct) area.
        const halfW = this.sourceRegion.sizeX / 2;
        const halfH = this.sourceRegion.sizeY / 2;
        cx = Math.max(halfW, Math.min(W - halfW, cx));
        cy = Math.max(halfH, Math.min(H - halfH, cy));

        return {
            lon: lonMin + cx * (lonRange / W),
            lat: latMax - cy * (latRange / H),
        };
    }

    // ====================================================================
    // THE GLOBE'S DATA VIEWPORT (GlobeViewport.js)
    // ====================================================================

    /**
     * The plane's view as the globe reads it (Kaveh 2026-11-15, "One data viewport for both"): its centre, its width
     * and height in degrees as it draws them (the continuous sizes: + and − move them between whole cells; 360 and 180
     * when it shows every column and every row), its edges (getViewEdges, as a box) and a key of its cells (a pan or
     * zoom on the plane changes it).
     * @returns {{lon: number, lat: number, width: number, height: number,
     *   edges: {west: number, east: number, south: number, north: number}, key: string}}
     */
    planeView() {
        const sr = this.sourceRegion;
        const { lon, lat } = this.getStableGeoCenter();
        const { x: W, y: H } = this.APP.WORLD_SIZE;
        const { lonMin, lonMax, latMin, latMax } = this.APP.DATA_EXTENTS;
        const allColumns = sr.offsetX <= 0 && sr.offsetX + sr.sizeX >= W;
        const allRows = sr.offsetY <= 0 && sr.offsetY + sr.sizeY >= H;
        const edges = this.getViewEdges();
        return {
            lon,
            lat,
            width: allColumns ? 360 : (this._continuousSizeX * (lonMax - lonMin)) / W,
            height: allRows ? 180 : (this._continuousSizeY * (latMax - latMin)) / H,
            edges: { west: edges.lonMin, east: edges.lonMax, south: edges.latMin, north: edges.latMax },
            key: `${sr.offsetX},${sr.offsetY},${sr.sizeX},${sr.sizeY}`,
        };
    }

    /**
     * How far the view's centre may go (degrees): the plane cannot pass 180° or a pole, so its centre stays half its
     * size from the world's sides (the whole world's view cannot move)
     * @returns {{west: number, east: number, south: number, north: number}}
     */
    centreRoom() {
        const { lonMin, lonMax, latMin, latMax } = this.APP.DATA_EXTENTS;
        const sr = this.sourceRegion;
        const cellLon = (lonMax - lonMin) / this.APP.WORLD_SIZE.x;
        const cellLat = (latMax - latMin) / this.APP.WORLD_SIZE.y;
        return {
            west: lonMin + (sr.sizeX / 2) * cellLon,
            east: lonMax - (sr.sizeX / 2) * cellLon,
            south: latMin + (sr.sizeY / 2) * cellLat,
            north: latMax - (sr.sizeY / 2) * cellLat,
        };
    }

    /**
     * The view's centre at (lon, lat), its size kept (Kaveh 2026-11-27, the status bar's Position: typed or stepped),
     * as near as the plane allows (centreRoom), past the cells by the pan's fraction as the arrows leave it; the layers,
     * the labels and the listeners follow (recreateTexture).
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     */
    setCentre(lon, lat) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        const { x: W, y: H } = this.APP.WORLD_SIZE;
        const { lonMin, lonMax, latMin, latMax } = this.APP.DATA_EXTENTS;
        const sr = this.sourceRegion;
        const halfX = sr.sizeX / 2;
        const halfY = sr.sizeY / 2;
        const cx = Math.max(halfX, Math.min(W - halfX, ((lon - lonMin) * W) / (lonMax - lonMin)));
        const cy = Math.max(halfY, Math.min(H - halfY, ((latMax - lat) * H) / (latMax - latMin)));
        sr.offsetX = Math.max(0, Math.min(W - sr.sizeX, Math.round(cx - halfX)));
        sr.offsetY = Math.max(0, Math.min(H - sr.sizeY, Math.round(cy - halfY)));
        this.fractionalOffsetX = cx - (sr.offsetX + halfX);
        this.fractionalOffsetY = cy - (sr.offsetY + halfY);
        this._zoomCenter = null;
        this.recreateTexture();
    }

    /**
     * The view `width` degrees wide (as planeView gives it: its continuous size, its height following as + and − keep
     * it), centred at (lon, lat) as near as the plane allows (Kaveh 2026-11-27, Data Centre: a row's view flown back
     * to, DataCentre.js); the layers, the labels and the listeners follow (setCentre)
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     * @param {number} width - Degrees, MIN_VIEWPORT_CELLS cells to the world's
     */
    setView(lon, lat, width) {
        if (!Number.isFinite(width) || !(width > 0)) return;
        const APP = this.APP;
        const { x: W, y: H } = APP.WORLD_SIZE;
        const dppLon = (APP.DATA_EXTENTS.lonMax - APP.DATA_EXTENTS.lonMin) / W || 1;
        const dppLat = (APP.DATA_EXTENTS.latMax - APP.DATA_EXTENTS.latMin) / H || 1;
        const contX = Math.max(MIN_VIEWPORT_CELLS, Math.min(W, width / dppLon));
        const contY = Math.max(MIN_VIEWPORT_CELLS, Math.min(H, (contX * dppLon) / dppLat));
        const sr = this.sourceRegion;
        sr.sizeX = this.viewportSize.x = Math.max(MIN_VIEWPORT_CELLS, Math.min(W, Math.round(contX)));
        sr.sizeY = this.viewportSize.y = Math.max(MIN_VIEWPORT_CELLS, Math.min(H, Math.round(contY)));
        this._continuousSizeX = contX;
        this._continuousSizeY = contY;
        this.setCentre(lon, lat);
    }

    /**
     * Back on the plane (Kaveh 2026-11-14; 2026-11-23, "Frame it, globe stays whole"): its view takes what the globe
     * shows in the middle of the screen (GlobeCamera.middleArea; a box a state saved before narrowed: that box) when
     * the globe or its camera moved there (GlobeViewport.moved), shifted to fit (the plane cannot cross 180°); either
     * way the globe keeps its own centre until the plane's view moves.
     * @param {{west: number, east: number, south: number, north: number}|null} [area] - Degrees, west past east
     *   across 180°
     * @returns {boolean} Whether the plane took it (its clipping box then follows its view)
     */
    fromGlobe(area = null) {
        const moved = this.globe.moved;
        if (moved) {
            const narrowed = this.globe.width < 360 || this.globe.height < 180;
            const b = planeFit(narrowed || !area ? this.globe.box() : area);
            this.setViewportFromGeo(b.west, b.east, b.south, b.north);
            this.recreateTexture();
        }
        this.globe.handedBack(this.planeView().key);
        return moved;
    }

    // ====================================================================
    // VIEWPORT STATE
    // ====================================================================

    /**
     * Set viewport from geographic bounds. Resets fractional offsets.
     *
     * The viewport covers every world-grid cell that OVERLAPS the
     * requested [lonMin, lonMax] × [latMin, latMax] rectangle. We can't
     * use `lonToX(lonMax) - lonToX(lonMin)` as the size because
     * `lonToX` uses Math.floor — when `lonMax` falls mid-cell (e.g. 36.70°
     * on a 0.5° grid), the east-most cell containing 36.70° is dropped,
     * visually shifting any streamed texture westward by up to a cell.
     * Use a fractional-index formulation with Math.ceil on the upper
     * bound so mid-cell uppers still include their containing cell, but
     * exact-boundary uppers (e.g. 37.00°) don't overshoot into the next
     * cell.
     */
    /**
     * The viewport on the grid cells whose centres span this range, as
     * getEffectiveLatLonRange gives it: a saved view comes back cell for
     * cell, whatever its aspect, at the zoom of those cells.
     */
    setViewportToRange(lonMin, lonMax, latMin, latMax) {
        const { lonMin: west, lonMax: east, latMin: south, latMax: north } = this.APP.DATA_EXTENTS;
        const W = this.APP.WORLD_SIZE.x;
        const H = this.APP.WORLD_SIZE.y;
        const cellX = (lon) => Math.round(((lon - west) * W) / (east - west) - 0.5);
        const cellY = (lat) => Math.round(((north - lat) * H) / (north - south) - 0.5);
        const x0 = Math.max(0, Math.min(W - 1, cellX(lonMin)));
        const x1 = Math.max(x0, Math.min(W - 1, cellX(lonMax)));
        const y0 = Math.max(0, Math.min(H - 1, cellY(latMax)));
        const y1 = Math.max(y0, Math.min(H - 1, cellY(latMin)));
        this.fractionalOffsetX = 0.0;
        this.fractionalOffsetY = 0.0;
        this._zoomCenter = null;
        Object.assign(this.sourceRegion, {
            offsetX: x0,
            offsetY: y0,
            offsetZ: 0,
            sizeX: x1 - x0 + 1,
            sizeY: y1 - y0 + 1,
            sizeZ: this.APP.WORLD_SIZE.z,
        });
        Object.assign(this.viewportSize, { x: x1 - x0 + 1, y: y1 - y0 + 1, z: this.APP.WORLD_SIZE.z });
        this._continuousSizeX = this.viewportSize.x;
        this._continuousSizeY = this.viewportSize.y;
    }

    setViewportFromGeo(lonMin, lonMax, latMin, latMax) {
        this.fractionalOffsetX = 0.0;
        this.fractionalOffsetY = 0.0;
        this._zoomCenter = null; // new viewport resets zoom center

        const {
            lonMin: dataLonMin,
            lonMax: dataLonMax,
            latMin: dataLatMin,
            latMax: dataLatMax,
        } = this.APP.DATA_EXTENTS;
        const lonRangeFull = dataLonMax - dataLonMin || 1;
        const latRangeFull = dataLatMax - dataLatMin || 1;
        const W = this.APP.WORLD_SIZE.x;
        const H = this.APP.WORLD_SIZE.y;

        // Multiplied before divided: a whole or half degree lands exactly on its cell edge on the 0.5° grid
        const xf0 = ((lonMin - dataLonMin) * W) / lonRangeFull;
        const xf1 = ((lonMax - dataLonMin) * W) / lonRangeFull;
        const yfTop = ((dataLatMax - latMax) * H) / latRangeFull;
        const yfBottom = ((dataLatMax - latMin) * H) / latRangeFull;
        const xfMin = Math.min(xf0, xf1);
        const xfMax = Math.max(xf0, xf1);
        const yfMin = Math.min(yfTop, yfBottom);
        const yfMax = Math.max(yfTop, yfBottom);

        // Clamp to valid grid indices and derive inclusive-cell coverage.
        // Math.ceil on the upper bound + subtraction gives the count of cells
        // that overlap the requested region — mid-cell uppers gain one over
        // plain subtraction, boundary uppers stay aligned (a rounding error of
        // a billionth of a cell is no overlap: 40° ended at 40.5°).
        const EDGE = 1e-9;
        const xMin = Math.max(0, Math.floor(xfMin + EDGE));
        const xMaxExcl = Math.min(W, Math.ceil(xfMax - EDGE));
        const yMin = Math.max(0, Math.floor(yfMin + EDGE));
        const yMaxExcl = Math.min(H, Math.ceil(yfMax - EDGE));

        let sizeX = Math.max(1, xMaxExcl - xMin);
        let sizeY = Math.max(1, yMaxExcl - yMin);

        // Expand the shorter axis to fill the scene grid (geoAR ≈ 1) when
        // enough world data is available. Same logic as zoomViewport.
        const dppLon = lonRangeFull / W || 1;
        const dppLat = latRangeFull / H || 1;
        const targetY = Math.round((sizeX * dppLon) / dppLat);
        if (targetY <= H) sizeY = targetY;

        // Re-center the expanded axis within world bounds
        const centerY = (yMin + yMaxExcl) / 2;
        let offY = Math.round(centerY - sizeY / 2);
        offY = Math.max(0, Math.min(H - sizeY, offY));

        this.sourceRegion.offsetX = xMin;
        this.sourceRegion.offsetY = offY;
        this.sourceRegion.offsetZ = 0;
        this.sourceRegion.sizeX = sizeX;
        this.sourceRegion.sizeY = sizeY;
        this.sourceRegion.sizeZ = this.APP.WORLD_SIZE.z;

        this.viewportSize.x = sizeX;
        this.viewportSize.y = sizeY;
        this.viewportSize.z = this.sourceRegion.sizeZ;

        // Sync continuous zoom level (explicit viewport set = exact match)
        this._continuousSizeX = sizeX;
        this._continuousSizeY = sizeY;

        log.info('Viewport set:', {
            lon: [lonMin, lonMax],
            lat: [latMin, latMax],
            offset: [this.sourceRegion.offsetX, this.sourceRegion.offsetY],
            size: [this.viewportSize.x, this.viewportSize.y, this.viewportSize.z],
        });
    }

    /**
     * Effective texture resolution, accounting for per-axis overrides.
     * Each axis is clamped to min(override, sourceRegion.size*) so we
     * never upsample beyond available data.
     * @returns {{ x: number, y: number, z: number }}
     */
    getTextureResolution() {
        const { sizeX, sizeY, sizeZ } = this.sourceRegion;
        const o = this._resolutionOverride;
        return {
            x: o.x != null ? Math.max(1, Math.min(o.x, sizeX)) : sizeX,
            y: o.y != null ? Math.max(1, Math.min(o.y, sizeY)) : sizeY,
            z: o.z != null ? Math.max(1, Math.min(o.z, sizeZ)) : sizeZ,
        };
    }

    /**
     * @returns {boolean} True if any axis has a resolution override set.
     */
    hasResolutionOverride() {
        const o = this._resolutionOverride;
        return o.x != null || o.y != null || o.z != null;
    }

    /**
     * Extract the current viewport subset from full world data.
     * When resolution overrides are active, subsamples via nearest-neighbor
     * stride so the output array matches getTextureResolution() dimensions.
     * Reuses a persistent buffer to avoid GC pressure during zoom.
     * @returns {Float32Array|null}
     */
    extractViewportData() {
        if (!this.worldData) return null;

        const { offsetX, offsetY, offsetZ, sizeX, sizeY, sizeZ } = this.sourceRegion;
        const res = this.getTextureResolution();
        const worldW = this.APP.WORLD_SIZE.x;
        const worldH = this.APP.WORLD_SIZE.y;
        const needed = res.x * res.y * res.z;

        // Reuse buffer — only reallocate when dimensions grow
        if (!this._viewportBuffer || this._viewportBuffer.length < needed) {
            this._viewportBuffer = new Float32Array(needed);
        }
        const data = this._viewportBuffer;

        // Fast path: no subsampling needed (all axes at native resolution)
        if (res.x === sizeX && res.y === sizeY && res.z === sizeZ) {
            for (let z = 0; z < sizeZ; z++) {
                for (let y = 0; y < sizeY; y++) {
                    for (let x = 0; x < sizeX; x++) {
                        const srcIdx = (offsetZ + z) * worldW * worldH + (offsetY + y) * worldW + (offsetX + x);
                        data[z * sizeX * sizeY + y * sizeX + x] = this.worldData[srcIdx] || 0;
                    }
                }
            }
        } else {
            // Subsampled extraction: nearest-neighbor stride
            const xScale = sizeX > 1 ? (sizeX - 1) / Math.max(res.x - 1, 1) : 0;
            const yScale = sizeY > 1 ? (sizeY - 1) / Math.max(res.y - 1, 1) : 0;
            const zScale = sizeZ > 1 ? (sizeZ - 1) / Math.max(res.z - 1, 1) : 0;
            for (let z = 0; z < res.z; z++) {
                const srcZ = offsetZ + Math.round(z * zScale);
                for (let y = 0; y < res.y; y++) {
                    const srcY = offsetY + Math.round(y * yScale);
                    for (let x = 0; x < res.x; x++) {
                        const srcX = offsetX + Math.round(x * xScale);
                        const srcIdx = srcZ * worldW * worldH + srcY * worldW + srcX;
                        data[z * res.x * res.y + y * res.x + x] = this.worldData[srcIdx] || 0;
                    }
                }
            }
            log.info('Subsampled extraction:', { source: [sizeX, sizeY, sizeZ], target: [res.x, res.y, res.z] });
        }

        // Return exact-sized view so Data3DTexture never sees trailing stale data
        return data.length === needed ? data : data.subarray(0, needed);
    }

    /**
     * Check if any volume dataset slot has a visible planar mesh.
     * @returns {boolean}
     * @private
     */
    _anyVolumeVisible() {
        const vr = this.APP.volumeRenderer;
        if (!vr) return false;
        const slots = vr._datasetSlots;
        if (slots && slots.size > 0) {
            for (const slot of slots.values()) {
                if (slot.meshPlanar?.visible) return true;
            }
            return false;
        }
        return !!vr.meshPlanar?.visible;
    }

    // ====================================================================
    // TEXTURE CREATION
    // ====================================================================

    /**
     * Recreate the volume 3D texture from current viewport and sync all layers.
     * When a ViewportWorker is available (Tier 2), extraction runs off the
     * main thread — the GPU upload happens asynchronously when the result
     * arrives (1-2 frames later, imperceptible during zoom).
     */
    recreateTexture() {
        // Spin-off pages: the volume texture of the world data under the view
        if (this.worldData && this.APP.volumeRenderer) {
            // Skip the extraction + GPU upload while no volume is visible
            // (marked stale, rebuilt when one shows). Regional volumes keep
            // their own textures.
            if (!this._isActiveSlotRegional() && this._anyVolumeVisible()) {
                const res = this.getTextureResolution();
                const viewportData = this.extractViewportData();
                if (viewportData) {
                    this.APP.volumeRenderer.createPlanarTexture(viewportData, res.x, res.y, res.z);
                }
                this._volumeTextureStale = false;
            } else {
                this._volumeTextureStale = true;
            }
        }

        // Scale volume mesh and sync dependent layers (always needed —
        // DEM, coastlines, tracking depend on this even without volume)
        this.updateMeshScale();
        if (this.onViewportChanged) this.onViewportChanged();

        const _r = this.getTextureResolution();
        log.info('Texture recreated:', this.viewportSize, 'effective:', [_r.x, _r.y, _r.z]);
        this.APP.requestRender?.();
    }

    // ====================================================================
    // MESH SCALE
    // ====================================================================

    /**
     * Spin-off pages: scale + position the volume mesh so its altitude range
     * sits on the sea-level-anchored Y axis (metres × WORLD_Y_PER_METER ×
     * surface or depth exaggeration) and its X/Z span fills the view.
     * prism-app's volumes are layers and place themselves.
     */
    updateMeshScale() {
        const APP = this.APP;
        const mesh = APP.volumeRenderer?.meshPlanar;
        if (!this.worldData || !mesh) return;

        const { scaleX, scaleZ } = this.getSubRectDims();
        // Sub-pixel pan: the texture is centred on the integer grid, the view on stableCenter
        const csX = this._continuousSizeX;
        const csY = this._continuousSizeY;
        const shiftX = csX > 0 ? (-this.fractionalOffsetX / csX) * scaleX : 0;
        const shiftZ = csY > 0 ? (-this.fractionalOffsetY / csY) * scaleZ : 0;
        const surfExag = Number.isFinite(APP.elevationExaggerationSurface) ? APP.elevationExaggerationSurface : 1;
        const depthExag = Number.isFinite(APP.elevationExaggerationDepth) ? APP.elevationExaggerationDepth : 1;

        const alt = this._depthAltBoundsForActiveDataset();
        const topExag = alt.topM >= 0 ? surfExag : depthExag;
        const botExag = alt.bottomM >= 0 ? surfExag : depthExag;
        const topWorld = alt.topM * APP.WORLD_Y_PER_METER * topExag;
        const botWorld = alt.bottomM * APP.WORLD_Y_PER_METER * botExag;
        const depthScale = Math.abs(topWorld - botWorld);
        const midWorldY = (topWorld + botWorld) / 2;
        mesh.scale.set(scaleX, scaleZ, depthScale || APP.VOLUME_SCALE.y);
        mesh.position.set(shiftX, midWorldY, shiftZ);
    }

    /**
     * Resolve the active dataset's signed altitude bounds in metres.
     * `dataMetadata.bounds.depth` is authored as [topAltM, bottomAltM]
     * where positive = above sea level and negative = below.
     *
     * Falls back to a UU-P07-shaped default ([-5000, -2815000]) so the
     * mesh always renders something reasonable during startup before
     * `setActiveDataset` fires.
     *
     * @returns {{topM:number, bottomM:number}}
     * @private
     */
    _depthAltBoundsForActiveDataset() {
        const APP = this.APP;
        const pm = APP.projectManager;
        const fallback = { topM: -5_000, bottomM: -2_815_000 };
        if (!pm) return fallback;

        const ds = pm.activeDatasetId ? pm.getDataset(pm.activeDatasetId) : null;
        const depth = ds?.dataMetadata?.bounds?.depth;
        if (!Array.isArray(depth) || depth.length !== 2) return fallback;
        if (!Number.isFinite(depth[0]) || !Number.isFinite(depth[1])) return fallback;

        return { topM: depth[0], bottomM: depth[1] };
    }

    // ====================================================================
    // ZOOM
    // ====================================================================

    /**
     * Zoom the viewport by a factor (< 1 = zoom in, > 1 = zoom out).
     */
    zoomViewport(factor) {
        const APP = this.APP;

        // Use stored zoom center if available (survives offset clamping),
        // otherwise the centre as drawn, its pan fraction too (a centre typed or
        // panned past the cells keeps its place: no half-cell jump as + starts).
        // Panning resets this.
        if (!this._zoomCenter) {
            this._zoomCenter = {
                x: this.sourceRegion.offsetX + this.sourceRegion.sizeX / 2 + this.fractionalOffsetX,
                y: this.sourceRegion.offsetY + this.sourceRegion.sizeY / 2 + this.fractionalOffsetY,
            };
        }
        const cx = this._zoomCenter.x;
        const cy = this._zoomCenter.y;

        const zoomIn = factor < 1;

        // Continuous zoom: multiply the float size by the factor BEFORE
        // rounding to integer. The float drives the mesh scale (smooth);
        // the integer is derived by rounding the float so they never
        // diverge (old code computed them independently, causing drift).
        const dppLon = (APP.DATA_EXTENTS.lonMax - APP.DATA_EXTENTS.lonMin) / APP.WORLD_SIZE.x || 1;
        const dppLat = (APP.DATA_EXTENTS.latMax - APP.DATA_EXTENTS.latMin) / APP.WORLD_SIZE.y || 1;

        let contX = this._continuousSizeX * factor;
        contX = Math.max(MIN_VIEWPORT_CELLS, Math.min(APP.WORLD_SIZE.x, contX));
        let contY = (contX * dppLon) / dppLat;
        contY = Math.max(MIN_VIEWPORT_CELLS, Math.min(APP.WORLD_SIZE.y, contY));

        // Integer grid: round the continuous float so mesh and texture
        // stay in lockstep. No separate guaranteed-±1 forcing needed —
        // the float advances every frame and the integer follows naturally.
        let newSizeX = Math.max(MIN_VIEWPORT_CELLS, Math.min(APP.WORLD_SIZE.x, Math.round(contX)));
        let newSizeY = Math.max(MIN_VIEWPORT_CELLS, Math.min(APP.WORLD_SIZE.y, Math.round(contY)));

        // Center on the stored zoom center, then clamp offset to world bounds
        let newOffsetX = Math.round(cx - newSizeX / 2);
        let newOffsetY = Math.round(cy - newSizeY / 2);

        newOffsetX = Math.max(0, Math.min(APP.WORLD_SIZE.x - newSizeX, newOffsetX));
        newOffsetY = Math.max(0, Math.min(APP.WORLD_SIZE.y - newSizeY, newOffsetY));

        // Always update the continuous size (smooth per-frame), even when
        // the integer grid hasn't changed yet (no-op for texture but the
        // mesh scale still advances smoothly).
        this._continuousSizeX = contX;
        this._continuousSizeY = contY;

        // No-op guard — integer grid unchanged (texture stays the same).
        // Return false so caller knows only a mesh-scale update is needed.
        if (
            newSizeX === this.sourceRegion.sizeX &&
            newSizeY === this.sourceRegion.sizeY &&
            newOffsetX === this.sourceRegion.offsetX &&
            newOffsetY === this.sourceRegion.offsetY
        ) {
            return false;
        }

        this.sourceRegion.offsetX = newOffsetX;
        this.sourceRegion.offsetY = newOffsetY;
        this.sourceRegion.sizeX = newSizeX;
        this.sourceRegion.sizeY = newSizeY;
        this.viewportSize.x = newSizeX;
        this.viewportSize.y = newSizeY;

        // What the whole cells leave of the zoom centre (as getStableGeoCenter
        // clamps it): the labels and the next pan start from the centre drawn
        const halfX = newSizeX / 2;
        const halfY = newSizeY / 2;
        this.fractionalOffsetX = Math.max(halfX, Math.min(APP.WORLD_SIZE.x - halfX, cx)) - (newOffsetX + halfX);
        this.fractionalOffsetY = Math.max(halfY, Math.min(APP.WORLD_SIZE.y - halfY, cy)) - (newOffsetY + halfY);

        log.info('Zoom applied:', { factor, size: [newSizeX, newSizeY] });
        return true;
    }

    /**
     * Whether + can shrink the view no further: its smallest, MIN_VIEWPORT_CELLS a side (past it + moves the camera
     * on: GlobeCamera.planeKeyZoom, Kaveh 2026-11-26)
     * @returns {boolean}
     */
    atZoomMax() {
        return this._continuousSizeX <= MIN_VIEWPORT_CELLS * (1 + 1e-9);
    }

    /**
     * Whether − can grow the view no further: every column of the world (past it the wheel backs the camera away:
     * GlobeCamera.wheelAt, Kaveh 2026-11-27)
     * @returns {boolean}
     */
    atZoomMin() {
        return this._continuousSizeX >= this.APP.WORLD_SIZE.x * (1 - 1e-9);
    }

    /**
     * The view zoomed by `factor` about a place, which stays where it is drawn (Kaveh 2026-11-27, the wheel over the
     * map: "Towards the pointer"): its size as + and − change it (zoomViewport: MIN_VIEWPORT_CELLS a side at the
     * least, the world at the most), its centre moved towards the place by what the size lost, as near as the world
     * allows (setCentre); the layers and labels follow
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     * @param {number} factor - Under 1: in
     * @returns {boolean} Whether its size changed
     */
    zoomAt(lon, lat, factor) {
        const c = this.getStableGeoCenter();
        const before = this._continuousSizeX;
        this.zoomViewport(factor);
        const kept = this._continuousSizeX / before;
        if (!(Math.abs(kept - 1) > 1e-12)) return false;
        this.setCentre(lon + (c.lon - lon) * kept, lat + (c.lat - lat) * kept);
        return true;
    }

    // ====================================================================
    // SHARED ZOOM FACTOR
    // ====================================================================

    /**
     * Compute a frame-rate-independent multiplicative zoom factor.
     *
     * Used by BOTH the main viewport per-frame zoom (via processKeyboardInput)
     * and the bathymetric flight (via FlightNavigation).
     *
     *   factor < 1 → zoom in (shrink range / descend)
     *   factor > 1 → zoom out (grow range / ascend)
     *
     * @param {number} direction  -1 = zoom in, +1 = zoom out
     * @param {number} rate       exponential rate constant (per second)
     * @param {number} dt         frame duration in seconds
     * @returns {number} multiplicative factor to apply to the current scale
     */
    static zoomFactor(direction, rate, dt) {
        return Math.exp(direction * rate * dt);
    }

    // ====================================================================
    // KEYBOARD NAVIGATION
    // ====================================================================

    /**
     * Register keydown/keyup listeners for arrow-key panning and +/- zoom.
     */
    setupKeyboardControls() {
        document.addEventListener('keydown', (e) => {
            // Suppress geographic navigation when a UI control has focus
            // (prevents arrow keys from simultaneously navigating dropdowns AND panning)
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable)
                return;
            this.keys[e.key] = true;
        });
        document.addEventListener('keyup', (e) => {
            this.keys[e.key] = false;
        });
        // Keys held when the window loses the focus never see their release (Kaveh 2026-11-27, "keep the mouse
        // captive": Print Screen, Alt+Tab): all let go
        window.addEventListener('blur', () => {
            for (const key of Object.keys(this.keys)) this.keys[key] = false;
        });
    }

    /**
     * Called every frame. Processes arrow keys and zoom keys,
     * triggers recreateTexture when viewport changes.
     *
     * Tier 3 — budget-aware throttle: when the previous frame exceeded
     * 14ms AND a volume is visible, skip the expensive extraction/upload
     * but still update mesh scale + dependent layers (keeps zoom smooth).
     * The skipped texture is flushed when keys are released.
     *
     * Tier 4 — idle prefetch: after 500ms of no keyboard activity, fires
     * the onIdlePrefetch callback (wired to coastline tile prefetch).
     *
     * @param {Function} [onNavUpdate] - Optional extra callback after navigation update
     * @param {{zoom?: boolean, pan?: number}} [opts] - zoom false: + and − left alone this frame (the camera took them:
     *   past the smallest view, GlobeCamera.planeKeyZoom); pan: the held arrows' move this frame in cells (Kaveh
     *   2026-11-27: by the zoom, App.js linkViewport), else `moveSpeed`
     */
    processKeyboardInput(onNavUpdate, { zoom = true, pan } = {}) {
        const now = performance.now();
        const overBudget = this._prevFrameStart > 0 && now - this._prevFrameStart > 14;
        this._prevFrameStart = now;

        const APP = this.APP;
        let needsUpdate = false;

        // Continuous per-frame panning: keys stay true while held (set on
        // keydown, cleared on keyup) — same pattern as zoom keys. Previously
        // keys were cleared after each read, limiting pan to OS key-repeat
        // rate (~30Hz). Now pans at full frame rate with sub-pixel smoothing
        // via fractional offset in getStableGeoCenter().
        const pace = pan ?? this.moveSpeed ?? 0.5;
        let isPanning = false;
        let panDx = 0,
            panDy = 0;
        if (this.keys['ArrowRight']) {
            this.fractionalOffsetX += pace;
            this._zoomCenter = null;
            isPanning = true;
            panDx = 1;
        }
        if (this.keys['ArrowLeft']) {
            this.fractionalOffsetX -= pace;
            this._zoomCenter = null;
            isPanning = true;
            panDx = -1;
        }
        if (this.keys['ArrowUp']) {
            this.fractionalOffsetY -= pace;
            this._zoomCenter = null;
            isPanning = true;
            panDy = 1;
        }
        if (this.keys['ArrowDown']) {
            this.fractionalOffsetY += pace;
            this._zoomCenter = null;
            isPanning = true;
            panDy = -1;
        }
        if (isPanning) {
            this._lastPanDx = panDx;
            this._lastPanDy = panDy;
        }

        if (Math.abs(this.fractionalOffsetX) >= 1.0) {
            const integerOffset = Math.floor(Math.abs(this.fractionalOffsetX)) * Math.sign(this.fractionalOffsetX);
            this.sourceRegion.offsetX = Math.max(
                0,
                Math.min(APP.WORLD_SIZE.x - this.sourceRegion.sizeX, this.sourceRegion.offsetX + integerOffset)
            );
            this.fractionalOffsetX -= integerOffset;
            needsUpdate = true;
        }

        if (Math.abs(this.fractionalOffsetY) >= 1.0) {
            const integerOffset = Math.floor(Math.abs(this.fractionalOffsetY)) * Math.sign(this.fractionalOffsetY);
            this.sourceRegion.offsetY = Math.max(
                0,
                Math.min(APP.WORLD_SIZE.y - this.sourceRegion.sizeY, this.sourceRegion.offsetY + integerOffset)
            );
            this.fractionalOffsetY -= integerOffset;
            needsUpdate = true;
        }

        // At the world's sides the centre stops (centreRoom): no fraction past them (the labels and the status bar's
        // Position read it)
        if (isPanning) {
            const sr = this.sourceRegion;
            const fit = (offset, size, whole, fraction) => {
                const half = size / 2;
                return Math.max(half, Math.min(whole - half, offset + half + fraction)) - (offset + half);
            };
            this.fractionalOffsetX = fit(sr.offsetX, sr.sizeX, APP.WORLD_SIZE.x, this.fractionalOffsetX);
            this.fractionalOffsetY = fit(sr.offsetY, sr.sizeY, APP.WORLD_SIZE.y, this.fractionalOffsetY);
        }

        // Continuous per-frame zoom using the shared ZOOM_RATE constant.
        // At 60 fps the per-frame factor is ≈ 0.97 (in) / 1.0309 (out),
        // preserving the original visual zoom speed.
        // zoomViewport returns true when the integer grid changed (texture
        // needs recreation), false when only the continuous float advanced
        // (mesh scale update only — no expensive texture extraction).
        const DT_FRAME = 1 / 60;
        let needsMeshOnly = false;
        if (zoom && (this.keys['+'] || this.keys['='] || this.keys['NumpadAdd'])) {
            if (this.zoomViewport(ViewportManager.zoomFactor(-1, ZOOM_RATE, DT_FRAME))) needsUpdate = true;
            else needsMeshOnly = true;
        }
        if (zoom && (this.keys['-'] || this.keys['_'] || this.keys['NumpadSubtract'])) {
            if (this.zoomViewport(ViewportManager.zoomFactor(+1, ZOOM_RATE, DT_FRAME))) needsUpdate = true;
            else needsMeshOnly = true;
        }

        if (needsUpdate) {
            const _regional = this._isActiveSlotRegional();
            if (overBudget && this.worldData && this._anyVolumeVisible()) {
                // Tier 3: frame budget exceeded — skip the main-thread
                // extraction until the keys are released (regional slots
                // keep their own textures).
                if (!_regional) {
                    this._budgetSkippedTexture = true;
                    this._volumeTextureStale = true;
                }
                this.updateMeshScale();
            } else {
                this._budgetSkippedTexture = false;
                this.recreateTexture();
            }
            if (onNavUpdate) onNavUpdate();

            // Fire layer sync every frame during pan. Individual layers have
            // their own throttles (coastline tiles: 100ms, DEM renders: 500ms)
            // so they won't overload. The DEM mesh position (getOffsetDelta)
            // and coastline group transform are trivial and need every-frame
            // updates for fluid panning.
            if (isPanning) this._wasPanning = true;
            if (this.onViewportChanged) this.onViewportChanged();

            clearTimeout(this._idleTimer);
            this._idleTimer = setTimeout(() => {
                if (this.onIdlePrefetch) this.onIdlePrefetch(this._lastPanDx || 0, this._lastPanDy || 0);
            }, 500);
        } else if (needsMeshOnly) {
            // Continuous zoom: the float size advanced but the integer grid
            // didn't change yet. Update mesh scale + all layers (smooth
            // scaling) without the expensive texture extraction/upload.
            this.updateMeshScale();
            if (this.onViewportChanged) this.onViewportChanged();
        } else if (isPanning) {
            // Sub-pixel pan frame: reposition ALL layers so DEM, coastlines,
            // and tracking track the fractional offset every frame.  Without
            // this, single-axis pan at moveSpeed 0.5 alternates between a
            // frozen frame and a 1-pixel jump — visible 30 Hz wobble.
            // getStableGeoCenter() already includes fractional offsets, so
            // _syncDEM / coastline setViewport produce smooth sub-pixel
            // interpolation.  Expensive operations (tile re-render) are
            // guarded by the centerChanged threshold + 500 ms throttle.
            this._wasPanning = true;
            this.updateMeshScale();
            if (this.onViewportChanged) this.onViewportChanged();

            clearTimeout(this._idleTimer);
            this._idleTimer = setTimeout(() => {
                if (this.onIdlePrefetch) this.onIdlePrefetch(this._lastPanDx || 0, this._lastPanDy || 0);
            }, 500);
        } else if (this._wasPanning) {
            // First frame after pan release — final full sync so coastlines,
            // DEM, and volume mesh all align at the current position
            // (including any residual fractional offset).
            this._wasPanning = false;
            this._lastLayerSync = 0;
            // Clear DEM render throttle so the settle render fires immediately
            // (otherwise the 500ms throttle blocks the final tile render).
            if (this.onResetDEMThrottle) this.onResetDEMThrottle();
            // Flush stale texture from sync-path budget skips
            if (this._volumeTextureStale) {
                this._budgetSkippedTexture = false;
                this._volumeTextureStale = false;
                this.recreateTexture();
                if (onNavUpdate) onNavUpdate();
            } else {
                this.updateMeshScale();
            }
            if (this.onViewportChanged) this.onViewportChanged();
        } else if (this._budgetSkippedTexture && this._volumeTextureStale) {
            // Keys released after budget-throttled zoom — flush stale texture
            this._budgetSkippedTexture = false;
            this.recreateTexture();
            if (onNavUpdate) onNavUpdate();
        }
    }
}
