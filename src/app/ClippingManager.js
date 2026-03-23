/**
 * ClippingManager.js — Shared geographic clipping state, uniform propagation,
 * projection cache, and UI folder creation.
 *
 * Used by both prism-app.html and spin-off generated HTML so that clipping
 * logic is never duplicated.
 *
 * @license MIT
 */

import { createLogger } from '../utils/Logger.js';

const log = createLogger('ClippingManager');

/** Depth range constants for UU-P07 */
const DEPTH_MIN = -5;
const DEPTH_MAX = 2815;
const DEPTH_RANGE = DEPTH_MAX - DEPTH_MIN; // 2820

/** Clipping control direction → ControlPanel label mapping (shared across modules) */
export const CLIP_CONTROL_LABELS = {
    west: 'West (°)',
    east: 'East (°)',
    south: 'South (°)',
    north: 'North (°)',
    top: 'Top Depth (km)',
    bottom: 'Bottom Depth (km)',
};

/** No-clip sentinel (full volume visible) */
const NO_CLIP = [0, 0, 0, 1, 1, 1];

export class ClippingManager {
    /**
     * @param {Object} APP - Global APP state
     * @param {Object} viewportManager - ViewportManager instance (for coord helpers)
     */
    constructor(APP, viewportManager) {
        this.APP = APP;
        this.vm = viewportManager;

        // Initialize clipping state
        APP.clipping = {
            values: [0, 0, 0, 1, 1, 1],
            west: -180,
            east: 180,
            south: -90,
            north: 90,
            topDepth: DEPTH_MIN,
            bottomDepth: DEPTH_MAX,
            userWest: -180,
            userEast: 180,
            userSouth: -90,
            userNorth: 90,
            enableVolume: true,
            enableGEBCO: true,
            enableVGG: true,
            enableCoastlines: false,
        };

        // Projection cache for seamless switching
        APP.projectionCache = APP.projectionCache || {
            planar: {
                clippingWest: -180,
                clippingEast: 180,
                clippingNorth: 90,
                clippingSouth: -90,
                clippingTopDepth: DEPTH_MIN,
                clippingBottomDepth: DEPTH_MAX,
            },
            spherical: {
                clippingWest: -180,
                clippingEast: 180,
                clippingNorth: 90,
                clippingSouth: -90,
                clippingTopDepth: DEPTH_MIN,
                clippingBottomDepth: DEPTH_MAX,
            },
        };

        // Expose on APP for external access
        APP.updateClippingUniforms = () => this.updateUniforms();
    }

    // ====================================================================
    // GEOGRAPHIC → NORMALIZED CONVERSION
    // ====================================================================

    /**
     * Convert current geographic clipping values to normalized [0,1] shader values.
     */
    updateFromGeo() {
        const APP = this.APP;
        const clip = APP.clipping;

        if (APP.currentProjection === 'planar') {
            const lonMin = this.vm.xToLon(APP.sourceRegion.offsetX);
            const lonMax = this.vm.xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
            const latMax = this.vm.yToLat(APP.sourceRegion.offsetY);
            const latMin = this.vm.yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);

            clip.values[0] = Math.max(0, Math.min(1, (clip.west - lonMin) / (lonMax - lonMin)));
            clip.values[3] = Math.max(0, Math.min(1, (clip.east - lonMin) / (lonMax - lonMin)));
            clip.values[1] = Math.max(0, Math.min(1, (latMax - clip.north) / (latMax - latMin)));
            clip.values[4] = Math.max(0, Math.min(1, (latMax - clip.south) / (latMax - latMin)));
        } else {
            clip.values[0] = (clip.west + 180) / 360;
            clip.values[3] = (clip.east + 180) / 360;
            clip.values[1] = (90 - clip.north) / 180;
            clip.values[4] = (90 - clip.south) / 180;
        }

        clip.values[2] = (clip.topDepth - DEPTH_MIN) / DEPTH_RANGE;
        clip.values[5] = (clip.bottomDepth - DEPTH_MIN) / DEPTH_RANGE;

        this.updateUniforms();
    }

    // ====================================================================
    // UNIFORM PROPAGATION
    // ====================================================================

    /**
     * Propagate clipping values to all renderer uniforms.
     */
    updateUniforms() {
        const APP = this.APP;
        const vals = APP.clipping.values;

        // Volume renderer
        if (APP.volumeRenderer) {
            const vvals = APP.clipping.enableVolume ? vals : NO_CLIP;
            [APP.volumeRenderer.materialPlanar, APP.volumeRenderer.materialSpherical].forEach((mat) => {
                if (mat?.uniforms?.clippingValues) mat.uniforms.clippingValues.value = vvals;
            });
        }

        // DEM renderers — absolute geographic bounds
        const geo = {
            west: APP.clipping.userWest,
            east: APP.clipping.userEast,
            south: APP.clipping.userSouth,
            north: APP.clipping.userNorth,
        };
        if (APP.demRendererGEBCO) APP.demRendererGEBCO.setGeoClipping(geo);
        if (APP.demRendererVGG) APP.demRendererVGG.setGeoClipping(geo);
    }

    // ====================================================================
    // VIEWPORT SYNC
    // ====================================================================

    /**
     * Reset clipping sliders to current viewport bounds (planar mode).
     */
    setPlanarClippingToViewport() {
        const APP = this.APP;
        if (APP.currentProjection !== 'planar') return;

        const lonMin = this.vm.xToLon(APP.sourceRegion.offsetX);
        const lonMax = this.vm.xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
        const latMax = this.vm.yToLat(APP.sourceRegion.offsetY);
        const latMin = this.vm.yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);

        APP.clipping.west = lonMin;
        APP.clipping.east = lonMax;
        APP.clipping.north = latMax;
        APP.clipping.south = latMin;
        APP.clipping.values = [0, 0, 0, 1, 1, 1];

        // Update UI sliders if control panel exists
        if (APP.controlPanel) {
            APP.controlPanel.setValue('West (°)', lonMin);
            APP.controlPanel.setValue('East (°)', lonMax);
            APP.controlPanel.setValue('South (°)', latMin);
            APP.controlPanel.setValue('North (°)', latMax);
        }

        this.updateUniforms();

        // Update planar cache
        const cache = APP.projectionCache.planar;
        cache.clippingWest = lonMin;
        cache.clippingEast = lonMax;
        cache.clippingNorth = latMax;
        cache.clippingSouth = latMin;

        log.info('Planar clipping set to viewport:', {
            lon: `${lonMin.toFixed(2)}° to ${lonMax.toFixed(2)}°`,
            lat: `${latMin.toFixed(2)}° to ${latMax.toFixed(2)}°`,
        });
    }

    /**
     * Set slider ranges to global extents (spherical mode).
     */
    setSphericalClippingToGlobal() {
        const APP = this.APP;
        if (!APP.controlPanel) return;
        APP.controlPanel.setSliderRange('West (°)', -180, 180);
        APP.controlPanel.setSliderRange('East (°)', -180, 180);
        APP.controlPanel.setSliderRange('South (°)', -90, 90);
        APP.controlPanel.setSliderRange('North (°)', -90, 90);
    }

    // ====================================================================
    // PROJECTION CACHE
    // ====================================================================

    saveToCache(projection) {
        const clip = this.APP.clipping;
        if (!clip) return;
        const cache = this.APP.projectionCache[projection];
        cache.clippingWest = clip.west;
        cache.clippingEast = clip.east;
        cache.clippingNorth = clip.north;
        cache.clippingSouth = clip.south;
        cache.clippingTopDepth = clip.topDepth;
        cache.clippingBottomDepth = clip.bottomDepth;
    }

    restoreFromCache(projection) {
        const APP = this.APP;
        if (!APP.clipping) return;
        const cache = APP.projectionCache[projection];

        // Update UI sliders
        if (APP.controlPanel) {
            APP.controlPanel.setValue('West (°)', cache.clippingWest);
            APP.controlPanel.setValue('East (°)', cache.clippingEast);
            APP.controlPanel.setValue('South (°)', cache.clippingSouth);
            APP.controlPanel.setValue('North (°)', cache.clippingNorth);
            APP.controlPanel.setValue('Top Depth (km)', cache.clippingTopDepth);
            APP.controlPanel.setValue('Bottom Depth (km)', cache.clippingBottomDepth);
        }

        // Update clipping state
        APP.clipping.west = cache.clippingWest;
        APP.clipping.east = cache.clippingEast;
        APP.clipping.north = cache.clippingNorth;
        APP.clipping.south = cache.clippingSouth;
        APP.clipping.topDepth = cache.clippingTopDepth;
        APP.clipping.bottomDepth = cache.clippingBottomDepth;
        APP.clipping.userWest = cache.clippingWest;
        APP.clipping.userEast = cache.clippingEast;
        APP.clipping.userSouth = cache.clippingSouth;
        APP.clipping.userNorth = cache.clippingNorth;

        this.updateFromGeo();
    }

    syncSphericalFromPlanarViewport() {
        const APP = this.APP;
        const lonMin = this.vm.xToLon(APP.sourceRegion.offsetX);
        const lonMax = this.vm.xToLon(APP.sourceRegion.offsetX + APP.sourceRegion.sizeX - 1);
        const latMax = this.vm.yToLat(APP.sourceRegion.offsetY);
        const latMin = this.vm.yToLat(APP.sourceRegion.offsetY + APP.sourceRegion.sizeY - 1);

        const cache = APP.projectionCache.spherical;
        cache.clippingWest = Math.max(-180, Math.min(180, lonMin));
        cache.clippingEast = Math.max(-180, Math.min(180, lonMax));
        cache.clippingNorth = Math.max(-90, Math.min(90, latMax));
        cache.clippingSouth = Math.max(-90, Math.min(90, latMin));
    }

    // ====================================================================
    // UI FOLDER CREATION
    // ====================================================================

    /**
     * Create the Geographic Clipping folder with sliders on the given ControlPanel.
     * @param {Object} controlPanel - ControlPanel instance
     * @param {Object} [opts] - Options: { initialWest, initialEast, initialSouth, initialNorth }
     */
    createFolder(controlPanel, opts = {}) {
        const APP = this.APP;
        const clip = APP.clipping;
        const self = this;

        const folder = controlPanel.addFolder('Geographic Clipping', false);

        // Header checkbox — per-dataset clipping sync
        folder.setHeaderCheckbox(true, (checked) => {
            const activeId =
                APP.projectManager?.activeDatasetId ??
                (typeof projectManager !== 'undefined' ? projectManager.activeDatasetId : null);
            if (activeId === APP.volumeDatasetId) {
                clip.enableVolume = checked;
            } else if (activeId === APP.gebcoDatasetId) {
                clip.enableGEBCO = checked;
                if (APP.demRendererGEBCO?.setGeoClippingEnabled) APP.demRendererGEBCO.setGeoClippingEnabled(checked);
            } else if (activeId === APP.vggDatasetId) {
                clip.enableVGG = checked;
                if (APP.demRendererVGG?.setGeoClippingEnabled) APP.demRendererVGG.setGeoClippingEnabled(checked);
            } else if (activeId === APP.coastlineDatasetId) {
                clip.enableCoastlines = checked;
            }
            self.updateUniforms();
        });

        const iw = opts.initialWest ?? clip.west;
        const ie = opts.initialEast ?? clip.east;
        const is_ = opts.initialSouth ?? clip.south;
        const in_ = opts.initialNorth ?? clip.north;

        folder.addSlider(
            'West (°)',
            -180,
            180,
            0.1,
            iw,
            (v) => {
                clip.west = v;
                clip.userWest = v;
                self.updateFromGeo();
            },
            (v) => v.toFixed(2) + '°'
        );
        folder.addSlider(
            'East (°)',
            -180,
            180,
            0.1,
            ie,
            (v) => {
                clip.east = v;
                clip.userEast = v;
                self.updateFromGeo();
            },
            (v) => v.toFixed(2) + '°'
        );
        folder.addSlider(
            'South (°)',
            -90,
            90,
            0.1,
            is_,
            (v) => {
                clip.south = v;
                clip.userSouth = v;
                self.updateFromGeo();
            },
            (v) => v.toFixed(2) + '°'
        );
        folder.addSlider(
            'North (°)',
            -90,
            90,
            0.1,
            in_,
            (v) => {
                clip.north = v;
                clip.userNorth = v;
                self.updateFromGeo();
            },
            (v) => v.toFixed(2) + '°'
        );
        folder.addSlider(
            'Top Depth (km)',
            DEPTH_MIN,
            DEPTH_MAX,
            10,
            DEPTH_MIN,
            (v) => {
                clip.topDepth = v;
                self.updateFromGeo();
            },
            (v) => v.toFixed(0) + ' km'
        );
        folder.addSlider(
            'Bottom Depth (km)',
            DEPTH_MIN,
            DEPTH_MAX,
            10,
            DEPTH_MAX,
            (v) => {
                clip.bottomDepth = v;
                self.updateFromGeo();
            },
            (v) => v.toFixed(0) + ' km'
        );

        folder.addButton('Reset Clipping', () => {
            clip.userWest = -180;
            clip.userEast = 180;
            clip.userSouth = -90;
            clip.userNorth = 90;
            if (APP.currentProjection === 'planar') {
                self.setPlanarClippingToViewport();
            } else {
                clip.west = -180;
                clip.east = 180;
                clip.south = -90;
                clip.north = 90;
                clip.topDepth = DEPTH_MIN;
                clip.bottomDepth = DEPTH_MAX;
                clip.values = [0, 0, 0, 1, 1, 1];
                if (controlPanel) {
                    controlPanel.setValue('West (°)', -180);
                    controlPanel.setValue('East (°)', 180);
                    controlPanel.setValue('South (°)', -90);
                    controlPanel.setValue('North (°)', 90);
                    controlPanel.setValue('Top Depth (km)', DEPTH_MIN);
                    controlPanel.setValue('Bottom Depth (km)', DEPTH_MAX);
                }
                self.updateUniforms();
            }
            log.info('Clipping reset');
        });

        return folder;
    }
}
