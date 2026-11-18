/**
 * TrackLayer.js - Layer of a tracks dataset (timed trajectories of tracked
 * individuals). The data is the CSV at dataSource.path, or the table of a
 * local import the dataset holds (`_localData`: {text} from a CSV file,
 * {headers, rows} from a sheet), read by the dataset's import profile
 * (trackingMetadata.profile). Once loaded, the layer writes the profile,
 * individuals, time range and bounds back to the dataset and joins the
 * timeline, which reveals each track up to the scrubbed time.
 */
import { createTrackingTooltipProvider } from '../ui/providers/TrackingTooltipProvider.js';
import { OLDER_TRACK_PROFILE } from '../data/import/trackProfiles.js';
import { GLOBE_R, STACK_OFFSET_M, metersToWorldY } from '../utils/CoordinateTransforms.js';
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';
import { datasetBBox, progressIn, shownDate } from './common.js';
import { GlobeBoxClip, grownRadius, throttled } from './grownGlobe.js';

const log = createLogger('TrackLayer');

const MIN_SPAN_DEG = 0.1; // a single position still has an area to frame

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `timeline` {register, unregister,
 *   setTimeRange, progress}, `camera()` and `canvas()` size the arrows
 */
export function createTrackLayer(dataset, host) {
    return new TrackLayer(dataset, host);
}

/**
 * @param {Object} app - APP
 * @returns {Object[]} TrackingRenderers drawing tracks: one per tracks layer
 */
export function trackRenderers(app) {
    if (!app?.layers) return [];
    return [...app.layers.values()].filter((l) => l instanceof TrackLayer && l.renderer).map((l) => l.renderer);
}

/**
 * @param {Object} app - APP
 * @param {string} datasetId
 * @returns {Object|null} The TrackingRenderer drawing that tracks dataset
 */
export function trackRendererOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof TrackLayer ? layer.renderer : null;
}

class TrackLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.renderer = null; // TrackingRenderer, made by _load (three/addons stay out of the core imports)
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._opacity = null; // materials take the layer's opacity once made
        this._order = null;
        this._clip = new GlobeBoxClip(); // on the globe, only inside its data viewport box
        this._growth = 1;
        // The head markers (labels) follow the box at most every 100 ms while keys move it
        this._replace = throttled(() => this.renderer?.updatePositions());
        this._hover = createTrackingTooltipProvider(null, () => (this.renderer ? [this.renderer] : []));
        /** Resolves true once the tracks are drawn, false when they could not load. */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`Tracks of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _load() {
        const { TrackingRenderer } = await import('../rendering/renderers/TrackingRenderer.js');
        if (this._disposed) return false;
        const r = new TrackingRenderer(this.host.scene, {
            yOffset: metersToWorldY(STACK_OFFSET_M.tracking),
            projection: this._mode,
            globeClip: this._clip,
        });
        r.init();
        this.renderer = r;
        this._applyGrowth();
        r.root.visible = this._visible;
        if (this._order !== null) r.root.renderOrder = this._order;
        if (this._view) this.setViewport(this._view);

        const ds = this.dataset;
        const tm = ds.trackingMetadata;
        // Its import profile; older files name none and were read by the HMS seabirds rules
        const options = {
            profile: tm.profile ?? OLDER_TRACK_PROFILE,
            qualityFlagColumns: tm.qualityFlagColumns,
            qualityFilterEnabled: tm.qualityFilterEnabled,
        };
        const local = ds._localData;
        let ok;
        if (local?.rows) ok = await r.loadFromRows(local.rows, local.headers, tm.columnMapping, options);
        else if (local?.text != null) ok = await r.loadFromFile(new Blob([local.text]), tm.columnMapping, options);
        else ok = await r.loadData(dataUrl(ds.dataSource?.path || ''), tm.columnMapping, options);
        if (!ok || this._disposed) return false;

        const loader = r.dataLoader;
        tm.profile = loader.profile; // saved with the dataset
        tm.hierarchy = loader.getHierarchy();
        tm.individualColors = { ...loader.individualColors };
        tm.qualityFiltered = loader.qualityFiltered;
        const range = loader.getTimeRange();
        if (Number.isFinite(range.min) && Number.isFinite(range.max)) tm.timeRange = range;
        const bounds = recordBounds(loader.allData);
        if (bounds) ds.dataMetadata.bounds = bounds;

        if (this._opacity !== null) r.setOpacity(this._opacity);
        // Join the timeline where it stands; the first frame is drawn whole.
        r.skipSmoothing = true;
        this.setProgress(this.host.timeline?.progress?.() ?? 0);
        r.skipSmoothing = false;
        this.host.timeline?.register(this);
        if (tm.timeRange.max > tm.timeRange.min) this.host.timeline?.setTimeRange(tm.timeRange);
        return true;
    }

    /**
     * Timeline: in Sync mode each track drawn up to `progress` of its own
     * campaign (every bird from its start); in Chrono mode up to the shown date.
     */
    setProgress(progress) {
        const r = this.renderer;
        if (!r) return;
        r.showAllCampaigns = this.host.timeline?.mode?.() !== 'chrono';
        const own = r.dataLoader?.getTimeRange?.();
        const chrono = !r.showAllCampaigns && own?.max > own?.min;
        r.setProgress(chrono ? progressIn(own, shownDate(this.host.timeline?.range?.(), progress, own)) : progress);
    }

    // The animator sets this around scrubs so the whole step is drawn at once.
    get skipSmoothing() {
        return this.renderer?.skipSmoothing ?? false;
    }

    set skipSmoothing(value) {
        if (this.renderer) this.renderer.skipSmoothing = value;
    }

    /** Per frame: screen-space arrows follow the camera. */
    tick() {
        const r = this.renderer;
        if (!r?.arrowMode) return;
        r.setArrowCamera(this.host.camera?.(), this.host.canvas?.());
        r.refreshArrows();
    }

    setVisible(visible) {
        this._visible = !!visible;
        if (this.renderer) this.renderer.root.visible = this._visible;
    }

    // Hover (K09): the position or arrow under the pointer
    hoverTargets(raycaster, camDist) {
        return this._hover.isActive() ? this._hover.getTargets(raycaster, camDist) : [];
    }

    hoverInfo(hit, event) {
        return this._hover.onHit(hit, event);
    }

    // Its answer is the one shown: the fix's Raw Data row lights up
    hoverShown() {
        this.host.hovered?.({ datasetId: this.dataset.id, key: this._hover.key() });
    }

    hoverEnd() {
        this._hover.onMiss();
        this.host.hovered?.({ datasetId: this.dataset.id, key: null });
    }

    setProjection(mode) {
        this._mode = mode;
        this._clip.set(this._clip.box, mode === 'spherical');
        this._applyGrowth();
        this.renderer?.setProjection(mode);
    }

    /** The globe grown k times: its lift divided by k (every track at one radius: the root scaled, globe only). */
    setGrowth(k) {
        this._growth = k;
        this._applyGrowth();
    }

    _applyGrowth() {
        const s = this._mode === 'spherical' ? grownRadius(GLOBE_R.tracking, this._growth) / GLOBE_R.tracking : 1;
        this.renderer?.root?.scale.setScalar(s);
    }

    /** The globe's data viewport box: drawn, hovered and marked only inside it. */
    setGlobeBox(box) {
        this._clip.set(box, this._mode === 'spherical');
        this._replace();
    }

    setViewport(view) {
        this._view = view;
        const r = this.renderer;
        if (!r) return;
        r.setViewport(view.lonMin, view.lonMax, view.latMin, view.latMax);
        r.setMeshScale(view.scaleX, view.scaleZ);
        r.updatePositions();
    }

    // Tracks sit at a fixed height above sea level (frame stacking offset).
    setExaggeration() {}

    setOpacity(opacity) {
        this._opacity = opacity;
        this.renderer?.setOpacity(opacity);
    }

    // The root group orders the layer among the others; inside it the
    // dots, arrows and lines keep their own order.
    setRenderOrder(order) {
        this._order = order;
        if (this.renderer) this.renderer.root.renderOrder = order;
    }

    getBounds() {
        return datasetBBox(this.dataset);
    }

    dispose() {
        this._disposed = true;
        this._replace.cancel();
        this.host.timeline?.unregister(this);
        this.renderer?.dispose();
        this.renderer = null;
    }
}

/** @returns {{lon: number[], lat: number[]}|null} Extent of the positions */
function recordBounds(records) {
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let n = -Infinity;
    for (const r of records) {
        if (r.lon < w) w = r.lon;
        if (r.lon > e) e = r.lon;
        if (r.lat < s) s = r.lat;
        if (r.lat > n) n = r.lat;
    }
    if (!Number.isFinite(w)) return null;
    const pad = (lo, hi) =>
        hi - lo >= MIN_SPAN_DEG ? [lo, hi] : [(lo + hi - MIN_SPAN_DEG) / 2, (lo + hi + MIN_SPAN_DEG) / 2];
    return { lon: pad(w, e), lat: pad(s, n) };
}
