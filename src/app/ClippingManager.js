/**
 * ClippingManager.js — Shared geographic clipping state, uniform propagation
 * and UI folder creation. The clipping box is the same in both projections
 * (Kaveh 2026-11-14): a switch keeps it, only its values for the shaders
 * follow the projection shown.
 *
 * Used by both prism-app.html and spin-off generated HTML so that clipping
 * logic is never duplicated.
 *
 * @license MIT
 */

import { createLogger } from '../utils/Logger.js';
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { DEPTH_BOUNDS_KM } from '../utils/CoordinateTransforms.js';
import { findRow, projectHistory, rowOf } from '../history/ProjectHistory.js';

const log = createLogger('ClippingManager');

/** Depth range defaults (km, positive down): the scene's depth frame, while
 * nothing selected says its own. Per-dataset ranges are tracked on
 * `this._activeDepthRange` and override these when an active dataset
 * carries its own `dataMetadata.bounds.depth`. */
const DEPTH_MIN = DEPTH_BOUNDS_KM.top;
const DEPTH_MAX = DEPTH_BOUNDS_KM.bottom;

/** Re-usable full-window bucket for cases where a dataset has no valid state */
const FULL_EXTENT = Object.freeze({
    west: -180,
    east: 180,
    south: -90,
    north: 90,
    topDepth: DEPTH_MIN,
    bottomDepth: DEPTH_MAX,
});

/** Clipping control direction → ControlPanel label mapping (shared across modules) */
export const CLIP_CONTROL_LABELS = {
    west: 'West (°)',
    east: 'East (°)',
    south: 'South (°)',
    north: 'North (°)',
    top: 'Top Depth (km)',
    bottom: 'Bottom Depth (km)',
};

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

        // Curtain clipping state (max 2 datasets, single-axis divider).
        // S12: rewritten to "single-axis curtain" — only one of lon / lat /
        // depth clips at a time (avoids the prior three-axis simultaneous
        // split that produced empty quadrants in a checker pattern). APP.clipping
        // holds the shared slider window that both participants display; A
        // clips [vpLow, divider] on the curtain axis, B clips [divider, vpHigh].
        // Non-curtain axes render each participant at its own full viewport
        // extent. Non-participants in curtain mode fall back to preSnapshot
        // so the pre-curtain window is preserved for them.
        this.curtain = {
            active: false,
            axis: 'lon', // 'lon' | 'lat' | 'depth' — currently curtaining axis
            referenceId: null, // dataset A (first to enable)
            followerId: null, // dataset B
            preSnapshot: null, // APP.clipping before activation — for restore on deactivate
            enabledSets: new Set(),
        };

        // Per-dataset depth slider range. Populated by syncSlidersForDataset
        // from the active dataset's dataMetadata.bounds.depth, so a streamed
        // NCOM (~0..5 km) gets a 0..5 km depth slider while UU-P07 keeps its
        // 5..2815 km range. Falls back to the module-level DEPTH_MIN/MAX
        // constants when no active dataset advertises depth bounds.
        this._activeDepthRange = { min: DEPTH_MIN, max: DEPTH_MAX };

        // Expose on APP for external access
        APP.updateClippingUniforms = () => this.updateUniforms();
    }

    /** Read the current normalized-to-physical depth range. Used by
     * updateFromGeo to keep clip.values[2]/[5] aligned with whichever
     * dataset is currently active. */
    _depthBounds() {
        const r = this._activeDepthRange || { min: DEPTH_MIN, max: DEPTH_MAX };
        const span = r.max - r.min;
        return { min: r.min, max: r.max, range: span > 0 ? span : 1 };
    }

    // ====================================================================
    // GEOGRAPHIC → NORMALIZED CONVERSION
    // ====================================================================

    /**
     * Recompute the SHARED synced bucket's normalized values + re-push to
     * all renderers. Called whenever a slider move edits APP.clipping or
     * the viewport changes. Per-slot normalization happens inside
     * updateUniforms — this method only refreshes the shared bucket's
     * canonical values[] so legacy readers still see consistent state.
     * In curtain mode APP.clipping holds the shared window (divider on
     * curtain axis, full extent on others); the math below works as-is
     * and per-slot routing is handled in updateUniforms → _updateUniformsCurtain.
     */
    updateFromGeo() {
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

    /**
     * Lon/lat frame of a dataset's clipping: planar, the box its layer draws
     * (a volume: its own box, or the cells in view for a world grid), else
     * the view; spherical, the whole globe.
     *
     * @param {Object} dataset
     * @returns {{lonMin:number, lonMax:number, latMin:number, latMax:number}}
     * @private
     */
    _datasetLonLatBounds(dataset) {
        const APP = this.APP;
        if (APP.currentProjection !== 'planar') {
            return { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 };
        }
        const box = dataset && APP.layers?.get(dataset.id)?.textureBox;
        if (box) return { lonMin: box.west, lonMax: box.east, latMin: box.south, latMax: box.north };
        return {
            lonMin: this.vm.xToLon(this.vm.sourceRegion.offsetX),
            lonMax: this.vm.xToLon(this.vm.sourceRegion.offsetX + this.vm.sourceRegion.sizeX - 1),
            latMin: this.vm.yToLat(this.vm.sourceRegion.offsetY + this.vm.sourceRegion.sizeY - 1),
            latMax: this.vm.yToLat(this.vm.sourceRegion.offsetY),
        };
    }

    /**
     * Compute the depth normalization range (in km) for a specific dataset
     * from its `dataMetadata.bounds.depth` ([topAltM, bottomAltM] signed
     * metres). Falls back to the module default range when a dataset has
     * no depth bounds (rare — tracking datasets, coastlines).
     *
     * @param {Object} dataset
     * @returns {{min:number, max:number, range:number}}
     * @private
     */
    _datasetDepthBounds(dataset) {
        const depthArr = dataset?.dataMetadata?.bounds?.depth;
        if (
            Array.isArray(depthArr) &&
            depthArr.length === 2 &&
            Number.isFinite(depthArr[0]) &&
            Number.isFinite(depthArr[1])
        ) {
            const d0 = -depthArr[0] / 1000;
            const d1 = -depthArr[1] / 1000;
            const mn = Math.min(d0, d1);
            const mx = Math.max(d0, d1);
            return { min: mn, max: mx, range: mx - mn || 1 };
        }
        const r = this._activeDepthRange || { min: DEPTH_MIN, max: DEPTH_MAX };
        const span = r.max - r.min;
        return { min: r.min, max: r.max, range: span > 0 ? span : 1 };
    }

    /**
     * Snap a dataset's per-dataset clip bucket to its own full extent.
     * Used the first time the dataset clips, so a bucket that started
     * before its data said its extent (the scene's depth frame) does not
     * clip a shallow volume to nothing. Respects any values the user has
     * already edited by leaving non-default geo/depth alone.
     *
     * @param {Object} dataset
     * @private
     */
    _ensureBucketInitialized(dataset) {
        if (!dataset || dataset._clippingBucketInitialized) return;
        const db = this._datasetDepthBounds(dataset);
        const d = dataset.clipping.depth;
        // Only replace if still at the start values (the scene frame; 0..2815 in older files)
        if ((d.top === DEPTH_MIN && d.bottom === DEPTH_MAX) || (d.top === 0 && d.bottom === 2815)) {
            d.top = db.min;
            d.bottom = db.max;
        } else {
            d.top = Math.max(db.min, Math.min(db.max, d.top));
            d.bottom = Math.max(db.min, Math.min(db.max, d.bottom));
        }
        dataset._clippingBucketInitialized = true;
    }

    /**
     * Read the current "source bucket" (physical units) for a non-curtain-
     * participant dataset — the lat/lon/depth that drive its slot's
     * normalized clippingValues.
     *
     * S11-followup (path B): depth is ALWAYS per-dataset. Datasets have
     * incompatible depth ranges (UU-P07 −5..2815 km vs NCOM 0..5 km) so
     * a shared depth bucket clipped one to a sliver of the other's range.
     * Geographic (lat/lon) uses absolute degrees and shares meaningfully
     * across synced datasets.
     *
     *   SYNCED              → geo from shared bucket; depth from dataset
     *   INDEPENDENT         → geo + depth from dataset
     *
     * Curtain participants route through _buildCurtainBucket instead; this
     * helper handles non-participants even while curtain is active — they
     * read the PRE-CURTAIN snapshot (so their window survives the curtain
     * session) rather than APP.clipping, which now holds the curtain's
     * shared divider window during activation.
     *
     * @param {Object} dataset
     * @returns {{west:number,east:number,south:number,north:number,topDepth:number,bottomDepth:number}}
     * @private
     */
    _bucketForDataset(dataset) {
        if (!dataset) return FULL_EXTENT;
        this._ensureBucketInitialized(dataset);
        const topDepth = dataset.clipping.depth.top;
        const bottomDepth = dataset.clipping.depth.bottom;
        const allSync = dataset.clipping?.allSync !== false;
        if (allSync) {
            const shared =
                this.curtain.active && this.curtain.preSnapshot ? this.curtain.preSnapshot : this.APP.clipping;
            return {
                west: shared.west,
                east: shared.east,
                south: shared.south,
                north: shared.north,
                topDepth,
                bottomDepth,
            };
        }
        return {
            west: dataset.clipping.geo.west,
            east: dataset.clipping.geo.east,
            south: dataset.clipping.geo.south,
            north: dataset.clipping.geo.north,
            topDepth,
            bottomDepth,
        };
    }

    // ====================================================================
    // UNIFORM PROPAGATION
    // ====================================================================

    /**
     * Push each clipping layer its box (degrees, km down); the layer clips
     * in its own frame. Three routing paths (Session 11):
     *   1. CURTAIN      — reference clips one way, follower the mirrored
     *                     opposite (_updateUniformsCurtain preserved).
     *   2. SYNCED       — dataset.clipping.allSync === true: the SHARED
     *                     APP.clipping box (depth stays the dataset's).
     *   3. INDEPENDENT  — dataset.clipping.allSync === false: the DATASET's
     *                     own box.
     */
    updateUniforms() {
        if (this.curtain.active) {
            this._updateUniformsCurtain();
            return;
        }
        const pm = this.APP.projectManager;
        for (const [datasetId, layer] of this.APP.layers?.declaring('clipping') || []) {
            layer.setClipping(this._bucketForDataset(pm?.getDataset?.(datasetId) || null));
        }
        // The probe's stings through a volume read what is kept only
        this.APP.dataAnalysisPanel?.clippingChanged?.();
    }

    // ====================================================================
    // CURTAIN CLIPPING — single-axis divider (S12)
    // ====================================================================
    //
    // Two participants split on ONE axis at a time (lon | lat | depth).
    // APP.clipping holds the shared slider window that BOTH participants
    // display — synced per Kaveh's S12 design note: "all slider values
    // should stay perfectly in sync; only the B(s) operand values clip
    // the opposite area they would outside curtain".
    //
    // Encoding:
    //   - On the curtain axis, BOTH sliders of the pair are synced to the
    //     same value (the divider). Moving one moves the other.
    //   - On non-curtain axes, sliders sit at the reference dataset's
    //     viewport full extent — visually signalling "not clipping" and
    //     available to trigger an axis switch on drag.
    //
    // Rendering:
    //   - A (reference) clips [vpLow, divider] on curtain axis; full on others.
    //   - B (follower)  clips [divider, vpHigh] on curtain axis; full on others.
    //   - Each layer clips in its own frame (its box).
    //   - Non-participants read curtain.preSnapshot as the synced bucket so
    //     their pre-curtain window survives (see _bucketForDataset).
    //
    // Axis switch on slider drag is handled in createFolder → sliderCb.

    /** Snapshot current APP.clipping for restore on curtain deactivation. */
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

    /** Midpoint of the two participants' viewport / depth overlap on the
     * requested axis. Falls back to union midpoint when ranges don't
     * intersect (truly mismatched pairs). */
    _curtainDividerForAxis(axis, refDataset, folDataset) {
        const mid = (aMin, aMax, bMin, bMax) => {
            const oMin = Math.max(aMin, bMin);
            const oMax = Math.min(aMax, bMax);
            return oMax > oMin ? (oMin + oMax) / 2 : (aMin + aMax + bMin + bMax) / 4;
        };
        if (axis === 'depth') {
            const rd = this._datasetDepthBounds(refDataset);
            const fd = this._datasetDepthBounds(folDataset);
            return mid(rd.min, rd.max, fd.min, fd.max);
        }
        const rv = this._datasetLonLatBounds(refDataset);
        const fv = this._datasetLonLatBounds(folDataset);
        return axis === 'lon'
            ? mid(rv.lonMin, rv.lonMax, fv.lonMin, fv.lonMax)
            : mid(rv.latMin, rv.latMax, fv.latMin, fv.latMax);
    }

    /** Write APP.clipping's shared curtain window: divider collapsed onto
     * the curtain axis (both pair sliders equal), reference's viewport
     * full-extent on non-curtain axes. */
    _writeSharedCurtainWindow(axis, divider, refDataset) {
        const clip = this.APP.clipping;
        const vp = this._datasetLonLatBounds(refDataset);
        const depth = this._datasetDepthBounds(refDataset);

        clip.west = vp.lonMin;
        clip.userWest = vp.lonMin;
        clip.east = vp.lonMax;
        clip.userEast = vp.lonMax;
        clip.south = vp.latMin;
        clip.userSouth = vp.latMin;
        clip.north = vp.latMax;
        clip.userNorth = vp.latMax;
        clip.topDepth = depth.min;
        clip.bottomDepth = depth.max;

        if (axis === 'lon') {
            clip.west = divider;
            clip.userWest = divider;
            clip.east = divider;
            clip.userEast = divider;
        } else if (axis === 'lat') {
            clip.south = divider;
            clip.userSouth = divider;
            clip.north = divider;
            clip.userNorth = divider;
        } else {
            clip.topDepth = divider;
            clip.bottomDepth = divider;
        }
    }

    /** Build the per-slot clip bucket for a curtain participant: full
     * viewport extent on all axes EXCEPT the curtain axis, where `role`
     * determines which side of the divider this participant clips. */
    _buildCurtainBucket(role, dataset) {
        const vp = this._datasetLonLatBounds(dataset);
        const depth = this._datasetDepthBounds(dataset);
        const axis = this.curtain.axis;
        const clip = this.APP.clipping;

        const bucket = {
            west: vp.lonMin,
            east: vp.lonMax,
            south: vp.latMin,
            north: vp.latMax,
            topDepth: depth.min,
            bottomDepth: depth.max,
            userWest: vp.lonMin,
            userEast: vp.lonMax,
            userSouth: vp.latMin,
            userNorth: vp.latMax,
        };

        if (axis === 'lon') {
            const divider = clip.west; // W and E are synced on curtain axis
            if (role === 'A') {
                bucket.east = divider;
                bucket.userEast = divider;
            } else {
                bucket.west = divider;
                bucket.userWest = divider;
            }
        } else if (axis === 'lat') {
            const divider = clip.south;
            if (role === 'A') {
                bucket.north = divider;
                bucket.userNorth = divider;
            } else {
                bucket.south = divider;
                bucket.userSouth = divider;
            }
        } else {
            const divider = clip.topDepth;
            if (role === 'A') bucket.bottomDepth = divider;
            else bucket.topDepth = divider;
        }
        return bucket;
    }

    /**
     * Curtain routing (S12 single-axis). Per volumetric slot:
     *   - reference (A) → [vpLow, divider] on curtain axis, full on others
     *   - follower  (B) → [divider, vpHigh] on curtain axis, full on others
     *   - other         → non-participant; _bucketForDataset routes via
     *                     preSnapshot (synced) or own bucket (independent)
     * Each slot normalizes against its own texture bounds so overlapping
     * volumes clip in their native coordinate systems.
     */
    _updateUniformsCurtain() {
        const APP = this.APP;
        const pm = APP.projectManager;
        const c = this.curtain;

        for (const [datasetId, layer] of APP.layers?.declaring('clipping') || []) {
            const dataset = pm?.getDataset?.(datasetId) || null;
            let bucket;
            if (datasetId === c.referenceId) {
                bucket = this._buildCurtainBucket('A', dataset);
            } else if (datasetId === c.followerId) {
                bucket = this._buildCurtainBucket('B', dataset);
            } else {
                bucket = this._bucketForDataset(dataset);
            }
            layer.setClipping(bucket);
        }
        this.APP.dataAnalysisPanel?.clippingChanged?.();
    }

    /** Get the dataset name for display in dialogs */
    _datasetName(datasetId) {
        const ds = this.APP.projectManager?.getDataset?.(datasetId);
        return ds?.name || datasetId || 'Unknown';
    }

    /**
     * Toggle curtain participation for a dataset.
     * S12: curtain starts single-axis on LONGITUDE at the midpoint of the
     * two participants' viewport overlap. Axis switch is driven by the
     * user dragging a slider on a different axis (see createFolder → sliderCb).
     *
     * @param {string} datasetId
     * @param {boolean} enabled
     */
    async setCurtainEnabled(datasetId, enabled) {
        const c = this.curtain;
        const pm = this.APP.projectManager;
        const newDataset = pm?.getDataset?.(datasetId) || null;

        if (enabled) {
            // ── Joining curtain ──
            if (c.enabledSets.size === 0) {
                // First dataset → staged as reference (A). No render change
                // until a follower joins.
                c.referenceId = datasetId;
                c.enabledSets.add(datasetId);
                log.info(`Curtain: ${this._datasetName(datasetId)} set as reference (A)`);
            } else if (c.enabledSets.size === 1) {
                // Second dataset → becomes follower (B), activate curtain.
                const refDataset = pm?.getDataset?.(c.referenceId) || null;
                c.followerId = datasetId;

                // Snapshot pre-curtain APP.clipping for restore on deactivate
                // and for non-participants during curtain mode.
                c.preSnapshot = this._cloneClipState();

                // Default axis: longitude. Divider: overlap midpoint.
                c.axis = 'lon';
                const divider = this._curtainDividerForAxis('lon', refDataset, newDataset);
                this._writeSharedCurtainWindow('lon', divider, refDataset);

                c.enabledSets.add(datasetId);
                c.active = true;
                this.updateFromGeo();
                this.syncSlidersForDataset(this.APP.projectManager?.activeDatasetId);
                log.info(
                    `Curtain activated: A=${this._datasetName(c.referenceId)}, B=${this._datasetName(c.followerId)}`
                );
            } else {
                // Third dataset → replacement dialog
                const nameA = this._datasetName(c.referenceId);
                const nameB = this._datasetName(c.followerId);
                const result = await PrismDialog.showThirdDatasetDialog(nameA, nameB);
                if (result === 'replaceA' || result === 'replaceB') {
                    if (result === 'replaceA') {
                        c.enabledSets.delete(c.referenceId);
                        c.referenceId = datasetId;
                    } else {
                        c.enabledSets.delete(c.followerId);
                        c.followerId = datasetId;
                    }
                    c.enabledSets.add(datasetId);
                    const refDataset = pm?.getDataset?.(c.referenceId) || null;
                    const folDataset = pm?.getDataset?.(c.followerId) || null;
                    const divider = this._curtainDividerForAxis(c.axis, refDataset, folDataset);
                    this._writeSharedCurtainWindow(c.axis, divider, refDataset);
                    this.updateFromGeo();
                    this.syncSlidersForDataset(this.APP.projectManager?.activeDatasetId);
                    log.info(
                        `Curtain: replaced ${result === 'replaceA' ? 'A' : 'B'} with ${this._datasetName(datasetId)}`
                    );
                }
                // else Cancel → do nothing
                return;
            }
        } else {
            // ── Leaving curtain ──
            if (!c.enabledSets.has(datasetId)) return;

            const tearDown = () => {
                const snap = c.preSnapshot;
                c.preSnapshot = null;
                c.active = false;
                if (snap) this._restoreFromState(snap);
            };

            if (datasetId === c.followerId) {
                c.enabledSets.delete(datasetId);
                c.followerId = null;
                tearDown();
                log.info('Curtain: follower left, deactivated');
            } else if (datasetId === c.referenceId) {
                const result = await PrismDialog.showDeactivationDialog();
                if (result === 'cascade' && c.followerId) {
                    // B becomes the staged reference; curtain deactivates.
                    c.enabledSets.delete(datasetId);
                    c.referenceId = c.followerId;
                    c.followerId = null;
                    tearDown();
                    log.info('Curtain: cascade — former follower is now standalone');
                } else {
                    c.enabledSets.clear();
                    c.referenceId = null;
                    c.followerId = null;
                    tearDown();
                    log.info('Curtain: clean break — both deactivated');
                }
            }
        }
    }

    /** Restore APP.clipping from a snapshot (used on curtain deactivation). */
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
    /**
     * Puts a clipping value back where a step of the project's history moved
     * it (kind 'clip': the shared box, a row's own, a row's depths), the
     * sliders following the selection (createFolder makes it).
     * @param {{field: string, userField?: string, bucket: string, rows: Object[]}} step
     * @param {number} value
     */
    restoreClip(step, value) {
        this._restoreClip?.(step, value);
    }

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
        // way in: depth_km = -altitude_m / 1000. UU-P07's [-5000, -2815000]
        // → slider range [5, 2815]. NCOM's [0, -5000] → slider range
        // [0, 5]. Ordering is normalised to [min, max] so the slider
        // doesn't flip regardless of how the source authored its array.
        const depthArr = dataset?.dataMetadata?.bounds?.depth;
        let minD = null,
            maxD = null;
        if (
            Array.isArray(depthArr) &&
            depthArr.length === 2 &&
            Number.isFinite(depthArr[0]) &&
            Number.isFinite(depthArr[1])
        ) {
            const depth0Km = -depthArr[0] / 1000;
            const depth1Km = -depthArr[1] / 1000;
            minD = Math.min(depth0Km, depth1Km);
            maxD = Math.max(depth0Km, depth1Km);
            this._activeDepthRange = { min: minD, max: maxD };
        }

        // Determine which bucket the sliders reflect for the active dataset.
        //   CURTAIN (any participant, or non-participant while active)
        //     → APP.clipping (shared window: curtain axis = divider; other
        //       axes at the reference's viewport full extent). Same values
        //       regardless of active dataset.
        //   SYNCED → geo from APP.clipping, depth from dataset.clipping.depth
        //   INDEPENDENT → geo + depth from dataset.clipping
        // Outside curtain, depth is always per-dataset (path B).
        const clip = this.APP.clipping;
        const allSync = !dataset || dataset.clipping?.allSync !== false;

        if (this.curtain.active) {
            // Curtain: sliders display APP.clipping directly (shared). Depth
            // slider RANGE still comes from the active dataset's own bounds
            // so the divider sits in a meaningful scale when the curtain
            // axis is depth. VALUES come from APP.clipping.
            if (minD !== null) {
                cp.setSliderRange('Top Depth (km)', minD, maxD, clip.topDepth);
                cp.setSliderRange('Bottom Depth (km)', minD, maxD, clip.bottomDepth);
            }
            cp.setValue('West (°)', clip.west);
            cp.setValue('East (°)', clip.east);
            cp.setValue('South (°)', clip.south);
            cp.setValue('North (°)', clip.north);
            cp.setValue('Top Depth (km)', clip.topDepth);
            cp.setValue('Bottom Depth (km)', clip.bottomDepth);
        } else {
            // Non-curtain: geo from shared or own (by allSync); depth always own.
            if (dataset) this._ensureBucketInitialized(dataset);
            const geo = allSync || !dataset ? clip : dataset.clipping.geo;
            const depthBucket = dataset?.clipping?.depth || { top: clip.topDepth, bottom: clip.bottomDepth };
            if (minD !== null) {
                depthBucket.top = Math.max(minD, Math.min(maxD, depthBucket.top));
                depthBucket.bottom = Math.max(minD, Math.min(maxD, depthBucket.bottom));
                cp.setSliderRange('Top Depth (km)', minD, maxD, depthBucket.top);
                cp.setSliderRange('Bottom Depth (km)', minD, maxD, depthBucket.bottom);
            }
            cp.setValue('West (°)', geo.west);
            cp.setValue('East (°)', geo.east);
            cp.setValue('South (°)', geo.south);
            cp.setValue('North (°)', geo.north);
            cp.setValue('Top Depth (km)', depthBucket.top);
            cp.setValue('Bottom Depth (km)', depthBucket.bottom);
        }

        // Top / Bottom cut only layers that clip in depth (volumes): greyed for the others (DEMs)
        const apt = dataset?.getVisualizationAptitudes?.();
        const depthClip = !apt || apt.clipsDepth;
        const why = 'Top / Bottom do not cut this layer yet';
        cp.setControlEnabled?.('Top Depth (km)', depthClip, why);
        cp.setControlEnabled?.('Bottom Depth (km)', depthClip, why);

        // Reflect the active dataset's sync-participation flag in the header.
        const clipFolder = cp.getFolder?.('Geographic Clipping');
        clipFolder?.setHeaderCheckboxValue(allSync);

        // Re-derive uniforms now that ranges / buckets are up to date.
        this.updateUniforms();
    }

    /**
     * Toggle sync-participation for a dataset (Session 11).
     * Called by the "(all sync)" header checkbox. Checking joins the dataset
     * into the synced group (its slot now follows APP.clipping); unchecking
     * drops it into independent mode (slot follows dataset.clipping bucket).
     *
     * Curtain + sync are mutually exclusive participation modes: unchecking
     * sync on a curtain participant exits curtain mode entirely (cleaner
     * than a hybrid state).
     *
     * @param {string} datasetId
     * @param {boolean} synced
     */
    setDatasetSyncEnabled(datasetId, synced) {
        const dataset = this.APP.projectManager?.getDataset?.(datasetId);
        if (!dataset) return;

        // If a curtain participant is opting out of sync, tear curtain down
        // and restore the pre-curtain shared window.
        if (!synced && (datasetId === this.curtain.referenceId || datasetId === this.curtain.followerId)) {
            const snap = this.curtain.preSnapshot;
            this.curtain.enabledSets.clear();
            this.curtain.referenceId = null;
            this.curtain.followerId = null;
            this.curtain.active = false;
            this.curtain.preSnapshot = null;
            this.APP.controlPanel?.setValue?.('Curtain Mode', false);
            if (snap) this._restoreFromState(snap);
            log.info('Curtain disabled: participant opted out of sync');
        }

        dataset.clipping.allSync = !!synced;
        if (!synced) this._ensureBucketInitialized(dataset);

        // Refresh sliders + uniforms to reflect the new routing.
        this.syncSlidersForDataset(dataset);
        log.info(`Dataset ${dataset.name} sync ${synced ? 'enabled' : 'disabled'}`);
    }

    // ====================================================================
    // SHARED BOX (a saved view keeps it: project files, spin-offs)
    // ====================================================================

    /** @returns {{west:number, east:number, south:number, north:number}} The shared box (degrees) */
    box() {
        const { west, east, south, north } = this.APP.clipping;
        return { west, east, south, north };
    }

    /**
     * The box a dataset is clipped to: the shared one while it follows it, else its own; its depths its own (Kaveh
     * 2026-11-27, Data Centre: what its pivot counts as shown)
     * @param {Object} dataset
     * @returns {{west:number,east:number,south:number,north:number,topDepth:number,bottomDepth:number}} Degrees, km down
     */
    boxOf(dataset) {
        return this._bucketForDataset(dataset);
    }

    /**
     * Set the shared box (a saved view's): every clipping layer gets its box
     * again, the sliders show the selected dataset's.
     * @param {{west:number, east:number, south:number, north:number}} box - Degrees
     */
    setBox(box) {
        const clip = this.APP.clipping;
        for (const side of ['west', 'east', 'south', 'north']) {
            if (!Number.isFinite(box?.[side])) continue;
            clip[side] = box[side];
            clip[`user${side[0].toUpperCase()}${side.slice(1)}`] = box[side];
        }
        this.updateFromGeo();
        const activeId = this.APP.projectManager?.activeDatasetId;
        if (activeId) this.syncSlidersForDataset(activeId);
    }

    // ====================================================================
    // VIEWPORT SYNC
    // ====================================================================

    /**
     * Reset clipping sliders to current viewport bounds (planar mode): its edges (Kaveh 2026-11-14, "Strike the
     * frame": the whole world's ±180° / ±90°; the edge cells' centres, ±179.5° / ±89.5° on the world view, clipped a
     * strip at 180° and the poles on the globe, and half a cell along every edge of a narrower view).
     */
    setPlanarClippingToViewport() {
        const APP = this.APP;
        if (APP.currentProjection !== 'planar') return;

        const { lonMin, lonMax, latMin, latMax } = this.vm.getViewEdges();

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

        log.info('Planar clipping set to viewport:', {
            lon: `${lonMin.toFixed(2)}° to ${lonMax.toFixed(2)}°`,
            lat: `${latMin.toFixed(2)}° to ${latMax.toFixed(2)}°`,
        });
    }

    /**
     * The shared box to the globe's data viewport box (GlobeViewport.box; Kaveh 2026-11-14: the clipping bound to the
     * data viewport on the globe as on the plane): its west past its east when it crosses 180°, every longitude
     * for a polar cap.
     * @param {{west: number, east: number, south: number, north: number}} box - Degrees
     */
    setGlobeClippingToViewport(box) {
        const APP = this.APP;
        if (APP.currentProjection !== 'spherical') return;
        const clip = APP.clipping;
        clip.west = box.west;
        clip.east = box.east;
        clip.south = box.south;
        clip.north = box.north;
        if (APP.controlPanel) {
            APP.controlPanel.setValue('West (°)', box.west);
            APP.controlPanel.setValue('East (°)', box.east);
            APP.controlPanel.setValue('South (°)', box.south);
            APP.controlPanel.setValue('North (°)', box.north);
        }
        this.updateFromGeo();
    }

    // ====================================================================
    // PROJECTION SWITCH
    // ====================================================================

    /**
     * The projection switched (APP.currentProjection already the new one): the clipping box stays as it was, its
     * longitudes, latitudes and depths, shared and each dataset's own (Kaveh 2026-11-14, "each time we change the
     * projection, the current clipping zones is conserved"); its values for the shaders follow the projection
     * shown, the sliders show the box.
     */
    followProjection() {
        this.updateFromGeo();
        const activeId = this.APP.projectManager?.activeDatasetId;
        if (activeId) this.syncSlidersForDataset(activeId);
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

        // Header sync-participation checkbox (Session 11).
        // `(all sync) ☑` → active dataset shares the synced group's clip window.
        // `(all sync) ☐` → active dataset uses its own bucket (independent).
        // Clipping itself is ALWAYS-ON for clippable datasets — the checkbox
        // only controls group participation.
        folder.setHeaderCheckbox(
            true,
            (checked) => {
                const activeId = APP.projectManager?.activeDatasetId;
                if (!activeId) return;
                self.setDatasetSyncEnabled(activeId, checked);
            },
            {
                label: '(all sync)',
                title: 'When checked, this dataset follows the group clipping window. When unchecked, it uses its own independent window.',
            }
        );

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

        // ── Slider callback factory (S12) ──
        // Curtain mode: single axis at a time (lon | lat | depth). All
        // slider drags route to the shared window APP.clipping. The curtain
        // axis's two sliders stay synced (both = divider); non-curtain
        // axes sit at the reference's viewport full extent. Dragging a
        // slider on a different axis switches curtain to that axis.
        // Non-curtain mode falls back to S11-path-B routing (depth always
        // per-dataset; geo to shared or own bucket by allSync flag).
        const FIELD_AXIS = {
            west: 'lon',
            east: 'lon',
            south: 'lat',
            north: 'lat',
            topDepth: 'depth',
            bottomDepth: 'depth',
        };
        const PARTNER_FIELD = {
            west: 'east',
            east: 'west',
            south: 'north',
            north: 'south',
            topDepth: 'bottomDepth',
            bottomDepth: 'topDepth',
        };
        const PARTNER_USER_FIELD = {
            west: 'userEast',
            east: 'userWest',
            south: 'userNorth',
            north: 'userSouth',
            // depth has no 'user' variant on APP.clipping
        };
        const FIELD_UI_LABEL = {
            west: 'West (°)',
            east: 'East (°)',
            south: 'South (°)',
            north: 'North (°)',
            topDepth: 'Top Depth (km)',
            bottomDepth: 'Bottom Depth (km)',
        };
        const DEPTH_FIELDS = { topDepth: 'top', bottomDepth: 'bottom' };

        // Release a curtain axis: write the reference's full viewport extent
        // into APP.clipping's axis pair and reflect both sliders in the UI.
        const releaseCurtainAxis = (axis) => {
            const pm = APP.projectManager;
            const refDataset = pm?.getDataset?.(self.curtain.referenceId) || null;
            const vp = self._datasetLonLatBounds(refDataset);
            const depth = self._datasetDepthBounds(refDataset);
            if (axis === 'lon') {
                clip.west = vp.lonMin;
                clip.userWest = vp.lonMin;
                clip.east = vp.lonMax;
                clip.userEast = vp.lonMax;
                controlPanel.setValue('West (°)', vp.lonMin);
                controlPanel.setValue('East (°)', vp.lonMax);
            } else if (axis === 'lat') {
                clip.south = vp.latMin;
                clip.userSouth = vp.latMin;
                clip.north = vp.latMax;
                clip.userNorth = vp.latMax;
                controlPanel.setValue('South (°)', vp.latMin);
                controlPanel.setValue('North (°)', vp.latMax);
            } else {
                clip.topDepth = depth.min;
                clip.bottomDepth = depth.max;
                controlPanel.setValue('Top Depth (km)', depth.min);
                controlPanel.setValue('Bottom Depth (km)', depth.max);
            }
        };

        function sliderCb(field, userField) {
            return (v) => {
                const pm = APP.projectManager;
                const activeId = pm?.activeDatasetId;
                const dataset = activeId ? pm?.getDataset?.(activeId) : null;

                if (self.curtain.active) {
                    const sliderAxis = FIELD_AXIS[field];
                    if (sliderAxis !== self.curtain.axis) {
                        // Axis switch: release old axis to reference viewport
                        // full extent; engage new axis with divider = v.
                        releaseCurtainAxis(self.curtain.axis);
                        self.curtain.axis = sliderAxis;
                    }
                    // Sync both pair sliders to divider = v (curtain axis).
                    clip[field] = v;
                    if (userField) clip[userField] = v;
                    const partner = PARTNER_FIELD[field];
                    clip[partner] = v;
                    const partnerUser = PARTNER_USER_FIELD[field];
                    if (partnerUser) clip[partnerUser] = v;
                    controlPanel.setValue(FIELD_UI_LABEL[partner], v);
                    self.updateFromGeo();
                    return;
                }

                // ── Non-curtain (S11 path B) ──
                const depthKey = DEPTH_FIELDS[field];
                if (depthKey) {
                    if (!dataset) return;
                    self._ensureBucketInitialized(dataset);
                    dataset.clipping.depth[depthKey] = v;
                    self.updateUniforms();
                    return;
                }
                const allSync = !dataset || dataset.clipping?.allSync !== false;
                if (allSync) {
                    clip[field] = v;
                    if (userField) clip[userField] = v;
                    self.updateFromGeo();
                } else {
                    self._ensureBucketInitialized(dataset);
                    dataset.clipping.geo[field] = v;
                    self.updateUniforms();
                }
            };
        }

        // A slider's gesture end: a step of the project's history on the box it moved, as sliderCb routes it
        // (Kaveh 2026-11-29, "All but the camera"): the shared box, a row's own, or a row's depths; none in curtain
        // mode (its pair of rows moves together)
        const bucketOf = (field, dataset) =>
            DEPTH_FIELDS[field] ? 'depth' : !dataset || dataset.clipping?.allSync !== false ? 'shared' : 'own';
        const clipCommit = (field, userField) => ({
            onCommit: (before, after, shown) => {
                if (self.curtain.active) return;
                const pm = APP.projectManager;
                const dataset = pm?.activeDatasetId ? pm.getDataset?.(pm.activeDatasetId) : null;
                const bucket = bucketOf(field, dataset);
                if (bucket !== 'shared' && !dataset) return;
                const rows = bucket === 'shared' ? [] : [rowOf(dataset)];
                projectHistory.record({
                    kind: 'clip',
                    field,
                    userField,
                    bucket,
                    rows,
                    label: `Clipping ${FIELD_UI_LABEL[field]}: ${shown(before)} → ${shown(after)}${rows.length ? ` (${dataset.name})` : ''}`,
                    before,
                    after,
                    merge: `clip:${bucket}:${rows[0]?.id ?? ''}:${field}`,
                });
            },
        });
        // An undo or redo puts a value back in the box it moved (restoreClip); the sliders show the selection's box
        this._restoreClip = (step, value) => {
            const pm = APP.projectManager;
            if (step.bucket === 'shared') {
                clip[step.field] = value;
                if (step.userField) clip[step.userField] = value;
                self.updateFromGeo();
            } else {
                const dataset = step.rows?.[0] ? findRow(pm, step.rows[0]) : null;
                if (!dataset) return;
                self._ensureBucketInitialized(dataset);
                if (step.bucket === 'depth') dataset.clipping.depth[DEPTH_FIELDS[step.field]] = value;
                else dataset.clipping.geo[step.field] = value;
                self.updateUniforms();
            }
            if (pm?.activeDatasetId) self.syncSlidersForDataset(pm.activeDatasetId);
            else if (step.bucket === 'shared') controlPanel.setValue(FIELD_UI_LABEL[step.field], value);
        };

        const iw = opts.initialWest ?? clip.west;
        const ie = opts.initialEast ?? clip.east;
        const is_ = opts.initialSouth ?? clip.south;
        const in_ = opts.initialNorth ?? clip.north;

        const degrees = (v) => v.toFixed(2) + '°';
        const km = (v) => v.toFixed(0) + ' km';
        folder.addSlider(
            'West (°)',
            -180,
            180,
            0.1,
            iw,
            sliderCb('west', 'userWest'),
            degrees,
            clipCommit('west', 'userWest')
        );
        folder.addSlider(
            'East (°)',
            -180,
            180,
            0.1,
            ie,
            sliderCb('east', 'userEast'),
            degrees,
            clipCommit('east', 'userEast')
        );
        folder.addSlider(
            'South (°)',
            -90,
            90,
            0.1,
            is_,
            sliderCb('south', 'userSouth'),
            degrees,
            clipCommit('south', 'userSouth')
        );
        folder.addSlider(
            'North (°)',
            -90,
            90,
            0.1,
            in_,
            sliderCb('north', 'userNorth'),
            degrees,
            clipCommit('north', 'userNorth')
        );
        folder.addSlider(
            'Top Depth (km)',
            DEPTH_MIN,
            DEPTH_MAX,
            10,
            DEPTH_MIN,
            sliderCb('topDepth', null),
            km,
            clipCommit('topDepth', null)
        );
        folder.addSlider(
            'Bottom Depth (km)',
            DEPTH_MIN,
            DEPTH_MAX,
            10,
            DEPTH_MAX,
            sliderCb('bottomDepth', null),
            km,
            clipCommit('bottomDepth', null)
        );

        folder.addButton('Reset Clipping', () => {
            // If curtain is active / staged, deactivate it first (skip dialog).
            // Don't restore preSnapshot — the reset logic below writes its
            // own full-extent window.
            if (self.curtain.active || self.curtain.enabledSets.size > 0) {
                self.curtain.enabledSets.clear();
                self.curtain.referenceId = null;
                self.curtain.followerId = null;
                self.curtain.active = false;
                self.curtain.preSnapshot = null;
                if (controlPanel) controlPanel.setValue('Curtain Mode', false);
                log.info('Curtain deactivated by reset');
            }

            // Reset clears the active dataset's depth bucket (always
            // per-dataset) + resets the bucket the geo sliders reflect:
            //   INDEPENDENT → active dataset's own geo to full extent
            //   SYNCED      → shared APP.clipping geo to viewport / globe
            const pm = APP.projectManager;
            const activeId = pm?.activeDatasetId;
            const dataset = activeId ? pm?.getDataset?.(activeId) : null;
            const allSync = !dataset || dataset.clipping?.allSync !== false;

            // Depth reset (always per-dataset)
            if (dataset) {
                const db = self._datasetDepthBounds(dataset);
                dataset.clipping.depth.top = db.min;
                dataset.clipping.depth.bottom = db.max;
                dataset._clippingBucketInitialized = true;
            }

            if (!allSync) {
                dataset.clipping.geo.west = -180;
                dataset.clipping.geo.east = 180;
                dataset.clipping.geo.south = -90;
                dataset.clipping.geo.north = 90;
                self.syncSlidersForDataset(dataset);
                log.info(`Clipping reset (independent) for ${dataset.name}`);
                return;
            }

            clip.userWest = -180;
            clip.userEast = 180;
            clip.userSouth = -90;
            clip.userNorth = 90;
            if (APP.currentProjection === 'planar') {
                self.setPlanarClippingToViewport();
            } else {
                // The globe's data viewport box: the whole globe (a state saved before 2026-11-23: its own box)
                const b = self.vm?.globe?.box() ?? { west: -180, east: 180, south: -90, north: 90 };
                clip.topDepth = DEPTH_MIN;
                clip.bottomDepth = DEPTH_MAX;
                self.setGlobeClippingToViewport(b);
            }
            // Push the dataset's reset depth into the slider display.
            if (dataset) self.syncSlidersForDataset(dataset);
            log.info('Clipping reset');
        });

        return folder;
    }
}
