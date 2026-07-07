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

const log = createLogger('LayerSync');

/** Y positions for DEM layers — S8 sea-level datum.
 * GEBCO/VGG are bathymetric DEMs whose elevation texture displaces
 * vertices up (land) or down (ocean). Baseline sits at Y=0 (sea level)
 * so the displacement renders above/below sea level naturally. A tiny
 * positive offset keeps the mesh out of z-fight with the volume top. */
const _baseMetersY = (APP) => (APP?.metersToWorldY ? APP.metersToWorldY(0) : 0);
const _gebcoMetersY = (APP) => (APP?.metersToWorldY ? APP.metersToWorldY(0.5) : 0.251);
const _vggMetersY = (APP) => (APP?.metersToWorldY ? APP.metersToWorldY(1.0) : 0.252);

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
        viewportManager.onResetDEMThrottle = () => {
            this._gebcoLastRender = 0;
            this._vggLastRender = 0;
        };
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
        if (centerChanged) {
            // Atlas fast-path: remap cached tiles every frame (no fetch, no abort).
            // The full renderTiles() still fires at 500ms to fetch missing tiles.
            if (dem.useAtlas) dem.updateAtlasView();

            const now = performance.now();
            const demKey = dem === this.APP.demRendererGEBCO ? '_gebcoLastRender' : '_vggLastRender';
            if (!this[demKey] || now - this[demKey] >= 500) {
                this[demKey] = now;
                dem.renderTiles();
            }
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
        const { planeSize, tileSize } = dem;
        const scaleZoom = dem._renderedZoom ?? dem.zoom;
        const mosaicSize = tileSize * Math.pow(2, scaleZoom);
        const demLonCoverage = (planeSize / mosaicSize) * 360;
        const aspectRatio = dem.metadata.width / dem.metadata.height;
        const demLatCoverage = (planeSize / mosaicSize) * 180 * aspectRatio;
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
}
