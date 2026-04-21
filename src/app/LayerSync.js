/**
 * LayerSync.js — Shared layer synchronization: coastline viewport/scale,
 * DEM positioning/zoom/clipping, tracking viewport/scale.
 *
 * Used by both prism-app.html and spin-off generated HTML.
 *
 * @license MIT
 */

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
    }

    /**
     * Compute volume mesh scale from current viewport aspect ratio.
     * Returns { scaleX, scaleZ, lonMin, lonMax, latMin, latMax, lonRange, latRange }.
     */
    _computeViewportScale() {
        const APP = this.APP;
        const lonMin = this.vm.xToLon(this.vm.sourceRegion.offsetX);
        const lonMax = this.vm.xToLon(this.vm.sourceRegion.offsetX + this.vm.sourceRegion.sizeX - 1);
        const latMax = this.vm.yToLat(this.vm.sourceRegion.offsetY);
        const latMin = this.vm.yToLat(this.vm.sourceRegion.offsetY + this.vm.sourceRegion.sizeY - 1);
        const lonRange = lonMax - lonMin;
        const latRange = latMax - latMin;
        const geoAR = lonRange / latRange;
        const meshAR = APP.VOLUME_SCALE.x / APP.VOLUME_SCALE.z;
        let scaleX, scaleZ;
        if (geoAR > meshAR) {
            scaleX = APP.VOLUME_SCALE.x;
            scaleZ = scaleX / geoAR;
        } else {
            scaleZ = APP.VOLUME_SCALE.z;
            scaleX = scaleZ * geoAR;
        }
        return { scaleX, scaleZ, lonMin, lonMax, latMin, latMax, lonRange, latRange };
    }

    // ====================================================================
    // COASTLINES
    // ====================================================================

    updateCoastlines() {
        const APP = this.APP;
        const { scaleX, scaleZ, lonMin, lonMax, latMin, latMax } = this._computeViewportScale();
        if (APP.coastlineRenderer) {
            APP.coastlineRenderer.setViewport(lonMin, lonMax, latMin, latMax);
            APP.coastlineRenderer.setMeshScale(scaleX, scaleZ);
        }
        if (APP.coastlineTileRenderer) {
            APP.coastlineTileRenderer.setViewport(lonMin, lonMax, latMin, latMax);
            APP.coastlineTileRenderer.setMeshScale(scaleX, scaleZ);
        }
    }

    // ====================================================================
    // DEM + TRACKING POSITION
    // ====================================================================

    updateDEMTrackingPosition() {
        const APP = this.APP;
        const { scaleX, scaleZ, lonMin, lonMax, latMin, latMax, lonRange, latRange } = this._computeViewportScale();

        const viewportCenterLon = (lonMin + lonMax) / 2;
        const viewportCenterLat = (latMin + latMax) / 2;

        if (!APP._lastDEMCenter) APP._lastDEMCenter = { lat: 0, lon: 0 };
        const centerChanged =
            viewportCenterLat !== APP._lastDEMCenter.lat || viewportCenterLon !== APP._lastDEMCenter.lon;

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

        if (centerChanged) {
            APP._lastDEMCenter = { lat: viewportCenterLat, lon: viewportCenterLon };
        }

        // Tracking renderer
        if (APP.trackingRenderer) {
            APP.trackingRenderer.setViewport(lonMin, lonMax, latMin, latMax);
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

        // Auto-adjust zoom
        if (dem._userZoom === undefined) dem._userZoom = dem.zoom;
        const maxZoom = dem.getMaxZoomForCoverage(viewportLonRange);
        const effectiveZoom = Math.min(dem._userZoom, maxZoom);
        if (effectiveZoom !== dem.zoom) {
            dem._lastResolutionChangeTime = 0;
            dem.setZoomForProjection(effectiveZoom);
        }

        // Re-center
        if (centerChanged) {
            dem.setViewportRange(viewportLonRange, viewportLatRange);
            dem.centerOnLatLon(centerLat, centerLon);
        }

        // Scale
        const { zoom, planeSize, tileSize } = dem;
        const mosaicSize = tileSize * Math.pow(2, zoom);
        const demLonCoverage = (planeSize / mosaicSize) * 360;
        const aspectRatio = dem.metadata.width / dem.metadata.height;
        const demLatCoverage = (planeSize / mosaicSize) * 180 * aspectRatio;
        const demScaleX = volumeScaleX * (demLonCoverage / viewportLonRange);
        const demScaleZ = volumeScaleZ * (demLatCoverage / viewportLatRange);
        const effectiveScale = 1 / planeSize;

        // Horizontal (X/Z after rotation) tracks viewport coverage. Vertical
        // (local Z → world Y after −π/2 about X) is pinned to 1.0 so the
        // world_Y-per-metre ratio collapses to `rescaleY` alone, independent
        // of viewport zoom — this is what keeps GEBCO bathymetry glued to a
        // streamed NCOM volume at the same physical depth across every exag
        // multiplier (Operation Depth-Glue invariant, 2026-04-21).
        dem.planeMesh.scale.set(demScaleX * effectiveScale, demScaleZ * effectiveScale, 1.0);

        // Position offset
        let posX = 0;
        let posZ = 0;
        if (typeof dem.getOffsetDelta === 'function') {
            const delta = dem.getOffsetDelta();
            posX = delta.dx * (demScaleX / planeSize);
            posZ = delta.dy * (demScaleZ / planeSize);
        }
        dem.planeMesh.position.set(posX, yPos, posZ);

        // Viewport clipping
        if (typeof dem.setViewportClipping === 'function') {
            dem.setViewportClipping(true, -volumeScaleX / 2, volumeScaleX / 2, -volumeScaleZ / 2, volumeScaleZ / 2);
        }
    }
}
