/**
 * LayerSync.js — Shared layer synchronization: coastline viewport/scale,
 * DEM positioning/zoom/clipping, tracking viewport/scale.
 *
 * Used by both prism-app.html and spin-off generated HTML.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../utils/Logger.js';
import { STACK_OFFSET_M, LEGACY_PLANAR_Y } from '../utils/CoordinateTransforms.js';

const log = createLogger('LayerSync');

// Minimum spacing between pan-driven CPU snapshot publications in
// syncStandaloneDEM (the bathymetric-flight path).  Matches the 100ms
// cadence the atlas dirty-consume branch already uses.  Zoom changes are
// exempt and commit immediately.
const CPU_PUBLISH_MIN_INTERVAL_MS = 100;

/** Y positions for DEM layers — S8 sea-level datum.
 * GEBCO/VGG are bathymetric DEMs whose elevation texture displaces
 * vertices up (land) or down (ocean). Baseline sits at Y=0 (sea level)
 * so the displacement renders above/below sea level naturally. A tiny
 * positive offset keeps the mesh out of z-fight with the volume top. */
const _baseMetersY = (APP) => (APP?.metersToWorldY ? APP.metersToWorldY(0) : 0);
const _gebcoMetersY = (APP) => (APP?.metersToWorldY ? APP.metersToWorldY(STACK_OFFSET_M.dem) : LEGACY_PLANAR_Y.dem);
const _vggMetersY = (APP) => (APP?.metersToWorldY ? APP.metersToWorldY(STACK_OFFSET_M.vgg) : LEGACY_PLANAR_Y.vgg);

export class LayerSync {
    /**
     * @param {Object} APP - Global APP state
     * @param {Object} viewportManager - ViewportManager instance
     */
    constructor(APP, viewportManager) {
        this.APP = APP;
        this.vm = viewportManager;

        // Wire callback so ViewportManager can reset the DEM render throttle
        // on pan release (allows settle render to fire immediately).
        if (viewportManager) {
            viewportManager.onResetDEMThrottle = () => {
                this._gebcoLastRender = 0;
                this._vggLastRender = 0;
            };
        }
    }

    /**
     * Sub-rect dims from ViewportManager — preserved as a method for
     * back-compat with prism-app.html call sites (`layerSync._computeViewportScale()`).
     */
    _computeViewportScale() {
        return this.vm.getSubRectDims();
    }

    // ====================================================================
    // COASTLINES
    // ====================================================================

    updateCoastlines() {
        const APP = this.APP;
        const { scaleX, scaleZ, lonRange, latRange } = this._computeViewportScale();

        // Derive bounds from the stable center so coastline vertices are
        // normalized against the same geographic center as the DEM. The
        // integer-quantized bounds from getEffectiveLatLonRange() jitter
        // ±0.5 data pixels, shifting coastlines relative to GEBCO.
        const center = this.vm.getStableGeoCenter();
        const lonMin = center.lon - lonRange / 2;
        const lonMax = center.lon + lonRange / 2;
        const latMin = center.lat - latRange / 2;
        const latMax = center.lat + latRange / 2;

        if (APP.coastlineRenderer) {
            APP.coastlineRenderer.setViewport(lonMin, lonMax, latMin, latMax);
            APP.coastlineRenderer.setMeshScale(scaleX, scaleZ);
        }
        if (APP.coastlineTileRenderer) {
            APP.coastlineTileRenderer.setViewport(lonMin, lonMax, latMin, latMax);
            APP.coastlineTileRenderer.setMeshScale(scaleX, scaleZ);
        }
        if (APP.geoTectonicRenderer) {
            APP.geoTectonicRenderer.setViewport(lonMin, lonMax, latMin, latMax, new THREE.Vector3(scaleX, 1, scaleZ));
        }
    }

    // ====================================================================
    // DEM + TRACKING POSITION
    // ====================================================================

    updateDEMTrackingPosition() {
        const APP = this.APP;
        const { scaleX, scaleZ, lonRange, latRange } = this._computeViewportScale();

        // Use the stable floating-point center (immune to integer-rounding
        // jitter from zoomViewport). The integer-quantized center derived
        // from sourceRegion oscillates ±0.5 data pixels each frame during
        // zoom — for UU-P07 (21°/pixel) that's ±10° of wobble.
        const stableCenter = this.vm.getStableGeoCenter();
        const viewportCenterLon = stableCenter.lon;
        const viewportCenterLat = stableCenter.lat;

        if (!APP._lastDEMCenter) APP._lastDEMCenter = { lat: 0, lon: 0 };
        if (!this._lastDEMLonRange) this._lastDEMLonRange = 0;

        // Suppress sub-pixel center jitter from zoomViewport's integer
        // rounding (Math.round(cx - sizeX/2) oscillates ±0.5 data pixels).
        // Only trigger DEM re-centering when the shift exceeds 1 data pixel
        // (a real pan, not zoom noise). For UU-P07 (17×17 grid) each data
        // pixel is ~21° — the ±10° jitter was the wobble source.
        const dLon = Math.abs(viewportCenterLon - APP._lastDEMCenter.lon);
        const dLat = Math.abs(viewportCenterLat - APP._lastDEMCenter.lat);
        const W = APP.WORLD_SIZE?.x || 1;
        const H = APP.WORLD_SIZE?.y || 1;
        const dppLon = (APP.DATA_EXTENTS?.lonMax - APP.DATA_EXTENTS?.lonMin) / W || 1;
        const dppLat = (APP.DATA_EXTENTS?.latMax - APP.DATA_EXTENTS?.latMin) / H || 1;
        const centerMoved = dLon > dppLon * 0.9 || dLat > dppLat * 0.9;

        // Also trigger when the viewport SIZE changes (zoom in/out without
        // panning).  Without this, centered zoom-out at a locked Data
        // Resolution never calls renderTiles() — the planeSize stays stuck
        // at the narrow-viewport value and tiles only fill a small patch.
        const rangeChanged = Math.abs(lonRange - this._lastDEMLonRange) > 1;

        const centerChanged = centerMoved || rangeChanged;

        // Process each DEM renderer
        this._syncDEM(
            APP.demRendererGEBCO,
            scaleX,
            scaleZ,
            lonRange,
            latRange,
            viewportCenterLat,
            viewportCenterLon,
            centerChanged,
            _gebcoMetersY(APP)
        );
        this._syncDEM(
            APP.demRendererVGG,
            scaleX,
            scaleZ,
            lonRange,
            latRange,
            viewportCenterLat,
            viewportCenterLon,
            centerChanged,
            _vggMetersY(APP)
        );

        // Only save center when tiles actually re-render. During continuous
        // per-frame panning, each frame's delta (0.25°) is below the jitter
        // threshold (0.45°). If we saved every frame, the delta never
        // accumulated past the threshold and tiles never loaded.
        if (centerChanged) {
            APP._lastDEMCenter = { lat: viewportCenterLat, lon: viewportCenterLon };
            this._lastDEMLonRange = lonRange;
        }

        // Tracking renderer — use stable bounds (same center as DEM/coastlines)
        if (APP.trackingRenderer) {
            const sLonMin = viewportCenterLon - lonRange / 2;
            const sLonMax = viewportCenterLon + lonRange / 2;
            const sLatMin = viewportCenterLat - latRange / 2;
            const sLatMax = viewportCenterLat + latRange / 2;
            APP.trackingRenderer.setViewport(sLonMin, sLonMax, sLatMin, sLatMax);
            APP.trackingRenderer.setMeshScale(scaleX, scaleZ);
            APP.trackingRenderer.updatePositions();
        }
    }

    _syncDEM(
        dem,
        volumeScaleX,
        volumeScaleZ,
        viewportLonRange,
        viewportLatRange,
        centerLat,
        centerLon,
        centerChanged,
        yPos
    ) {
        if (!dem?.planeMesh || !dem.metadata) return;

        // Spherical mode: globe tiles are self-contained (_loadGlobeTiles).
        // Planar sync (centerOnLatLon, renderTiles, mesh scale) is irrelevant
        // and can corrupt shared state during async globe tile loading.
        if (dem.projection === 'spherical') return;

        // Auto-adjust zoom — highest zoom whose planeSize covers the
        // viewport.  Manual override is honored directly — planeSize scales
        // to cover the viewport at the requested zoom (up to GPU limits).
        const maxCoverage = dem.getMaxZoomForCoverage(viewportLonRange);
        const effectiveZoom = dem._userZoom != null ? dem._userZoom : maxCoverage;
        const zoomChanged = effectiveZoom !== dem.zoom;
        if (zoomChanged) {
            dem._lastResolutionChangeTime = 0;
            dem.setZoomForProjection(effectiveZoom);
        }
        // In manual mode, viewport zoom may require planeSize to grow/shrink
        // even if the tile zoom level hasn't changed.
        if (dem._userZoom != null && !zoomChanged) {
            const optSize = dem._computeOptimalSnapshotSize();
            if (optSize !== dem.planeSize) {
                dem._lastResolutionChangeTime = 0;
                dem.setZoomForProjection(dem.zoom);
            }
        }

        // Always update DEM offset to track the viewport center precisely.
        // With the stable floating-point center from ViewportManager, this
        // offset is constant during zoom (no integer-quantization wobble).
        dem.setViewportRange(viewportLonRange, viewportLatRange);
        dem._panDx = this.vm._lastPanDx || 0;
        dem._panDy = this.vm._lastPanDy || 0;

        // Update offset to track the viewport center.
        dem._skipNextRender = true; // always skip — we control renders below
        dem.centerOnLatLon(centerLat, centerLon);

        // During pan the old atlas/texture stays visible — the mesh slides
        // via getOffsetDelta() (same mechanism that makes zoom smooth).
        // renderTiles() fires on the 500ms throttle + 150ms settle to fetch
        // missing tiles and update uniforms/texture. Zero per-frame atlas work.
        {
            const demKey = dem === this.APP.demRendererGEBCO ? '_gebcoLastRender' : '_vggLastRender';
            this._scheduleRender(dem, centerChanged, demKey);
        }

        // After a zoom change, setZoomForProjection synced _renderedOffset to
        // its own internal centerOnLatLon. Our centerOnLatLon above then
        // overwrote this.offset with a different value (viewport center vs
        // DEM's internal center). Sync _renderedOffset so getOffsetDelta()
        // returns 0 instead of a cross-zoom delta that causes a mesh jump.
        if (zoomChanged) {
            dem._renderedOffset = { x: dem.offset.x, y: dem.offset.y };
        }

        // Scale — use the RENDERED zoom level so the mesh scale matches the
        // currently-displayed texture. When zoom changes, the old texture stays
        // visible (deferred disposal) but the mosaic coordinate space changed.
        // Using the new zoom for scale would squish/stretch the old texture.
        // Once _renderTilesInternal settles with new tiles, _renderedZoom
        // catches up and the scale snaps to the correct value atomically.
        const cov = this._demCoverage(dem);
        const demLonCoverage = cov.lon;
        const demLatCoverage = cov.lat;
        const { planeSize } = dem;
        const demScaleX = volumeScaleX * (demLonCoverage / viewportLonRange);
        const demScaleZ = volumeScaleZ * (demLatCoverage / viewportLatRange);
        // Use the geometry's actual physical size (may differ from planeSize
        // when the texture grew but the geometry was not rebuilt).
        const geoSize = dem._geoPhysSize ?? planeSize;
        const effectiveScale = 1 / geoSize;

        // Horizontal (X/Z after rotation) tracks viewport coverage. Vertical
        // (local Z → world Y after −π/2 about X) is pinned to 1.0 so the
        // metres→world-Y ratio collapses to `rescaleY` alone and stays equal
        // to the volume slot's depth scale across viewport zoom (depth-glue).
        dem.planeMesh.scale.set(demScaleX * effectiveScale, demScaleZ * effectiveScale, 1.0);

        // Sync mesh geographic bounds for WMS overlay remapping. Computed
        // HERE (not in onRenderComplete) so it uses the same scaleZoom as
        // the mesh scale — both stay in sync on every frame. If set from
        // onRenderComplete (async), meshGeoBounds updates 1-3 frames before
        // the mesh scale catches up → wrong geographic mapping → flicker.
        if (dem.setMeshGeoBounds) {
            dem.setMeshGeoBounds({
                west: centerLon - demLonCoverage / 2,
                east: centerLon + demLonCoverage / 2,
                south: centerLat - demLatCoverage / 2,
                north: centerLat + demLatCoverage / 2,
            });
        }

        // Position offset
        let posX = 0;
        let posZ = 0;
        if (typeof dem.getOffsetDelta === 'function') {
            const delta = dem.getOffsetDelta();
            posX = delta.dx * (demScaleX / planeSize);
            posZ = delta.dy * (demScaleZ / planeSize);
        }
        dem.planeMesh.position.set(posX, yPos, posZ);

        // Viewport clipping — clips DEM overflow beyond the data viewport
        // (removes the light-blue undisplaced bands beyond ±90° latitude).
        if (typeof dem.setViewportClipping === 'function') {
            dem.setViewportClipping(true, -volumeScaleX / 2, volumeScaleX / 2, -volumeScaleZ / 2, volumeScaleZ / 2);
        }
    }

    // ====================================================================
    // SHARED DEM HELPERS
    // ====================================================================

    /**
     * Throttled renderTiles.
     * Used by both _syncDEM and syncStandaloneDEM.
     * @private
     * @param {Object} dem
     * @param {boolean} trigger - whether to attempt render
     * @param {string} renderTimeKey - instance property for throttle state
     * @returns {boolean} true if renderTiles was called
     */
    _scheduleRender(dem, trigger, renderTimeKey) {
        if (!trigger) return false;
        const now = performance.now();
        if (!this[renderTimeKey] || now - this[renderTimeKey] >= 500) {
            this[renderTimeKey] = now;
            dem.renderTiles();
            return true;
        }
        return false;
    }

    /**
     * Compute DEM geographic coverage at the current rendered zoom.
     * Shared between _syncDEM and syncStandaloneDEM.
     * @private
     */
    _demCoverage(dem) {
        const ar = dem.metadata.width / dem.metadata.height;
        const scaleZoom = dem._renderedZoom ?? dem.zoom;
        const mosaicSize = dem.tileSize * Math.pow(2, scaleZoom);
        return {
            lon: (dem.planeSize / mosaicSize) * 360,
            lat: (dem.planeSize / mosaicSize) * 180 * ar,
            mosaicSize,
            scaleZoom,
            ar,
        };
    }

    // ====================================================================
    // STANDALONE DEM SYNC (bathymetric flight)
    // ====================================================================

    /**
     * Sync a DEM renderer from explicit geographic state, without
     * ViewportManager or volume dependencies.  Used by the bathymetric
     * flight spin-off, which owns its own geographic center and view scale.
     *
     * Shares zoom, atlas, throttled render, and coverage computation with
     * _syncDEM via _scheduleRender and _demCoverage helpers.  Returns
     * coverage info so the caller can position the mesh.
     *
     * @param {Object} dem - DEMTileRenderer instance
     * @param {number} centerLat - degrees
     * @param {number} centerLon - degrees
     * @param {number} viewLonRange - longitude degrees the flight wants to display
     * @param {number} viewLatRange - latitude degrees the flight viewport covers
     * @param {number} [viewScale] - flight viewScale (when provided, enables
     *   stable-target mode: zoom is re-evaluated only on viewScale change,
     *   not on pan-induced lodRange fluctuation)
     * @returns {{ demLonCoverage:number, demLatCoverage:number,
     *             offsetDelta:{dx:number,dy:number},
     *             effectiveZoom:number, zoomChanged:boolean }|null}
     */
    syncStandaloneDEM(dem, centerLat, centerLon, viewLonRange, viewLatRange, viewScale) {
        if (!dem?.planeMesh || !dem.metadata) return null;
        if (dem.projection === 'spherical') return null;

        // Stable-target mode: when viewScale is provided, dem.zoom is the
        // target authority.  Re-evaluate only on viewScale change or first
        // call (init), never during pan.  This prevents lodRange oscillation
        // at latitude boundaries from causing mesh scale jumps.
        let effectiveZoom, zoomChanged;
        if (viewScale !== undefined) {
            dem._targetLocked = true;
            const scaleChanged = this._saLastViewScale !== undefined
                ? Math.abs(viewScale - this._saLastViewScale) > 1e-9
                : true; // first call
            if (scaleChanged) {
                this._saLastViewScale = viewScale;
                effectiveZoom = dem.getMaxZoomForCoverage(viewLonRange);
                zoomChanged = effectiveZoom !== dem.zoom;
            } else {
                effectiveZoom = dem.zoom;
                zoomChanged = false;
            }
        } else {
            // Legacy path: re-evaluate zoom every call (original behaviour)
            effectiveZoom = dem.getMaxZoomForCoverage(viewLonRange);
            zoomChanged = effectiveZoom !== dem.zoom;
        }

        if (zoomChanged) {
            dem._lastResolutionChangeTime = 0;
            dem.setZoomForProjection(effectiveZoom);
        }

        dem.setViewportRange(viewLonRange, viewLatRange);

        // Center without auto-render (same as _syncDEM)
        dem._skipNextRender = true;
        dem.centerOnLatLon(centerLat, centerLon);

        // Stable-target immediate publication: after centering at the new
        // zoom, commit with parent fallback at the target's coverage from
        // frame 1.  Prevents showing the old zoom's wider coverage before
        // tiles arrive.  Scoped to stable-target callers only — legacy
        // five-argument path uses cold-LOD mesh displacement instead.
        let immediateCommit = false;
        if (zoomChanged && dem._targetLocked && dem.useAtlas && dem._tileAtlas) {
            immediateCommit = dem.updateAtlasView({ withParents: true });
        }

        // Flight-opt-in origin-change publication: when the snapped
        // mosaicOrigin would change (pan exceeded one vertex stride),
        // commit the cached target/parents so the mesh displacement is
        // only the sub-stride residual from the new anchor, not a
        // growing gap from the old one.  No per-frame cost when
        // stationary (origin unchanged).  Preserves stale-response
        // guards and existing dirty cadence for tile arrivals.
        if (!immediateCommit && dem._targetLocked && dem.useAtlas && dem._tileAtlas && dem.metadata) {
            const mo = dem.planeMaterial?.uniforms?.mosaicOrigin?.value;
            if (mo) {
                const ms = (dem.tileSize * (1 << dem.zoom)) / dem.metadata.width;
                const ax = Math.round((dem.alignmentOffset?.x || 0) * ms);
                const ay = Math.round((dem.alignmentOffset?.y || 0) * ms);
                const desiredMoX = dem._snapMosaicOrigin(-dem.offset.x + ax);
                const desiredMoY = dem._snapMosaicOrigin(-dem.offset.y + ay);
                if (desiredMoX !== mo.x || desiredMoY !== mo.y) {
                    immediateCommit = dem.updateAtlasView({ withParents: true });
                }
            }
        }

        // Dirty consumption: tiles cached by _fetchTilesRaw, prefetch, or
        // GL-not-ready retry since the last commit.  Cadence-gated at 100ms
        // to prevent per-frame callback churn while still converging.
        // Immediate explicit-target commits (zoomChanged above) are exempt.
        if (dem._targetLocked && dem._atlasCommitDirty) {
            const now = performance.now();
            if (!this._saDirtyConsumeTime || now - this._saDirtyConsumeTime >= 100) {
                this._saDirtyConsumeTime = now;
                if (dem.useAtlas) {
                    dem.updateAtlasView();
                } else if (dem.publishCachedCPUView) {
                    dem.publishCachedCPUView();
                }
            }
        }

        // Center-change detection (proportional threshold for streaming)
        if (!this._saRenderedCenter) this._saRenderedCenter = { lat: 0, lon: 0 };
        if (!this._saRenderedRange) this._saRenderedRange = 0;
        const threshold = Math.max(0.001, viewLonRange * 0.001);
        const dLon = Math.abs(centerLon - this._saRenderedCenter.lon);
        const dLat = Math.abs(centerLat - this._saRenderedCenter.lat);
        const rangeChanged = Math.abs(viewLonRange - this._saRenderedRange) > 0.5;
        const centerChanged = dLon > threshold || dLat > threshold || rangeChanged;

        // CPU path publication: when not using atlas and the snapshot
        // domain would shift or zoom changed, synchronously re-assemble
        // from cache.  Assigns immediateCommit so the zoom fallback
        // does not fabricate a stale _renderedOffset.
        if (!immediateCommit && dem._targetLocked && !dem.useAtlas && dem.metadata && dem._renderedOffset) {
            const renderedZoomMismatch = (dem._renderedZoom ?? dem.zoom) !== dem.zoom;
            const desiredSnX = Math.round(-dem.offset.x);
            const desiredSnY = Math.round(-dem.offset.y);
            const committedSnX = Math.round(-dem._renderedOffset.x);
            const committedSnY = Math.round(-dem._renderedOffset.y);
            const originMoved = desiredSnX !== committedSnX || desiredSnY !== committedSnY;
            // A level change must commit on the spot — otherwise a frame
            // renders at the wrong zoom.  A pure pan does not: it only
            // shifts the sampling window, and the mesh transform already
            // carries the residual, so it is cadence-gated like the atlas
            // branch above.  Ungated, this ran a full snapshot resample +
            // texture upload EVERY frame while moving, which is O(planeSize²)
            // and saturates the main thread at large mosaics.
            const urgent = zoomChanged || renderedZoomMismatch;
            if (urgent || originMoved) {
                const now = performance.now();
                const due = urgent || !this._saCpuPublishTime ||
                    (now - this._saCpuPublishTime) >= CPU_PUBLISH_MIN_INTERVAL_MS;
                if (due && dem.publishCachedCPUView) {
                    this._saCpuPublishTime = now;
                    immediateCommit = dem.publishCachedCPUView();
                }
            }
        }

        // Only save center when renderTiles actually fires, so movement
        // accumulates against the last rendered position until the next
        // 500ms window.  Prevents skipping final tile requests.
        const rendered = this._scheduleRender(
            dem, centerChanged || zoomChanged, '_saRender');
        if (rendered) {
            this._saRenderedCenter = { lat: centerLat, lon: centerLon };
            this._saRenderedRange = viewLonRange;
        }

        // After a zoom change (legacy cold-LOD path), sync _renderedOffset
        // so getOffsetDelta() returns 0 instead of a cross-zoom delta that
        // causes a mesh jump.  Skip when immediate commit occurred —
        // updateAtlasView already set _renderedOffset from the committed
        // mosaicOrigin with proper lattice snapping.
        if (zoomChanged && !immediateCommit && !dem._targetLocked) {
            // Legacy five-argument callers: approximate _renderedOffset at
            // the new zoom so getOffsetDelta() returns 0 after a zoom
            // change that didn't go through stable-target publication.
            dem._renderedOffset = { x: dem.offset.x, y: dem.offset.y };
        }

        // Coverage computation — shared with _syncDEM via helper
        const cov = this._demCoverage(dem);
        const degPerPix = cov.lon / dem.planeSize;

        // Presentation offset: how much the mesh must shift so the
        // correct terrain sample appears under the fixed camera.
        //
        // Warm case (renderedZoom === zoom): getOffsetDelta() gives the
        // sub-pixel residual from integer mosaicOrigin rounding — offset
        // and _renderedOffset are in the same zoom's coordinate space.
        //
        // Cold-LOD (renderedZoom !== zoom): the shader still displays
        // tiles at renderedZoom while the requested zoom differs.
        // getOffsetDelta() mixes zoom-space pixels (offset at requested
        // zoom vs _renderedOffset set by setZoomForProjection), so
        // derive the mesh displacement directly from mosaicOrigin — the
        // actual committed atlas sampling position — via metadata
        // conversion.  This preserves integer rounding residuals and
        // tracks the desired centre across frames without fabricating
        // _renderedOffset.
        const renderedZoom = dem._renderedZoom ?? dem.zoom;
        let offsetDelta;

        // Cold-LOD path: derive displacement from committed atlas origin.
        // Guard mosaicOrigin — absent on CPU material; fall through to
        // warm path when unavailable.
        const mo = renderedZoom !== dem.zoom
            ? dem.planeMaterial?.uniforms?.mosaicOrigin?.value
            : null;

        if (mo) {
            const ps = dem.planeSize;
            const MS = cov.mosaicSize;
            const scale = MS / dem.metadata.width;
            const oY = (MS - dem.metadata.height * scale) / 2;

            // Strip alignment offset (typically zero for standalone DEM)
            const ax = Math.round((dem.alignmentOffset?.x || 0) * scale);
            const ay = Math.round((dem.alignmentOffset?.y || 0) * scale);

            // Mosaic pixel at the mesh centre (renderedZoom space)
            const cpx = (mo.x - ax) + ps / 2;
            const cpy = (mo.y - ay) + ps / 2;

            // Invert centerOnLatLon: mosaic pixel → geographic
            const col = cpx / scale;
            const row = (cpy - oY) / scale;
            const sourceLon = dem.metadata.minX + col * dem.metadata.resX;
            const sourceLat = dem.metadata.maxY + row * dem.metadata.resY;

            // source → desired displacement, nearest world copy
            let dLon = sourceLon - centerLon;
            while (dLon > 180) dLon -= 360;
            while (dLon < -180) dLon += 360;
            let dLat = centerLat - sourceLat;
            if (dem._wrapLatitude) {
                while (dLat > 90) dLat -= 180;
                while (dLat < -90) dLat += 180;
            }

            offsetDelta = {
                dx: dLon / degPerPix,
                dy: dLat / degPerPix,
            };
        } else {
            offsetDelta = dem.getOffsetDelta
                ? dem.getOffsetDelta() : { dx: 0, dy: 0 };
            if (dem._wrapLatitude) {
                // Phase-preserving rebase normalisation: centerOnLatLon
                // strips whole L periods from pixel coords.  When the
                // camera crosses a period boundary the offset jumps
                // by L; unwrap so the mesh displacement stays continuous.
                const L = Math.max(dem.planeSize, cov.mosaicSize);
                while (offsetDelta.dx > L / 2) offsetDelta.dx -= L;
                while (offsetDelta.dx < -L / 2) offsetDelta.dx += L;
                while (offsetDelta.dy > L / 2) offsetDelta.dy -= L;
                while (offsetDelta.dy < -L / 2) offsetDelta.dy += L;
            } else {
                // Dateline normalization: centerOnLatLon jumps offset by
                // ~mosaicWidth when longitude crosses ±180°.  Normalize
                // to the nearest world copy (cold-LOD dLon wrap).
                const mw = cov.mosaicSize;
                while (offsetDelta.dx > mw / 2) offsetDelta.dx -= mw;
                while (offsetDelta.dx < -mw / 2) offsetDelta.dx += mw;
            }
        }

        const atlasLon = centerLon + offsetDelta.dx * degPerPix;
        const atlasLat = centerLat - offsetDelta.dy * degPerPix;

        if (dem.setMeshGeoBounds) {
            dem.setMeshGeoBounds({
                west: atlasLon - cov.lon / 2,
                east: atlasLon + cov.lon / 2,
                south: atlasLat - cov.lat / 2,
                north: atlasLat + cov.lat / 2,
            });
        }

        return {
            demLonCoverage: cov.lon,
            demLatCoverage: cov.lat,
            offsetDelta,
            degPerPix,
            effectiveZoom,
            zoomChanged,
        };
    }
}
