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
import { PrismDialog } from '../ui/components/PrismDialog.js';

const log = createLogger('ClippingManager');

/** Depth range defaults — UU-P07 reference. Per-dataset ranges are tracked
 * on `this._activeDepthRange` and override these when an active dataset
 * carries its own `dataMetadata.bounds.depth`. */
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

        // Curtain clipping state (max 2 datasets, opposing clipping planes)
        this.curtain = {
            active: false,
            referenceId: null, // dataset A (first to enable)
            followerId: null, // dataset B
            stateA: null, // clipping snapshot for A
            stateB: null, // clipping snapshot for B
            enabledSets: new Set(),
        };

        // Per-dataset depth slider range. Populated by syncSlidersForDataset
        // from the active dataset's dataMetadata.bounds.depth, so a streamed
        // NCOM (~0..5 km) gets a 0..5 km depth slider while UU-P07 keeps its
        // -5..2815 km range. Falls back to the module-level DEPTH_MIN/MAX
        // constants when no active dataset advertises depth bounds.
        this._activeDepthRange = { min: DEPTH_MIN, max: DEPTH_MAX };

        // Expose on APP for external access
        APP.updateClippingUniforms = () => this.updateUniforms();
    }

    /** Read the current normalized-to-physical depth range. Used by
     * updateFromGeo + _geoToNormalized to keep clip.values[2]/[5] aligned
     * with whichever dataset is currently active. */
    _depthBounds() {
        const r = this._activeDepthRange || { min: DEPTH_MIN, max: DEPTH_MAX };
        const span = r.max - r.min;
        return { min: r.min, max: r.max, range: span > 0 ? span : 1 };
    }

    // ====================================================================
    // GEOGRAPHIC → NORMALIZED CONVERSION
    // ====================================================================

    /**
     * Convert current geographic clipping values to normalized [0,1] shader values.
     */
    updateFromGeo() {
        if (this.curtain.active) {
            this._updateFromGeoCurtain();
            return;
        }
        const APP = this.APP;
        const clip = APP.clipping;

        if (APP.currentProjection === 'planar') {
            const lonMin = this.vm.xToLon(this.vm.sourceRegion.offsetX);
            const lonMax = this.vm.xToLon(this.vm.sourceRegion.offsetX + this.vm.sourceRegion.sizeX - 1);
            const latMax = this.vm.yToLat(this.vm.sourceRegion.offsetY);
            const latMin = this.vm.yToLat(this.vm.sourceRegion.offsetY + this.vm.sourceRegion.sizeY - 1);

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

        const db = this._depthBounds();
        clip.values[2] = (clip.topDepth - db.min) / db.range;
        clip.values[5] = (clip.bottomDepth - db.min) / db.range;

        this.updateUniforms();
    }

    // ====================================================================
    // UNIFORM PROPAGATION
    // ====================================================================

    /**
     * Propagate clipping values to all renderer uniforms.
     */
    updateUniforms() {
        if (this.curtain.active) {
            this._updateUniformsCurtain();
            return;
        }
        const APP = this.APP;
        const vals = APP.clipping.values;

        // Volume renderer — clipping is GLOBAL (broadcast to every slot)
        // in S8.2: UU-P07 + any streamed NCOM coexist and share the
        // user's single clipping window. Per-dataset clipping windows
        // are deferred.
        if (APP.volumeRenderer) {
            const vvals = APP.clipping.enableVolume ? vals : NO_CLIP;
            const slots = APP.volumeRenderer._datasetSlots;
            if (slots && slots.size > 0) {
                for (const slot of slots.values()) {
                    [slot.materialPlanar, slot.materialSpherical].forEach((mat) => {
                        if (mat?.uniforms?.clippingValues) mat.uniforms.clippingValues.value = vvals;
                    });
                }
            } else {
                // Legacy: renderer still exists but slot pool not yet
                // populated (bootstrap window). Fall back to top-level
                // pointers so any stale test harness keeps working.
                [APP.volumeRenderer.materialPlanar, APP.volumeRenderer.materialSpherical].forEach((mat) => {
                    if (mat?.uniforms?.clippingValues) mat.uniforms.clippingValues.value = vvals;
                });
            }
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
    // CURTAIN CLIPPING
    // ====================================================================

    /** Snapshot current APP.clipping into a standalone state object */
    _cloneClipState() {
        const c = this.APP.clipping;
        return {
            west: c.west,
            east: c.east,
            south: c.south,
            north: c.north,
            topDepth: c.topDepth,
            bottomDepth: c.bottomDepth,
            userWest: c.userWest,
            userEast: c.userEast,
            userSouth: c.userSouth,
            userNorth: c.userNorth,
            values: [...c.values],
        };
    }

    /** Convert geographic values in a state object to normalized [0,1] */
    _geoToNormalized(state) {
        const APP = this.APP;
        if (APP.currentProjection === 'planar') {
            const lonMin = this.vm.xToLon(this.vm.sourceRegion.offsetX);
            const lonMax = this.vm.xToLon(this.vm.sourceRegion.offsetX + this.vm.sourceRegion.sizeX - 1);
            const latMax = this.vm.yToLat(this.vm.sourceRegion.offsetY);
            const latMin = this.vm.yToLat(this.vm.sourceRegion.offsetY + this.vm.sourceRegion.sizeY - 1);
            state.values[0] = Math.max(0, Math.min(1, (state.west - lonMin) / (lonMax - lonMin)));
            state.values[3] = Math.max(0, Math.min(1, (state.east - lonMin) / (lonMax - lonMin)));
            state.values[1] = Math.max(0, Math.min(1, (latMax - state.north) / (latMax - latMin)));
            state.values[4] = Math.max(0, Math.min(1, (latMax - state.south) / (latMax - latMin)));
        } else {
            state.values[0] = (state.west + 180) / 360;
            state.values[3] = (state.east + 180) / 360;
            state.values[1] = (90 - state.north) / 180;
            state.values[4] = (90 - state.south) / 180;
        }
        const db = this._depthBounds();
        state.values[2] = (state.topDepth - db.min) / db.range;
        state.values[5] = (state.bottomDepth - db.min) / db.range;
    }

    /** Recompute normalized values for both curtain states and push to renderers */
    _updateFromGeoCurtain() {
        this._geoToNormalized(this.curtain.stateA);
        this._geoToNormalized(this.curtain.stateB);
        this._updateUniformsCurtain();
    }

    /** Push per-dataset clipping values to the correct renderers */
    _updateUniformsCurtain() {
        const APP = this.APP;
        const c = this.curtain;
        const pairs = [
            { id: c.referenceId, state: c.stateA },
            { id: c.followerId, state: c.stateB },
        ];
        for (const { id, state } of pairs) {
            // S8.2: curtain participants may be any VOLUMETRIC_3D slot
            // (UU-P07, NCOM, etc.) — match the slot directly instead of
            // the legacy volumeDatasetId identity check.
            const volumeSlot = APP.volumeRenderer?._datasetSlots?.get?.(id);
            if (volumeSlot) {
                const v = APP.clipping.enableVolume ? state.values : NO_CLIP;
                [volumeSlot.materialPlanar, volumeSlot.materialSpherical].forEach((mat) => {
                    if (mat?.uniforms?.clippingValues) mat.uniforms.clippingValues.value = v;
                });
            } else if (id === APP.projectManager?.volumeDatasetId && APP.volumeRenderer) {
                // Legacy fallback for pre-slot callers.
                const v = APP.clipping.enableVolume ? state.values : NO_CLIP;
                [APP.volumeRenderer.materialPlanar, APP.volumeRenderer.materialSpherical].forEach((mat) => {
                    if (mat?.uniforms?.clippingValues) mat.uniforms.clippingValues.value = v;
                });
            }
            if (id === APP.projectManager?.gebcoDatasetId && APP.demRendererGEBCO) {
                APP.demRendererGEBCO.setGeoClipping({
                    west: state.userWest,
                    east: state.userEast,
                    south: state.userSouth,
                    north: state.userNorth,
                });
            }
            if (id === APP.projectManager?.vggDatasetId && APP.demRendererVGG) {
                APP.demRendererVGG.setGeoClipping({
                    west: state.userWest,
                    east: state.userEast,
                    south: state.userSouth,
                    north: state.userNorth,
                });
            }
        }
    }

    /** Get the dataset name for display in dialogs */
    _datasetName(datasetId) {
        const ds = this.APP.projectManager?.getDataset?.(datasetId);
        return ds?.name || datasetId || 'Unknown';
    }

    /**
     * Toggle curtain participation for a dataset.
     * @param {string} datasetId
     * @param {boolean} enabled
     */
    async setCurtainEnabled(datasetId, enabled) {
        const c = this.curtain;

        if (enabled) {
            // ── Joining curtain ──
            if (c.enabledSets.size === 0) {
                // First dataset → becomes reference (A)
                c.referenceId = datasetId;
                c.stateA = this._cloneClipState();
                c.enabledSets.add(datasetId);
                log.info(`Curtain: ${this._datasetName(datasetId)} set as reference (A)`);
            } else if (c.enabledSets.size === 1) {
                // Second dataset → becomes follower (B), activate curtain
                c.followerId = datasetId;
                c.stateB = this._cloneClipState();
                // Set opposing inner edges: B.west=A.east, B.south=A.north, B.top=A.bottom
                c.stateB.west = c.stateA.east;
                c.stateB.userWest = c.stateA.userEast;
                c.stateB.south = c.stateA.north;
                c.stateB.userSouth = c.stateA.userNorth;
                c.stateB.topDepth = c.stateA.bottomDepth;
                // A's outer edges at full extent
                c.stateA.west = -180;
                c.stateA.userWest = -180;
                c.stateA.south = -90;
                c.stateA.userSouth = -90;
                c.stateA.topDepth = DEPTH_MIN;
                // B's outer edges at full extent
                c.stateB.east = 180;
                c.stateB.userEast = 180;
                c.stateB.north = 90;
                c.stateB.userNorth = 90;
                c.stateB.bottomDepth = DEPTH_MAX;

                c.enabledSets.add(datasetId);
                c.active = true;
                this._updateFromGeoCurtain();
                this.syncSlidersForDataset(this.APP.projectManager?.activeDatasetId);
                log.info(
                    `Curtain activated: A=${this._datasetName(c.referenceId)}, B=${this._datasetName(c.followerId)}`
                );
            } else {
                // Third dataset → replacement dialog
                const nameA = this._datasetName(c.referenceId);
                const nameB = this._datasetName(c.followerId);
                const result = await PrismDialog.showThirdDatasetDialog(nameA, nameB);
                if (result === 'replaceA') {
                    c.enabledSets.delete(c.referenceId);
                    c.referenceId = datasetId;
                    c.stateA = this._cloneClipState();
                    c.stateA.west = -180;
                    c.stateA.userWest = -180;
                    c.stateA.south = -90;
                    c.stateA.userSouth = -90;
                    c.stateA.topDepth = DEPTH_MIN;
                    c.enabledSets.add(datasetId);
                    this._updateFromGeoCurtain();
                    this.syncSlidersForDataset(this.APP.projectManager?.activeDatasetId);
                    log.info(`Curtain: replaced A with ${this._datasetName(datasetId)}`);
                } else if (result === 'replaceB') {
                    c.enabledSets.delete(c.followerId);
                    c.followerId = datasetId;
                    c.stateB = this._cloneClipState();
                    c.stateB.west = c.stateA.east;
                    c.stateB.userWest = c.stateA.userEast;
                    c.stateB.south = c.stateA.north;
                    c.stateB.userSouth = c.stateA.userNorth;
                    c.stateB.topDepth = c.stateA.bottomDepth;
                    c.stateB.east = 180;
                    c.stateB.userEast = 180;
                    c.stateB.north = 90;
                    c.stateB.userNorth = 90;
                    c.stateB.bottomDepth = DEPTH_MAX;
                    c.enabledSets.add(datasetId);
                    this._updateFromGeoCurtain();
                    this.syncSlidersForDataset(this.APP.projectManager?.activeDatasetId);
                    log.info(`Curtain: replaced B with ${this._datasetName(datasetId)}`);
                }
                // else Cancel → do nothing
                return;
            }
        } else {
            // ── Leaving curtain ──
            if (!c.enabledSets.has(datasetId)) return;

            if (datasetId === c.followerId) {
                // Follower leaves → deactivate cleanly
                c.enabledSets.delete(datasetId);
                c.followerId = null;
                c.stateB = null;
                c.active = false;
                // Restore global clipping from reference state
                this._restoreFromState(c.stateA);
                log.info('Curtain: follower left, deactivated');
            } else if (datasetId === c.referenceId) {
                // Reference leaves → dialog
                const result = await PrismDialog.showDeactivationDialog();
                if (result === 'cascade') {
                    // B becomes standalone, keep its current values
                    c.enabledSets.delete(datasetId);
                    c.referenceId = c.followerId;
                    c.stateA = c.stateB;
                    c.followerId = null;
                    c.stateB = null;
                    c.active = false;
                    this._restoreFromState(c.stateA);
                    log.info('Curtain: cascade — former follower is now standalone');
                } else {
                    // Clean break
                    c.enabledSets.clear();
                    c.referenceId = null;
                    c.followerId = null;
                    c.active = false;
                    this._restoreFromState(c.stateA);
                    c.stateA = null;
                    c.stateB = null;
                    log.info('Curtain: clean break — both deactivated');
                }
            }
        }
    }

    /** Restore APP.clipping from a curtain state snapshot */
    _restoreFromState(state) {
        if (!state) return;
        const clip = this.APP.clipping;
        clip.west = state.west;
        clip.east = state.east;
        clip.south = state.south;
        clip.north = state.north;
        clip.topDepth = state.topDepth;
        clip.bottomDepth = state.bottomDepth;
        clip.userWest = state.userWest;
        clip.userEast = state.userEast;
        clip.userSouth = state.userSouth;
        clip.userNorth = state.userNorth;
        clip.values = [...state.values];
        this.updateFromGeo();
        this.syncSlidersForDataset(this.APP.projectManager?.activeDatasetId);
    }

    /**
     * Reconfigure the depth slider range from the active dataset's
     * `dataMetadata.bounds.depth` and (when curtain is active) push the
     * matching curtain-state values into the lon/lat/depth sliders.
     *
     * Accepts either a Dataset instance or a datasetId string — callers in
     * ControlBridges pass `dataset.id` (string) while internal recovery
     * paths (curtain replace, _restoreFromState) pass an id resolved via
     * activeDatasetId. The Dataset shape is needed only for reading the
     * depth bounds; if it's missing, the slider keeps its prior range.
     *
     * @param {string|Object} datasetOrId
     */
    syncSlidersForDataset(datasetOrId) {
        const cp = this.APP.controlPanel;
        if (!cp) return;

        // Resolve to a Dataset instance + id. Tolerate either input form.
        let dataset = null;
        let datasetId = null;
        if (datasetOrId && typeof datasetOrId === 'object') {
            dataset = datasetOrId;
            datasetId = datasetOrId.id;
        } else if (typeof datasetOrId === 'string') {
            datasetId = datasetOrId;
            dataset = this.APP.projectManager?.getDataset?.(datasetId) || null;
        }

        // ── Per-dataset depth slider range ──────────────────────────────
        // S8: `bounds.depth` is signed altitude in METRES, ordered
        // [topAltM, bottomAltM]. The slider UI still works in positive km
        // depth ("Top Depth (km)" / "Bottom Depth (km)"), so convert on the
        // way in: depth_km = -altitude_m / 1000. UU-P07's [5000, -2815000]
        // → slider range [-5, 2815]. NCOM's [0, -5000] → slider range
        // [0, 5]. Ordering is normalised to [min, max] so the slider
        // doesn't flip regardless of how the source authored its array.
        const depthArr = dataset?.dataMetadata?.bounds?.depth;
        if (
            Array.isArray(depthArr) &&
            depthArr.length === 2 &&
            Number.isFinite(depthArr[0]) &&
            Number.isFinite(depthArr[1])
        ) {
            const depth0Km = -depthArr[0] / 1000;
            const depth1Km = -depthArr[1] / 1000;
            const minD = Math.min(depth0Km, depth1Km);
            const maxD = Math.max(depth0Km, depth1Km);
            const prevRange = this._activeDepthRange;
            this._activeDepthRange = { min: minD, max: maxD };

            const clip = this.APP.clipping;
            // Clipping is GLOBAL across slots (see `updateUniforms`). If the
            // new dataset's depth range differs from the previous dataset's,
            // preserving the user's absolute km values would translate a
            // meaningful window in one coordinate system into a sliver in
            // another — e.g. NCOM's [0, 5] km becomes 0.18% of UU-P07's
            // 2820 km range, rendering Spakman as a single-pixel line while
            // clipping NCOM to an invisible slice under the same normalized
            // [0.0018, 0.0035] window. Snap to full extent on range change.
            // Per-dataset clipping windows are deferred.
            const rangeChanged = !prevRange || prevRange.min !== minD || prevRange.max !== maxD;
            if (rangeChanged) {
                clip.topDepth = minD;
                clip.bottomDepth = maxD;
            } else {
                // Same range (e.g. switching between two NCOM instances) —
                // keep the user's tuned window, just clamp to bounds.
                clip.topDepth = Math.max(minD, Math.min(maxD, clip.topDepth));
                clip.bottomDepth = Math.max(minD, Math.min(maxD, clip.bottomDepth));
            }

            cp.setSliderRange('Top Depth (km)', minD, maxD, clip.topDepth);
            cp.setSliderRange('Bottom Depth (km)', minD, maxD, clip.bottomDepth);

            // Re-derive normalized clip values + re-push to renderers using
            // the freshly-installed depth bounds.
            this.updateFromGeo();
        }

        // ── Curtain-mode value sync (legacy behaviour) ──────────────────
        if (!this.curtain.active) return;
        const state =
            datasetId === this.curtain.referenceId
                ? this.curtain.stateA
                : datasetId === this.curtain.followerId
                  ? this.curtain.stateB
                  : null;
        if (!state) return;
        cp.setValue('West (°)', state.west);
        cp.setValue('East (°)', state.east);
        cp.setValue('South (°)', state.south);
        cp.setValue('North (°)', state.north);
        cp.setValue('Top Depth (km)', state.topDepth);
        cp.setValue('Bottom Depth (km)', state.bottomDepth);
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

        const lonMin = this.vm.xToLon(this.vm.sourceRegion.offsetX);
        const lonMax = this.vm.xToLon(this.vm.sourceRegion.offsetX + this.vm.sourceRegion.sizeX - 1);
        const latMax = this.vm.yToLat(this.vm.sourceRegion.offsetY);
        const latMin = this.vm.yToLat(this.vm.sourceRegion.offsetY + this.vm.sourceRegion.sizeY - 1);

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
        const lonMin = this.vm.xToLon(this.vm.sourceRegion.offsetX);
        const lonMax = this.vm.xToLon(this.vm.sourceRegion.offsetX + this.vm.sourceRegion.sizeX - 1);
        const latMax = this.vm.yToLat(this.vm.sourceRegion.offsetY);
        const latMin = this.vm.yToLat(this.vm.sourceRegion.offsetY + this.vm.sourceRegion.sizeY - 1);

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
    /**
     * Mirror a linked curtain edge to the partner dataset.
     * Linked pairs: A.east↔B.west, A.north↔B.south, A.bottomDepth↔B.topDepth
     * @private
     */
    _mirrorCurtainEdge(field, value, isRef) {
        const partner = isRef ? this.curtain.stateB : this.curtain.stateA;
        // Map: when reference moves field X → partner gets field Y (and vice versa)
        const refLinks = { east: ['west', 'userWest'], north: ['south', 'userSouth'], bottomDepth: ['topDepth'] };
        const folLinks = { west: ['east', 'userEast'], south: ['north', 'userNorth'], topDepth: ['bottomDepth'] };
        const link = isRef ? refLinks[field] : folLinks[field];
        if (link) {
            partner[link[0]] = value;
            if (link[1]) partner[link[1]] = value;
        }
    }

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
            if (activeId === APP.projectManager?.volumeDatasetId) {
                clip.enableVolume = checked;
            } else if (activeId === APP.projectManager?.gebcoDatasetId) {
                clip.enableGEBCO = checked;
                if (APP.demRendererGEBCO?.setGeoClippingEnabled) APP.demRendererGEBCO.setGeoClippingEnabled(checked);
            } else if (activeId === APP.projectManager?.vggDatasetId) {
                clip.enableVGG = checked;
                if (APP.demRendererVGG?.setGeoClippingEnabled) APP.demRendererVGG.setGeoClippingEnabled(checked);
            } else if (activeId === APP.projectManager?.coastlineDatasetId) {
                clip.enableCoastlines = checked;
            }
            self.updateUniforms();
        });

        // Curtain Mode toggle
        folder.addToggle(
            'Curtain Mode',
            false,
            async (checked) => {
                const activeId = APP.projectManager?.activeDatasetId;
                if (!activeId) return;
                // Only clippable datasets can enter curtain mode
                const ds = APP.projectManager?.getDataset?.(activeId);
                const apt = ds?.getVisualizationAptitudes?.();
                if (!apt?.supportsClipping) {
                    log.warn('Curtain mode not available for this dataset type');
                    return;
                }
                await self.setCurtainEnabled(activeId, checked);
            },
            { skipHistory: true }
        );

        // ── Curtain-aware slider callback factory ──
        function sliderCb(field, userField) {
            return (v) => {
                if (self.curtain.active) {
                    const activeId = APP.projectManager?.activeDatasetId;
                    const isRef = activeId === self.curtain.referenceId;
                    const isFol = activeId === self.curtain.followerId;
                    if (!isRef && !isFol) {
                        clip[field] = v;
                        if (userField) clip[userField] = v;
                        self.updateUniforms();
                        return;
                    }
                    const state = isRef ? self.curtain.stateA : self.curtain.stateB;
                    state[field] = v;
                    if (userField) state[userField] = v;
                    self._mirrorCurtainEdge(field, v, isRef);
                    self._updateFromGeoCurtain();
                } else {
                    clip[field] = v;
                    if (userField) clip[userField] = v;
                    self.updateFromGeo();
                }
            };
        }

        const iw = opts.initialWest ?? clip.west;
        const ie = opts.initialEast ?? clip.east;
        const is_ = opts.initialSouth ?? clip.south;
        const in_ = opts.initialNorth ?? clip.north;

        folder.addSlider('West (°)', -180, 180, 0.1, iw, sliderCb('west', 'userWest'), (v) => v.toFixed(2) + '°');
        folder.addSlider('East (°)', -180, 180, 0.1, ie, sliderCb('east', 'userEast'), (v) => v.toFixed(2) + '°');
        folder.addSlider('South (°)', -90, 90, 0.1, is_, sliderCb('south', 'userSouth'), (v) => v.toFixed(2) + '°');
        folder.addSlider('North (°)', -90, 90, 0.1, in_, sliderCb('north', 'userNorth'), (v) => v.toFixed(2) + '°');
        folder.addSlider(
            'Top Depth (km)',
            DEPTH_MIN,
            DEPTH_MAX,
            10,
            DEPTH_MIN,
            sliderCb('topDepth', null),
            (v) => v.toFixed(0) + ' km'
        );
        folder.addSlider(
            'Bottom Depth (km)',
            DEPTH_MIN,
            DEPTH_MAX,
            10,
            DEPTH_MAX,
            sliderCb('bottomDepth', null),
            (v) => v.toFixed(0) + ' km'
        );

        folder.addButton('Reset Clipping', () => {
            // If curtain is active, deactivate it first (skip dialog)
            if (self.curtain.active || self.curtain.enabledSets.size > 0) {
                self.curtain.enabledSets.clear();
                self.curtain.referenceId = null;
                self.curtain.followerId = null;
                self.curtain.active = false;
                self.curtain.stateA = null;
                self.curtain.stateB = null;
                if (controlPanel) controlPanel.setValue('Curtain Mode', false);
                log.info('Curtain deactivated by reset');
            }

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
