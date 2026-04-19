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
     * Recompute the SHARED synced bucket's normalized values + re-push to
     * all renderers. Called whenever a slider move edits APP.clipping or
     * the viewport changes. Per-slot normalization happens inside
     * updateUniforms — this method only refreshes the shared bucket's
     * canonical values[] so legacy readers still see consistent state.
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

    /**
     * Compute the lon/lat normalization bounds for a specific dataset.
     * Planar: prefers the dataset's own `_viewportGeo` (the lon/lat envelope
     * the slot's texture was built against) so each slot's clipping works in
     * ITS texture coordinate system. Falls back to the current active
     * viewport when a dataset has no stored envelope (legacy path).
     * Spherical: always full-globe (shader samples the whole sphere).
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
        const vg = dataset?._viewportGeo;
        if (vg?.lon && vg?.lat) {
            return {
                lonMin: Math.min(vg.lon[0], vg.lon[1]),
                lonMax: Math.max(vg.lon[0], vg.lon[1]),
                latMin: Math.min(vg.lat[0], vg.lat[1]),
                latMax: Math.max(vg.lat[0], vg.lat[1]),
            };
        }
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
     * Used when a dataset leaves the synced group the first time so its
     * bucket doesn't start with stale defaults (UU-P07's [0, 2815] km
     * would clip NCOM to nothing). Respects any values the user has
     * already edited by leaving non-default geo/depth alone.
     *
     * @param {Object} dataset
     * @private
     */
    _ensureBucketInitialized(dataset) {
        if (!dataset || dataset._clippingBucketInitialized) return;
        const db = this._datasetDepthBounds(dataset);
        const d = dataset.clipping.depth;
        // Only replace if still at constructor defaults
        if (d.top === 0 && d.bottom === 2815) {
            d.top = db.min;
            d.bottom = db.max;
        } else {
            d.top = Math.max(db.min, Math.min(db.max, d.top));
            d.bottom = Math.max(db.min, Math.min(db.max, d.bottom));
        }
        dataset._clippingBucketInitialized = true;
    }

    /**
     * Read the current "source bucket" (physical units) for a dataset — the
     * lat/lon/depth values that drive its slot's normalized clippingValues.
     *
     * S11-followup (path B): depth is ALWAYS per-dataset. Datasets have
     * incompatible depth ranges (UU-P07 −5..2815 km vs NCOM 0..5 km) so
     * a shared depth bucket clipped one to a sliver of the other's range.
     * Geographic (lat/lon) uses absolute degrees and shares meaningfully
     * across synced datasets.
     *
     *   CURTAIN participant → state bucket (geo + depth from state)
     *   SYNCED              → geo from APP.clipping; depth from dataset
     *   INDEPENDENT         → geo + depth from dataset
     *
     * @param {Object} dataset
     * @returns {{west:number,east:number,south:number,north:number,topDepth:number,bottomDepth:number}}
     * @private
     */
    _bucketForDataset(dataset) {
        if (!dataset) return FULL_EXTENT;
        if (this.curtain.active) {
            if (dataset.id === this.curtain.referenceId && this.curtain.stateA) {
                return this.curtain.stateA;
            }
            if (dataset.id === this.curtain.followerId && this.curtain.stateB) {
                return this.curtain.stateB;
            }
        }
        this._ensureBucketInitialized(dataset);
        const topDepth = dataset.clipping.depth.top;
        const bottomDepth = dataset.clipping.depth.bottom;
        const allSync = dataset.clipping?.allSync !== false;
        if (allSync) {
            const shared = this.APP.clipping;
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

    /**
     * Write a bucket's 6 normalized [0,1] values into `out`, using the
     * DATASET's own lon/lat/depth bounds for normalization — so every slot
     * sees clipping in its OWN texture coordinate system.
     *
     * @param {Object} bucket — {west,east,south,north,topDepth,bottomDepth}
     * @param {Object} dataset
     * @param {number[]} out — length 6 array to fill
     * @private
     */
    _normalizeBucketForSlot(bucket, dataset, out) {
        const lb = this._datasetLonLatBounds(dataset);
        const db = this._datasetDepthBounds(dataset);
        const lonRange = lb.lonMax - lb.lonMin || 1;
        const latRange = lb.latMax - lb.latMin || 1;

        if (this.APP.currentProjection === 'planar') {
            out[0] = Math.max(0, Math.min(1, (bucket.west - lb.lonMin) / lonRange));
            out[3] = Math.max(0, Math.min(1, (bucket.east - lb.lonMin) / lonRange));
            out[1] = Math.max(0, Math.min(1, (lb.latMax - bucket.north) / latRange));
            out[4] = Math.max(0, Math.min(1, (lb.latMax - bucket.south) / latRange));
        } else {
            out[0] = (bucket.west + 180) / 360;
            out[3] = (bucket.east + 180) / 360;
            out[1] = (90 - bucket.north) / 180;
            out[4] = (90 - bucket.south) / 180;
        }
        out[2] = Math.max(0, Math.min(1, (bucket.topDepth - db.min) / db.range));
        out[5] = Math.max(0, Math.min(1, (bucket.bottomDepth - db.min) / db.range));
    }

    // ====================================================================
    // UNIFORM PROPAGATION
    // ====================================================================

    /**
     * Propagate clipping values to every renderer's per-slot uniform.
     * Three routing paths (Session 11):
     *   1. CURTAIN      — reference clips one way, follower the mirrored
     *                     opposite (_updateUniformsCurtain preserved).
     *   2. SYNCED       — dataset.clipping.allSync === true: normalize the
     *                     SHARED APP.clipping bucket against the slot's own
     *                     texture bounds and write into slot.clipValues.
     *   3. INDEPENDENT  — dataset.clipping.allSync === false: normalize the
     *                     DATASET's own bucket against the slot's bounds.
     */
    updateUniforms() {
        if (this.curtain.active) {
            this._updateUniformsCurtain();
            return;
        }
        const APP = this.APP;
        const pm = APP.projectManager;

        if (APP.volumeRenderer) {
            const slots = APP.volumeRenderer._datasetSlots;
            if (slots && slots.size > 0) {
                for (const [datasetId, slot] of slots) {
                    const dataset = pm?.getDataset?.(datasetId) || null;
                    const bucket = this._bucketForDataset(dataset);
                    this._normalizeBucketForSlot(bucket, dataset, slot.clipValues);
                    if (slot.materialPlanar) {
                        slot.materialPlanar.uniforms.clippingValues.value = slot.clipValues;
                    }
                    if (slot.materialSpherical) {
                        slot.materialSpherical.uniforms.clippingValues.value = slot.clipValues;
                    }
                }
            } else {
                // Legacy bootstrap window — no slots registered yet. Fall
                // back to the pre-S11 pattern so tests that touch the
                // renderer before a dataset activates still see sane values.
                const vvals = APP.clipping.values;
                [APP.volumeRenderer.materialPlanar, APP.volumeRenderer.materialSpherical].forEach((mat) => {
                    if (mat?.uniforms?.clippingValues) mat.uniforms.clippingValues.value = vvals;
                });
            }
        }

        // DEM renderers — absolute geographic bounds, per-dataset bucket.
        // When a DEM's allSync flag is false, it follows its own
        // dataset.clipping.geo window (independent of volumes).
        this._pushDEMClipping();
    }

    /**
     * Push per-DEM geographic clipping bounds. Uses the DEM's per-dataset
     * bucket when allSync is false, else the shared APP.clipping bucket.
     * Called from updateUniforms (synced/independent path) and restoreFromState.
     * @private
     */
    _pushDEMClipping() {
        const APP = this.APP;
        const pm = APP.projectManager;
        const push = (datasetId, renderer) => {
            if (!renderer) return;
            const ds = pm?.getDataset?.(datasetId);
            const allSync = !ds || ds.clipping?.allSync !== false;
            const bucket = allSync
                ? {
                      west: APP.clipping.userWest,
                      east: APP.clipping.userEast,
                      south: APP.clipping.userSouth,
                      north: APP.clipping.userNorth,
                  }
                : (this._ensureBucketInitialized(ds),
                  {
                      west: ds.clipping.geo.west,
                      east: ds.clipping.geo.east,
                      south: ds.clipping.geo.south,
                      north: ds.clipping.geo.north,
                  });
            renderer.setGeoClipping(bucket);
        };
        push(pm?.gebcoDatasetId, APP.demRendererGEBCO);
        push(pm?.vggDatasetId, APP.demRendererVGG);
    }

    // ====================================================================
    // CURTAIN CLIPPING
    // ====================================================================

    /** Snapshot current APP.clipping into a standalone state object.
     * Path B: depth is per-dataset, so a curtain state clones depth from
     * the participant dataset's own bucket (falls back to shared values
     * if no dataset is supplied for legacy callers). */
    _cloneClipState(dataset = null) {
        const c = this.APP.clipping;
        let topDepth = c.topDepth;
        let bottomDepth = c.bottomDepth;
        if (dataset?.clipping?.depth) {
            this._ensureBucketInitialized(dataset);
            topDepth = dataset.clipping.depth.top;
            bottomDepth = dataset.clipping.depth.bottom;
        }
        return {
            west: c.west,
            east: c.east,
            south: c.south,
            north: c.north,
            topDepth,
            bottomDepth,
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

    /**
     * Curtain routing (Session 11). Iterates EVERY volumetric slot:
     *   - reference (A)  → stateA
     *   - follower  (B)  → stateB
     *   - other       → synced (APP.clipping) or dataset's own bucket
     * Each slot's values are normalized against its own texture bounds so
     * overlapping volumes clip in their native coordinate systems.
     */
    _updateUniformsCurtain() {
        const APP = this.APP;
        const pm = APP.projectManager;
        const c = this.curtain;

        if (APP.volumeRenderer) {
            const slots = APP.volumeRenderer._datasetSlots;
            if (slots && slots.size > 0) {
                for (const [datasetId, slot] of slots) {
                    const dataset = pm?.getDataset?.(datasetId) || null;
                    let bucket;
                    if (datasetId === c.referenceId && c.stateA) {
                        bucket = c.stateA;
                    } else if (datasetId === c.followerId && c.stateB) {
                        bucket = c.stateB;
                    } else {
                        bucket = this._bucketForDataset(dataset);
                    }
                    this._normalizeBucketForSlot(bucket, dataset, slot.clipValues);
                    if (slot.materialPlanar) {
                        slot.materialPlanar.uniforms.clippingValues.value = slot.clipValues;
                    }
                    if (slot.materialSpherical) {
                        slot.materialSpherical.uniforms.clippingValues.value = slot.clipValues;
                    }
                }
            }
        }

        // DEM participants: use curtain state's geographic bucket.
        const pushDEMFromState = (datasetId, renderer) => {
            if (!renderer) return;
            let state = null;
            if (datasetId === c.referenceId) state = c.stateA;
            else if (datasetId === c.followerId) state = c.stateB;
            if (state) {
                renderer.setGeoClipping({
                    west: state.userWest ?? state.west,
                    east: state.userEast ?? state.east,
                    south: state.userSouth ?? state.south,
                    north: state.userNorth ?? state.north,
                });
                return;
            }
            // Non-participant DEM — follow synced/independent routing
            const ds = pm?.getDataset?.(datasetId);
            const allSync = !ds || ds.clipping?.allSync !== false;
            if (allSync) {
                renderer.setGeoClipping({
                    west: APP.clipping.userWest,
                    east: APP.clipping.userEast,
                    south: APP.clipping.userSouth,
                    north: APP.clipping.userNorth,
                });
            } else {
                this._ensureBucketInitialized(ds);
                renderer.setGeoClipping({
                    west: ds.clipping.geo.west,
                    east: ds.clipping.geo.east,
                    south: ds.clipping.geo.south,
                    north: ds.clipping.geo.north,
                });
            }
        };
        pushDEMFromState(pm?.gebcoDatasetId, APP.demRendererGEBCO);
        pushDEMFromState(pm?.vggDatasetId, APP.demRendererVGG);
    }

    /** Get the dataset name for display in dialogs */
    _datasetName(datasetId) {
        const ds = this.APP.projectManager?.getDataset?.(datasetId);
        return ds?.name || datasetId || 'Unknown';
    }

    /**
     * Initialize a curtain split between two participants at the MIDPOINT of
     * their viewport / depth overlap. Each state sits in its participant's
     * OWN viewport bounds (A = west / north / top half; B = east / south /
     * bottom half). Replaces the prior opposing-edge init that read geo
     * from APP.clipping (whichever viewport was last set by the last-active
     * dataset) and split at that edge — which placed stateB outside at
     * least one participant's viewport whenever the participants shared
     * (or nearly shared) a viewport smaller than the global extent.
     *
     * When viewports / depth ranges don't overlap (truly mismatched pairs),
     * falls back to the midpoint of the union — the initial curtain line
     * ends up outside both participants, renders don't crash, and the user
     * can drag the sliders to reconcile. Targeted use case is
     * matching-spec pairs (NCOM-temperature + NCOM-salinity; GEBCO + VGG).
     *
     * @param {Object} stateA — reference state (already allocated via _cloneClipState)
     * @param {Object} stateB — follower state (already allocated)
     * @param {Object} refDataset
     * @param {Object} folDataset
     * @private
     */
    _initCurtainSplit(stateA, stateB, refDataset, folDataset) {
        const refVp = this._datasetLonLatBounds(refDataset);
        const folVp = this._datasetLonLatBounds(folDataset);
        const refDepth = this._datasetDepthBounds(refDataset);
        const folDepth = this._datasetDepthBounds(folDataset);

        // Lon/Lat/Depth divider: midpoint of overlap, falling back to
        // midpoint of the union when ranges don't intersect.
        const mid = (aMin, aMax, bMin, bMax) => {
            const oMin = Math.max(aMin, bMin);
            const oMax = Math.min(aMax, bMax);
            return oMax > oMin ? (oMin + oMax) / 2 : (aMin + aMax + bMin + bMax) / 4;
        };
        const midLon = mid(refVp.lonMin, refVp.lonMax, folVp.lonMin, folVp.lonMax);
        const midLat = mid(refVp.latMin, refVp.latMax, folVp.latMin, folVp.latMax);
        const midDepth = mid(refDepth.min, refDepth.max, folDepth.min, folDepth.max);

        // A: west / north / top halves, clipped to A's own viewport bounds.
        stateA.west = refVp.lonMin;
        stateA.userWest = refVp.lonMin;
        stateA.east = midLon;
        stateA.userEast = midLon;
        stateA.south = refVp.latMin;
        stateA.userSouth = refVp.latMin;
        stateA.north = midLat;
        stateA.userNorth = midLat;
        stateA.topDepth = refDepth.min;
        stateA.bottomDepth = midDepth;

        // B: east / south / bottom halves, clipped to B's own viewport bounds.
        stateB.west = midLon;
        stateB.userWest = midLon;
        stateB.east = folVp.lonMax;
        stateB.userEast = folVp.lonMax;
        stateB.south = midLat;
        stateB.userSouth = midLat;
        stateB.north = folVp.latMax;
        stateB.userNorth = folVp.latMax;
        stateB.topDepth = midDepth;
        stateB.bottomDepth = folDepth.max;
    }

    /**
     * Toggle curtain participation for a dataset.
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
                // First dataset → becomes reference (A)
                c.referenceId = datasetId;
                c.stateA = this._cloneClipState(newDataset);
                c.enabledSets.add(datasetId);
                log.info(`Curtain: ${this._datasetName(datasetId)} set as reference (A)`);
            } else if (c.enabledSets.size === 1) {
                // Second dataset → becomes follower (B), activate curtain.
                // S12: initial split at midpoint of the two participants'
                // viewport/depth overlap (see _initCurtainSplit). Works
                // cleanly for matching-spec pairs (NCOM temp + NCOM salinity;
                // GEBCO + VGG) which is the targeted use case.
                const refDataset = pm?.getDataset?.(c.referenceId) || null;
                c.followerId = datasetId;
                c.stateB = this._cloneClipState(newDataset);
                this._initCurtainSplit(c.stateA, c.stateB, refDataset, newDataset);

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
                    c.stateA = this._cloneClipState(newDataset);
                    const folDataset = pm?.getDataset?.(c.followerId) || null;
                    this._initCurtainSplit(c.stateA, c.stateB, newDataset, folDataset);
                    c.enabledSets.add(datasetId);
                    this._updateFromGeoCurtain();
                    this.syncSlidersForDataset(this.APP.projectManager?.activeDatasetId);
                    log.info(`Curtain: replaced A with ${this._datasetName(datasetId)}`);
                } else if (result === 'replaceB') {
                    c.enabledSets.delete(c.followerId);
                    c.followerId = datasetId;
                    c.stateB = this._cloneClipState(newDataset);
                    const refDataset = pm?.getDataset?.(c.referenceId) || null;
                    this._initCurtainSplit(c.stateA, c.stateB, refDataset, newDataset);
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
        //   CURTAIN participant → curtain state (geo + depth)
        //   SYNCED → geo from APP.clipping, depth from dataset.clipping.depth
        //   INDEPENDENT → geo + depth from dataset.clipping
        // Depth is always per-dataset (path B): different datasets have
        // incompatible depth ranges; a shared physical depth window clipped
        // datasets with larger ranges to slivers of the active's window.
        const clip = this.APP.clipping;
        const curtainState = this.curtain.active
            ? datasetId === this.curtain.referenceId
                ? this.curtain.stateA
                : datasetId === this.curtain.followerId
                  ? this.curtain.stateB
                  : null
            : null;
        const allSync = !dataset || dataset.clipping?.allSync !== false;

        if (curtainState) {
            // Curtain state bucket drives BOTH geo and depth for participants.
            if (minD !== null) {
                cp.setSliderRange('Top Depth (km)', minD, maxD, curtainState.topDepth);
                cp.setSliderRange('Bottom Depth (km)', minD, maxD, curtainState.bottomDepth);
            }
            cp.setValue('West (°)', curtainState.west);
            cp.setValue('East (°)', curtainState.east);
            cp.setValue('South (°)', curtainState.south);
            cp.setValue('North (°)', curtainState.north);
            cp.setValue('Top Depth (km)', curtainState.topDepth);
            cp.setValue('Bottom Depth (km)', curtainState.bottomDepth);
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

        // If a curtain participant is opting out of sync, tear curtain down.
        if (!synced && (datasetId === this.curtain.referenceId || datasetId === this.curtain.followerId)) {
            this.curtain.enabledSets.clear();
            this.curtain.referenceId = null;
            this.curtain.followerId = null;
            this.curtain.active = false;
            this.curtain.stateA = null;
            this.curtain.stateB = null;
            this.APP.controlPanel?.setValue?.('Curtain Mode', false);
            log.info('Curtain disabled: participant opted out of sync');
        }

        dataset.clipping.allSync = !!synced;
        if (!synced) this._ensureBucketInitialized(dataset);

        // Refresh sliders + uniforms to reflect the new routing.
        this.syncSlidersForDataset(dataset);
        log.info(`Dataset ${dataset.name} sync ${synced ? 'enabled' : 'disabled'}`);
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

        // ── Slider callback factory (Session 11 — path B) ──
        // DEPTH sliders always write to the active dataset's own clipping.depth
        // (depth ranges differ too much between datasets for shared sync).
        // GEO sliders route by mode:
        //   CURTAIN participant → curtain state (+ mirror partner edge)
        //   SYNCED (allSync=true OR no active dataset) → shared APP.clipping
        //   INDEPENDENT (allSync=false) → dataset.clipping.geo
        const DEPTH_FIELDS = { topDepth: 'top', bottomDepth: 'bottom' };
        function sliderCb(field, userField) {
            return (v) => {
                const pm = APP.projectManager;
                const activeId = pm?.activeDatasetId;
                const dataset = activeId ? pm?.getDataset?.(activeId) : null;
                const depthKey = DEPTH_FIELDS[field];

                if (self.curtain.active) {
                    const isRef = activeId === self.curtain.referenceId;
                    const isFol = activeId === self.curtain.followerId;
                    if (isRef || isFol) {
                        const state = isRef ? self.curtain.stateA : self.curtain.stateB;
                        state[field] = v;
                        if (userField) state[userField] = v;
                        self._mirrorCurtainEdge(field, v, isRef);
                        self._updateFromGeoCurtain();
                        return;
                    }
                    // Non-participant: fall through to synced/independent route below.
                }

                if (depthKey) {
                    // Depth is always per-dataset. Without an active dataset
                    // (bootstrap window), there's nothing to write — bail.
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
                }
                self.updateUniforms();
            }
            // Push the dataset's reset depth into the slider display.
            if (dataset) self.syncSlidersForDataset(dataset);
            log.info('Clipping reset');
        });

        return folder;
    }
}
