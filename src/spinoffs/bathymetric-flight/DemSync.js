/**
 * DemSync.js — The flight's DEM streaming: zoom choice, centre update, mesh
 * displacement and throttled tile renders for a DEMTileRenderer driven by
 * explicit geographic state, without ViewportManager or volume
 * dependencies.  TerrainScene keeps one per terrain.
 *
 * @license MIT
 */

// Minimum spacing between pan-driven CPU snapshot publications in
// syncStandaloneDEM.  Matches the 100ms cadence the atlas dirty-consume
// branch already uses.  Zoom changes are exempt and commit immediately.
const CPU_PUBLISH_MIN_INTERVAL_MS = 100;

export class DemSync {
    /**
     * Throttled renderTiles.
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

    /**
     * Sync a DEM renderer from explicit geographic state, without
     * ViewportManager or volume dependencies.  The bathymetric flight
     * owns its own geographic center and view scale.
     *
     * Zoom, atlas, throttled render (_scheduleRender) and coverage
     * computation (_demCoverage).  Returns coverage info so the caller
     * can position the mesh.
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

        // Center without auto-render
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

        // Coverage computation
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
