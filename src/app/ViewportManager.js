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
        this.moveSpeed = APP.moveSpeed ?? 0.5;
        this._zoomCenter = APP._zoomCenter ?? null;

        // ── Volume world data (normalized Float32Array, previously APP.worldData) ──
        this._worldData = null;

        // ── Tier 2: ViewportWorker (off-main-thread extraction) ──
        this._viewportWorker = null;
        this._workerSeq = 0;
        this._pendingExtractDims = null;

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

        // Expose coordinate helpers on APP for external access
        APP.viewportManager = this;
        APP.xToLon = (x) => this.xToLon(x);
        APP.yToLat = (y) => this.yToLat(y);

        // Callback fired after recreateTexture completes.
        // Wired by the host (prism-app or spin-off) to sync dependent layers.
        this.onViewportChanged = null;
    }

    // ── worldData getter/setter — lazy-syncs with ViewportWorker ──
    // The setter marks data as needing sync; the actual transfer to the
    // worker happens on the first _requestWorkerExtract call. This
    // handles callers that assign an empty array then fill it in-place
    // (e.g. AppInitializer) — the worker always gets populated data.
    get worldData() {
        return this._worldData;
    }
    set worldData(val) {
        this._worldData = val;
        this._workerNeedsData = true;
        if (!val && this._viewportWorker) {
            this._viewportWorker.postMessage({ type: 'clear' });
            this._workerNeedsData = false;
        }
    }

    // ====================================================================
    // TIER 2: VIEWPORT WORKER (off-main-thread extraction)
    // ====================================================================

    initViewportWorker() {
        try {
            this._viewportWorker = new Worker('src/workers/viewportWorker.js');
            this._viewportWorker.onmessage = (e) => this._onWorkerMessage(e.data);
            this._viewportWorker.onerror = () => {
                log.warn('ViewportWorker failed, falling back to main-thread extraction');
                this._viewportWorker = null;
            };
            if (this._worldData) this._sendWorldDataToWorker();
            log.info('ViewportWorker initialized');
        } catch (err) {
            log.warn('ViewportWorker unavailable:', err.message);
        }
    }

    _sendWorldDataToWorker() {
        if (!this._viewportWorker || !this._worldData) return;
        const copy = this._worldData.buffer.slice(0);
        this._viewportWorker.postMessage(
            {
                type: 'setWorldData',
                buffer: copy,
                worldW: this.APP.WORLD_SIZE.x,
                worldH: this.APP.WORLD_SIZE.y,
            },
            [copy]
        );
    }

    /** True when the active volume slot has pre-loaded regional data that
     *  must not be overwritten by worldData extraction. */
    _isActiveSlotRegional() {
        const vr = this.APP.volumeRenderer;
        const slot = vr?._datasetSlots?.get(vr?._activeDatasetId);
        return slot?.viewportGeo != null;
    }

    _requestWorkerExtract() {
        // Lazy sync: send worldData to worker on first extract after change.
        // postMessage ordering guarantees the worker processes setWorldData
        // before the extract request that follows it.
        if (this._workerNeedsData) {
            this._sendWorldDataToWorker();
            this._workerNeedsData = false;
        }
        const seq = ++this._workerSeq;
        const { offsetX, offsetY, offsetZ, sizeX, sizeY, sizeZ } = this.sourceRegion;
        this._viewportWorker.postMessage({
            type: 'extract',
            offsetX,
            offsetY,
            offsetZ,
            sizeX,
            sizeY,
            sizeZ,
            seq,
        });
        this._pendingExtractDims = { sizeX, sizeY, sizeZ, seq };
    }

    _onWorkerMessage(msg) {
        if (msg.type === 'extracted') {
            const pending = this._pendingExtractDims;
            if (!pending || msg.seq !== pending.seq) return;
            if (this._isActiveSlotRegional()) return; // don't overwrite regional textures
            const viewportData = new Float32Array(msg.buffer);
            if (this.APP.volumeRenderer) {
                this.APP.volumeRenderer.createPlanarTexture(viewportData, pending.sizeX, pending.sizeY, pending.sizeZ);
            }
        }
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
     * Geographic bounds of current viewport, clamped to world bounds.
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
     * Returned shape matches LayerSync._computeViewportScale's contract.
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

        const xf0 = ((lonMin - dataLonMin) / lonRangeFull) * W;
        const xf1 = ((lonMax - dataLonMin) / lonRangeFull) * W;
        const yfTop = ((dataLatMax - latMax) / latRangeFull) * H;
        const yfBottom = ((dataLatMax - latMin) / latRangeFull) * H;
        const xfMin = Math.min(xf0, xf1);
        const xfMax = Math.max(xf0, xf1);
        const yfMin = Math.min(yfTop, yfBottom);
        const yfMax = Math.max(yfTop, yfBottom);

        // Clamp to valid grid indices and derive inclusive-cell coverage.
        // Math.ceil on the upper bound + subtraction gives the count of cells
        // that overlap the requested region — mid-cell uppers gain one over
        // plain subtraction, boundary uppers stay aligned.
        const xMin = Math.max(0, Math.floor(xfMin));
        const xMaxExcl = Math.min(W, Math.ceil(xfMax));
        const yMin = Math.max(0, Math.floor(yfMin));
        const yMaxExcl = Math.min(H, Math.ceil(yfMax));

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
        // Volume texture extraction — only when worldData + renderer exist
        if (this.worldData && this.APP.volumeRenderer) {
            // Skip the expensive extraction + GPU upload when no volume is
            // visible. The 4.2MB copy + 16MB texture upload was consuming
            // the entire 16.67ms frame budget even when UU-P07 was hidden.
            // Mark texture stale so it rebuilds when a volume becomes visible.
            //
            // Also skip when the ACTIVE dataset is regional (has viewportGeo):
            // regional volumes have pre-loaded textures that must NOT be
            // overwritten with worldData. createPlanarTexture routes through
            // setVolumeTexture → setDatasetTexture(_activeDatasetId), so it
            // would destroy the MEDSEA slot's texture with sat_world data.
            if (!this._isActiveSlotRegional() && this._anyVolumeVisible()) {
                const res = this.getTextureResolution();
                // Skip worker when resolution override is active — the
                // subsampled main-thread extraction is fast (fewer elements)
                // and avoids having to modify the worker protocol.
                if (this._viewportWorker && !this.hasResolutionOverride()) {
                    this._requestWorkerExtract();
                } else {
                    // Invalidate any in-flight worker result so it can't
                    // overwrite this main-thread texture with full-res data.
                    this._pendingExtractDims = null;
                    const viewportData = this.extractViewportData();
                    if (viewportData) {
                        this.APP.volumeRenderer.createPlanarTexture(viewportData, res.x, res.y, res.z);
                    }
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
     * Scale + position the volume mesh so its altitude range sits in the
     * world's new sea-level-anchored Y axis (Operation Sea Level Datum, S8).
     *
     * The X/Z scale still derives from the viewport's geographic aspect
     * ratio (unchanged). The mesh's depth axis (local Z, world Y after
     * the PI/2 X-rotation) AND its world-Y position now both derive from
     * the active dataset's `dataMetadata.bounds.depth = [topAltM, bottomAltM]`:
     *   scale-on-depth-axis = |topAlt - bottomAlt| * WORLD_Y_PER_METER
     *   position.y          = midAlt               * WORLD_Y_PER_METER
     * so the mesh's top lands at Y=topAlt*k and bottom at Y=bottomAlt*k.
     * UU-P07 ([-5000, -2815000] m) sits entirely below Y=0 with its
     * top at -5 km; NCOM ([0, -5000] m) is a thin slab hugging Y=0.
     */
    updateMeshScale() {
        const APP = this.APP;
        if (!APP.volumeRenderer) return;

        const { scaleX, scaleZ, lonRange, latRange } = this.getSubRectDims();
        const stableCenter = this.getStableGeoCenter();

        // Sub-pixel pan compensation: the texture is centered on the
        // integer-quantized grid (offsetX + sizeX/2) but the mesh and all
        // other layers track stableCenter (which includes fractionalOffset).
        // Shift the mesh so the texture content aligns with stableCenter.
        const csX = this._continuousSizeX;
        const csY = this._continuousSizeY;
        const shiftX = csX > 0 ? (-this.fractionalOffsetX / csX) * scaleX : 0;
        const shiftZ = csY > 0 ? (-this.fractionalOffsetY / csY) * scaleZ : 0;

        // Unified elevation exaggeration. Every volumetric slot uses the
        // global surface/depth exag sliders from the Elevation folder.
        // Positive altitudes get surfExag, negative get depthExag.
        const surfExag = Number.isFinite(APP.elevationExaggerationSurface) ? APP.elevationExaggerationSurface : 1;
        const depthExag = Number.isFinite(APP.elevationExaggerationDepth) ? APP.elevationExaggerationDepth : 1;

        // S8.2 slot pool: every registered volumetric dataset gets its
        // X/Z scale from the shared viewport aspect, but its local-Z
        // depth scale + world-Y position from its OWN altBounds. So
        // Spakman's 2820 km mantle and NCOM's 5 km slab coexist with
        // accurate sea-level anchoring. Falls back to the active-dataset
        // path when there are no registered slots yet (e.g. pre-boot).
        //
        // Regional/streamed volumes (slot.viewportGeo) keep their mesh
        // pinned to a fixed geographic extent — they scale and translate
        // relative to the current viewport instead of filling it, so
        // panning/zooming moves them correctly like DEM/coastlines.
        const slots = APP.volumeRenderer._datasetSlots;
        if (slots && slots.size > 0) {
            for (const slot of slots.values()) {
                if (!slot.meshPlanar) continue;
                const alt = slot.altBounds || this._depthAltBoundsForActiveDataset();
                const topExag = alt.topM >= 0 ? surfExag : depthExag;
                const botExag = alt.bottomM >= 0 ? surfExag : depthExag;
                const topWorld = alt.topM * APP.WORLD_Y_PER_METER * topExag;
                const botWorld = alt.bottomM * APP.WORLD_Y_PER_METER * botExag;
                const depthScale = Math.abs(topWorld - botWorld);
                // Visual gap: when topM < 0 the linear gap from sea level
                // is sub-pixel for deep volumes (5 km / 2820 km ≈ 0.18%).
                // Ensure a minimum visible gap of 0.8% of mesh height so
                // the volume visibly starts below the surface/coastline.
                const linearGap = alt.topM < 0 ? Math.abs(topWorld) : 0;
                const minGap = depthScale * 0.008;
                const extraGap = linearGap < minGap ? minGap - linearGap : 0;
                const midWorldY = (topWorld + botWorld) / 2 - extraGap;

                // Store for depth ruler alignment (same shift)
                slot._visualGapOffset = extraGap;

                const vg = slot.viewportGeo;
                if (vg?.lon && vg?.lat && lonRange > 0 && latRange > 0) {
                    // Regional volume: position within the viewport
                    const slotLonRange = vg.lon[1] - vg.lon[0];
                    const slotLatRange = vg.lat[1] - vg.lat[0];
                    const slotCenterLon = (vg.lon[0] + vg.lon[1]) / 2;
                    const slotCenterLat = (vg.lat[0] + vg.lat[1]) / 2;
                    const sx = (slotLonRange / lonRange) * scaleX;
                    const sz = (slotLatRange / latRange) * scaleZ;
                    const px = ((slotCenterLon - stableCenter.lon) / lonRange) * scaleX;
                    const pz = ((stableCenter.lat - slotCenterLat) / latRange) * scaleZ;
                    slot.meshPlanar.scale.set(sx, sz, depthScale || APP.VOLUME_SCALE.y);
                    slot.meshPlanar.position.set(px, midWorldY, pz);
                } else {
                    // Full-viewport volume (e.g. UU-P07): fill the viewport.
                    // shiftX/Z aligns the integer-quantized texture content
                    // with the sub-pixel stableCenter that other layers use.
                    slot.meshPlanar.scale.set(scaleX, scaleZ, depthScale || APP.VOLUME_SCALE.y);
                    slot.meshPlanar.position.set(shiftX, midWorldY, shiftZ);
                }

                // Spherical: update depth radii + geo bounds.
                // Use raw Earth proportions — planar exaggeration does NOT apply
                // to the spherical shell (the 44% thickness is already visible).
                const ms = slot.materialSpherical;
                if (ms) {
                    const EARTH_R_M = 6_371_000;
                    const oR = 1.0 + (alt.topM / EARTH_R_M);
                    const iR = 1.0 + (alt.bottomM / EARTH_R_M);
                    ms.uniforms.outerRadius.value = oR;
                    ms.uniforms.innerRadius.value = iR;
                    if (vg?.lon && vg?.lat) {
                        const DEG = Math.PI / 180;
                        ms.uniforms.geoLonMin.value = vg.lon[0] * DEG;
                        ms.uniforms.geoLonMax.value = vg.lon[1] * DEG;
                        ms.uniforms.geoLatMin.value = vg.lat[0] * DEG;
                        ms.uniforms.geoLatMax.value = vg.lat[1] * DEG;
                    }
                }
            }
            APP.volumeRenderer.invalidateUniforms?.();
            return;
        }

        // Legacy fallback — pre-S8.2 call sites still expect scaling
        // through the top-level meshPlanar pointer.
        if (!APP.volumeRenderer.meshPlanar) return;
        const alt = this._depthAltBoundsForActiveDataset();
        const topExag = alt.topM >= 0 ? surfExag : depthExag;
        const botExag = alt.bottomM >= 0 ? surfExag : depthExag;
        const topWorld = alt.topM * APP.WORLD_Y_PER_METER * topExag;
        const botWorld = alt.bottomM * APP.WORLD_Y_PER_METER * botExag;
        const depthScale = Math.abs(topWorld - botWorld);
        const midWorldY = (topWorld + botWorld) / 2;
        APP.volumeRenderer.meshPlanar.scale.set(scaleX, scaleZ, depthScale || APP.VOLUME_SCALE.y);
        APP.volumeRenderer.meshPlanar.position.set(shiftX, midWorldY, shiftZ);
        APP.volumeRenderer.invalidateUniforms?.();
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

        const ds =
            (pm.activeDatasetId && pm.getDataset(pm.activeDatasetId)) ||
            (pm.volumeDatasetId && pm.getDataset(pm.volumeDatasetId)) ||
            null;
        const depth = ds?.dataMetadata?.bounds?.depth;
        if (!Array.isArray(depth) || depth.length !== 2) return fallback;
        if (!Number.isFinite(depth[0]) || !Number.isFinite(depth[1])) return fallback;

        return { topM: depth[0], bottomM: depth[1] };
    }

    /**
     * @deprecated S8: kept as a thin wrapper so any lingering caller still
     * resolves to the post-altitude scale. Prefer `updateMeshScale()` which
     * now handles both scale and position in one pass.
     */
    _depthScaleForActiveDataset() {
        const APP = this.APP;
        const alt = this._depthAltBoundsForActiveDataset();
        const span = Math.abs(alt.topM - alt.bottomM) * APP.WORLD_Y_PER_METER;
        return span || APP.VOLUME_SCALE.y;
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
        // otherwise compute from current viewport. Panning resets this.
        if (!this._zoomCenter) {
            this._zoomCenter = {
                x: this.sourceRegion.offsetX + this.sourceRegion.sizeX / 2,
                y: this.sourceRegion.offsetY + this.sourceRegion.sizeY / 2,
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

        this.fractionalOffsetX = 0;
        this.fractionalOffsetY = 0;

        log.info('Zoom applied:', { factor, size: [newSizeX, newSizeY] });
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
     */
    processKeyboardInput(onNavUpdate) {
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
        let isPanning = false;
        let panDx = 0,
            panDy = 0;
        if (this.keys['ArrowRight']) {
            this.fractionalOffsetX += this.moveSpeed;
            this._zoomCenter = null;
            isPanning = true;
            panDx = 1;
        }
        if (this.keys['ArrowLeft']) {
            this.fractionalOffsetX -= this.moveSpeed;
            this._zoomCenter = null;
            isPanning = true;
            panDx = -1;
        }
        if (this.keys['ArrowUp']) {
            this.fractionalOffsetY -= this.moveSpeed;
            this._zoomCenter = null;
            isPanning = true;
            panDy = 1;
        }
        if (this.keys['ArrowDown']) {
            this.fractionalOffsetY += this.moveSpeed;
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

        // Continuous per-frame zoom using the shared ZOOM_RATE constant.
        // At 60 fps the per-frame factor is ≈ 0.97 (in) / 1.0309 (out),
        // preserving the original visual zoom speed.
        // zoomViewport returns true when the integer grid changed (texture
        // needs recreation), false when only the continuous float advanced
        // (mesh scale update only — no expensive texture extraction).
        const DT_FRAME = 1 / 60;
        let needsMeshOnly = false;
        if (this.keys['+'] || this.keys['='] || this.keys['NumpadAdd']) {
            if (this.zoomViewport(ViewportManager.zoomFactor(-1, ZOOM_RATE, DT_FRAME))) needsUpdate = true;
            else needsMeshOnly = true;
        }
        if (this.keys['-'] || this.keys['_'] || this.keys['NumpadSubtract']) {
            if (this.zoomViewport(ViewportManager.zoomFactor(+1, ZOOM_RATE, DT_FRAME))) needsUpdate = true;
            else needsMeshOnly = true;
        }

        if (needsUpdate) {
            const _regional = this._isActiveSlotRegional();
            if (overBudget && this._anyVolumeVisible()) {
                // Tier 3: frame budget exceeded — skip the expensive
                // main-thread extraction, but if a worker is available
                // fire the request anyway: the worker runs off-thread
                // and its response will upload the texture between
                // animation frames, keeping the volume data fresh
                // during sustained panning.
                // Skip entirely for regional slots — their textures are immutable.
                // Also skip worker when resolution override is active (same
                // as recreateTexture — subsampled main-thread path is used).
                if (!_regional && this._viewportWorker && !this.hasResolutionOverride()) {
                    this._requestWorkerExtract();
                    this._volumeTextureStale = false;
                } else if (!_regional) {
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
