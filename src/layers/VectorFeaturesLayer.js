/**
 * VectorFeaturesLayer.js - Layer of a vector-features dataset (points,
 * lines, polygons): its own GeoTectonicRenderer drawing the dataset's
 * features. They come from the dataset (`_localData` of a local import:
 * {shp, dbf, prj} files or {geomType, features}; `_geoJsonFeatures` already
 * fetched) or from where it points: an OGC WFS feature type (wfsMetadata),
 * a REST query (dataMetadata.remoteQuery), a GeoJSON on the user's disk
 * (host.localGeoJson), a bundled GeoPackage layer, shapefile or GeoJSON file
 * (dataSource {type: 'geojson', path}: PRISM's data, the data home). WFS feature
 * types keep their own look: thin lines, square points, drawn on top. The
 * features stand where the dataset's Placement says (default: the surface;
 * earthquakes at their depth; points with their own altitude, metres as
 * GeoJSON's third coordinate (dataMetadata.ownHeights), at it), on the
 * reference terrain (host.terrain), following its changes. Colour-quantified
 * layers (earthquakes) reveal their points with the timeline and colour them
 * by the dataset's own magnitude ramp (dataMetadata.gradientStops). A click
 * on a feature (its tooltip pinned) is told on the event bus
 * (VECTOR_FEATURES_CLICKED); blink() makes the points pulse a moment.
 */
import { loadWfsFeatures } from '../data/loaders/WFSFeatureLoader.js';
import { createGeoTectonicTooltipProvider } from '../ui/providers/GeoTectonicTooltipProvider.js';
import { GLOBE_R } from '../utils/CoordinateTransforms.js';
import { dataUrl } from '../utils/appUrls.js';
import { eventBus } from '../utils/EventBus.js';
import { MAGNITUDE_RAMP } from '../utils/gradientRamp.js';
import { createLogger } from '../utils/Logger.js';
import { datasetBBox, datasetOpacity, followTerrain, progressIn, shownDate } from './common.js';
import { GlobeBoxClip, throttled } from './grownGlobe.js';

const log = createLogger('VectorFeaturesLayer');

const WFS_RENDER_ORDER = 1000; // above WMS planes (999)
const BLINK_MS = 1200; // two beats

/** Event of a feature clicked: {datasetId, key} (key: `${layerName}:${featureIndex}`) */
export const VECTOR_FEATURES_CLICKED = 'vector-features:clicked';

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `terrain` the features stand on,
 *   `depthReference()` the volume quakes line up with, `timeline` {register,
 *   unregister, progress}, `localGeoJson(datasetId, filename)` → features of
 *   a file on the user's disk, `camera()` and `canvas()` for hover
 */
export function createVectorFeaturesLayer(dataset, host) {
    return new VectorFeaturesLayer(dataset, host);
}

/** @returns {string} Where a dataset's features stand (Placement control; placement.js) */
export function featuresPlacement(dataset) {
    return dataset.visualization?.placement ?? (ownHeights(dataset) ? 'data' : 'surface');
}

/** @returns {boolean} Whether a dataset's features carry their own heights: earthquakes, points with altitudes */
export function ownHeights(dataset) {
    const md = dataset.dataMetadata;
    return !!(md?.colorQuantified || md?.ownHeights);
}

/** @returns {boolean} Whether a dataset's features hold points: its own data's, else its layer's once read */
export function hasPoints(dataset) {
    const features = dataset._localData?.features ?? dataset._geoJsonFeatures;
    const kind =
        dataset.dataMetadata?.geomType ??
        dataset._localData?.geomType ??
        (features?.length ? geomTypeOf(features) : '');
    return /point/i.test(kind);
}

/**
 * @returns {boolean} Whether a dataset's features are a GeoJSON saved to the
 *   user's disk (Convert to Static › Download), which only the app reads
 *   (host.localGeoJson)
 */
export function onUserDisk(dataset) {
    const src = dataset.dataSource || {};
    return src.type === 'file' && src.format === 'geojson' && !!src.path;
}

/** @returns {Object[]} The vector-features layers among the app's layers */
export function vectorFeatureLayers(app) {
    return app?.layers ? [...app.layers.values()].filter((l) => l instanceof VectorFeaturesLayer) : [];
}

/** @returns {Object|null} The vector-features layer of that dataset */
export function vectorFeaturesLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof VectorFeaturesLayer ? layer : null;
}

class VectorFeaturesLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.renderer = null; // GeoTectonicRenderer, made by _load (three/addons stay out of the core imports)
        this.layerName = dataset.dataMetadata?.geoTectonicLayer || dataset.name;
        const wf = dataset.wfsMetadata;
        this._wfs = wf?.serverUrl && wf.typeName ? wf : null;
        this._abort = new AbortController();
        this._visible = true;
        this._mode = host.projection();
        this._clip = new GlobeBoxClip(); // on the globe, only inside its data viewport box
        this._growth = 1;
        // The CPU's positions on the globe again when held keys grow it, at most every 100 ms (the earthquake dots
        // follow at once on the GPU: setGrowth)
        this._regrow = throttled(() => this.renderer?.placeGlobe());
        this._view = null;
        this._order = this._wfs ? WFS_RENDER_ORDER : null;
        this._opacity = null;
        this._exag = null;
        this._placement = featuresPlacement(dataset);
        this._hover = createGeoTectonicTooltipProvider(host, () => (this.renderer ? [this.renderer] : []));
        this._follow = followTerrain(
            host.terrain,
            () => {
                this.renderer?.place();
                host.requestRender?.(2);
            },
            () => this._visible
        );
        // Earthquake points are revealed by the timeline (declared by the type)
        // and coloured by the dataset's magnitude ramp, which the gradient editor drives.
        if (dataset.dataMetadata?.colorQuantified) {
            this.setProgress = (progress) => this.renderer?.setTimeProgress(this.revealAt(progress));
            this.gradient = magnitudeRamp(this);
        }
        /** Resolves true once the features are drawn, false when they could not load. */
        this.ready = this._read();
    }

    /** Reveal threshold (0..1 over the features' own times) at the shown date of `progress`. */
    revealAt(progress) {
        const tr = this.dataset.dataMetadata?.timeRange;
        return tr?.max > tr?.min ? progressIn(tr, shownDate(this.host.timeline?.range?.(), progress, tr)) : progress;
    }

    /** The loaded layer's style (label, color, …), or null before load. */
    get style() {
        return this.renderer?.layers.get(this.layerName)?.style ?? null;
    }

    /** Read the features; a failed read is tried again when the layer is shown again. */
    _read() {
        return this._load().catch((err) => {
            if (this._disposed) return false;
            log.warn(`Features of ${this.dataset.name} did not load: ${err?.message || err}`);
            this._failed = true;
            return false;
        });
    }

    async _load() {
        const { GeoTectonicRenderer } = await import('../rendering/renderers/GeoTectonicRenderer.js');
        if (this._disposed) return false;
        const r = new GeoTectonicRenderer();
        r.globeClip = this._clip;
        r.setGrowth(this._growth);
        r.terrain = this.host.terrain ?? null;
        r.depthReference = () => this.host.depthReference?.() ?? null;
        if (this.gradient) r.magnitudeStops = this.gradient.gradientStops;
        this.renderer = r;
        r.addToScene(this.host.scene);
        r.setProjection(this._mode);
        r.setVisible(this._visible);
        this._applyOrder();
        if (this._view) this.setViewport(this._view);

        const layer = await this._loadFeatures(r);
        if (this._disposed) {
            r.dispose();
            return false;
        }
        if (!layer) return false;

        const ds = this.dataset;
        const md = ds.dataMetadata;
        const color = ds.visualization?.layerColor;
        if (color != null) this.setColor(color);
        // Metadata read from the data itself
        md.geoTectonicLayer = this.layerName;
        md.geomType = layer.data.geomType;
        if (!this._wfs) md.description ||= featuresDescription(layer.data, md.remoteQuery);
        md.bounds ||= layer.data.bbox || featureBounds(layer.data.features);
        md.layerColor ||= '#' + (layer.style.color || 0x888888).toString(16).padStart(6, '0');
        // A style file's label names a layer still called after its file
        if (layer.style.label && ds.name === this.layerName) ds.name = layer.style.label;

        if (this._exag) r.exaggeration = { ...this._exag };
        r.setLayerPlacement(this.layerName, this._placement);
        this._follow.placed();
        if (this._exag) r.setSeismicityExaggeration(this._exag.depth);
        if (this.setProgress) {
            md.timeRange ||= featureTimeRange(layer.data.features);
            this.setProgress(this.host.timeline?.progress?.() ?? 0);
            this.host.timeline?.register(this);
        }
        if (this.gradient) this._reportRamp(this.gradient.gradientStops);
        return true;
    }

    /** Tell the legend the colours of this layer's earthquakes (null: they went). */
    _reportRamp(stops) {
        eventBus.emit('geotectonic:ramp', { layerName: this.layerName, stops });
    }

    /** @returns {Promise<Object|null>} The renderer's layer once the features are loaded */
    async _loadFeatures(r) {
        const ds = this.dataset;
        const name = this.layerName;
        const local = ds._localData;
        if (local?.shp) return r.loadLayer(name, { shp: local.shp, dbf: local.dbf, prj: local.prj });
        const src = ds.dataSource || {};
        if (src.type === 'local' && /\.shp$/i.test(src.path || '')) {
            const base = dataUrl(src.path.replace(/\.shp$/i, ''));
            return r.loadLayer(name, { shp: base + '.shp', dbf: base + '.dbf', prj: base + '.prj' });
        }
        const data = await this._readData();
        if (this._disposed || !data?.features?.length) return null;
        const geomType = data.geomType || geomTypeOf(data.features);
        return r.loadLayerFromData(name, { ...data, geomType }, this._wfs ? this._wfsStyle() : this._ownStyle());
    }

    /**
     * The look a dataset sets itself: its points' own altitudes (ownHeights), their size (pointSize, px),
     * the picture its tooltips show (picture: {url, page, credit, licence, source}), its lines' look
     * (lineStyle: {color '#rrggbb', decor: a decoration GeoTectonicRenderer draws along them, decorSpacing °}).
     */
    _ownStyle() {
        const md = this.dataset.dataMetadata;
        const style = {};
        if (md.ownHeights) style.ownHeights = true;
        if (Number.isFinite(md.pointSize)) style.pointSize = md.pointSize;
        if (md.picture?.url) style.picture = md.picture;
        const line = md.lineStyle;
        if (line) {
            if (typeof line.color === 'string') style.color = parseInt(line.color.replace('#', ''), 16);
            if (line.decor) style.decor = line.decor;
            if (Number.isFinite(line.decorSpacing)) style.decorSpacing = line.decorSpacing;
        }
        return Object.keys(style).length ? style : null;
    }

    /** The look a WFS feature type keeps: flat at sea level, on top, outlines; its colour and point size. */
    _wfsStyle() {
        const wf = this._wfs;
        return {
            overlay: { y: 0, sphereR: GLOBE_R.wfs },
            color: Number.isFinite(wf.color) ? wf.color : 0xffd95a,
            pointSize: Number.isFinite(wf.pointSize) ? wf.pointSize : 6,
            opacity: this._opacity ?? datasetOpacity(this.dataset, 1.0),
            fill: null,
        };
    }

    /**
     * Features from where the dataset keeps them: in memory, a REST query,
     * a GeoJSON on the user's disk, a bundled GeoPackage.
     * @returns {Promise<{features: Object[], geomType?: string, bbox?: Object}|null>}
     */
    async _readData() {
        const ds = this.dataset;
        if (ds._localData?.features) return ds._localData;
        if (ds._geoJsonFeatures?.length) return { features: ds._geoJsonFeatures };
        if (this._wfs) {
            const { features, truncated } = await loadWfsFeatures(this._wfs, datasetBBox(ds), this._abort.signal);
            // Totals for the Outliner's metadata rows
            this._wfs.featureCount = features.length;
            this._wfs.truncated = truncated;
            return { features };
        }
        const src = ds.dataSource || {};
        const query = ds.dataMetadata?.remoteQuery;
        if (src.type === 'remote' && query?.type === 'rest-api') {
            // Kept for Convert to Static
            ds._geoJsonFeatures = await fetchRestFeatures(query);
            return { features: ds._geoJsonFeatures };
        }
        if (onUserDisk(ds)) {
            const features = await this.host.localGeoJson?.(ds.id, src.path);
            return features ? { features } : null;
        }
        if (src.type === 'geopackage' && src.file && src.layer) return readGpkgLayer(dataUrl(src.file), src.layer);
        if (src.type === 'geojson' && src.path) return readGeoJson(dataUrl(src.path));
        return null;
    }

    setVisible(visible) {
        this._visible = !!visible;
        // Its features could not be read (a request lost among many): read them again
        if (this._visible && this._failed) {
            this._failed = false;
            this._dropRenderer();
            this.ready = this._read();
        }
        this.renderer?.setVisible(this._visible);
        if (this._visible) this._follow.show();
    }

    // Hover (K09): the point nearest the pointer on screen, else the line under it
    hoverPick(event, camera, rect) {
        return this._hover.isActive() ? this._hover.onScreenPick(event, camera, rect) : null;
    }

    hoverTargets(raycaster, camDist) {
        return this._hover.isActive() ? this._hover.getTargets(raycaster, camDist) : [];
    }

    hoverInfo(hit, event) {
        return this._hover.onHit(hit, event);
    }

    // Its answer is the one shown: the feature's Raw Data row lights up
    hoverShown() {
        this.host.hovered?.({ datasetId: this.dataset.id, key: this._hover.key() });
    }

    hoverEnd() {
        this._hover.onMiss();
        this.host.hovered?.({ datasetId: this.dataset.id, key: null });
    }

    // Its answer was clicked: who follows the features hears which one
    hoverClicked() {
        eventBus.emit(VECTOR_FEATURES_CLICKED, { datasetId: this.dataset.id, key: this._hover.key() });
    }

    /** The points pulse a moment (two beats, up to three times their size). */
    blink() {
        cancelAnimationFrame(this._blinkFrame);
        const start = performance.now();
        const beat = (now) => {
            const t = (now - start) / BLINK_MS;
            this.renderer?.setLayerPulse(this.layerName, t < 1 ? 1 + 2 * Math.abs(Math.sin(t * 2 * Math.PI)) : 1);
            this.host.requestRender?.(2);
            if (t < 1 && !this._disposed) this._blinkFrame = requestAnimationFrame(beat);
        };
        this._blinkFrame = requestAnimationFrame(beat);
    }

    /** Where the features stand (Placement control): 'sea-level' | 'surface' | 'seabed' | 'data'. */
    setPlacement(placement) {
        this._placement = placement;
        this.renderer?.setLayerPlacement(this.layerName, placement);
    }

    setProjection(mode) {
        this._mode = mode;
        this._clip.set(this._clip.box, mode === 'spherical');
        this.renderer?.setProjection(mode);
    }

    /** The globe grown k times: lifts and heights over k, earthquakes at the volume's depth scale. */
    setGrowth(k) {
        this._growth = k;
        if (!this.renderer) return;
        this.renderer.setGrowth(k);
        this._regrow();
    }

    /** The globe's data viewport box: drawn and picked only inside it. */
    setGlobeBox(box) {
        this._clip.set(box, this._mode === 'spherical');
    }

    setViewport(view) {
        this._view = view;
        this.renderer?.setViewport(view.lonMin, view.lonMax, view.latMin, view.latMax, {
            x: view.scaleX,
            y: 1,
            z: view.scaleZ,
        });
    }

    // Heights of the placed features; earthquakes at their depth follow the depth exaggeration.
    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        if (!this.renderer) return;
        this.renderer.exaggeration = { surface, depth };
        this.renderer.place();
        this._follow.placed();
        this.renderer.setSeismicityExaggeration(depth);
    }

    // Opacity is a control of WFS feature types only; the others keep their
    // style's per-mesh opacities.
    setOpacity(opacity) {
        if (!this._wfs) return;
        this._opacity = opacity;
        this.renderer?.setLayerOpacity(this.layerName, opacity);
    }

    /** Screen size of the points, in pixels (Point Size control). */
    setPointSize(px) {
        this.renderer?.setLayerPointSize(this.layerName, px);
    }

    setRenderOrder(order) {
        this._order = order;
        this._applyOrder();
    }

    _applyOrder() {
        if (!this.renderer || this._order === null) return;
        this.renderer.groupPlanar.renderOrder = this._order;
        this.renderer.groupSpherical.renderOrder = this._order;
    }

    /** Colour of the features (Color control): 0xRRGGBB or '#rrggbb'. */
    setColor(color) {
        const hex = typeof color === 'string' ? parseInt(color.replace('#', ''), 16) : color;
        this.renderer?.setLayerColor(this.layerName, hex);
    }

    getBounds() {
        const b = this.dataset.dataMetadata?.bounds;
        if (b && [b.west, b.east, b.south, b.north].every(Number.isFinite)) {
            return { west: b.west, east: b.east, south: b.south, north: b.north };
        }
        // {lon: [w, e], lat: [s, n]} as remote services give it, else the world
        return datasetBBox(this.dataset);
    }

    dispose() {
        this._regrow.cancel();
        this._disposed = true;
        cancelAnimationFrame(this._blinkFrame);
        this._abort.abort();
        this._follow.dispose();
        if (this.setProgress) this.host.timeline?.unregister(this);
        if (this.gradient) this._reportRamp(null);
        this._dropRenderer();
    }

    _dropRenderer() {
        const r = this.renderer;
        if (!r) return;
        this.host.scene.remove(r.groupPlanar);
        this.host.scene.remove(r.groupSpherical);
        r.dispose();
        this.renderer = null;
    }
}

/**
 * The magnitude ramp of an earthquake dataset, driven by the gradient editor
 * like a DEM's (gradientStops, settings, setGradientStops): its own stops
 * (dataMetadata.gradientStops, saved with it), else the default one.
 * @param {VectorFeaturesLayer} layer - Its layer: an edit recolours its earthquakes and tells the legend
 */
function magnitudeRamp(layer) {
    const md = layer.dataset.dataMetadata;
    const { min, max, title, unit, unitBefore, stops } = MAGNITUDE_RAMP;
    return {
        gradientStops: (md.gradientStops?.length ? md.gradientStops : stops).map((s) => ({ ...s })),
        settings: { normMin: min, normMax: max, title, unit, unitBefore },
        setGradientStops(next) {
            this.gradientStops = next;
            md.gradientStops = next.map((s) => ({ ...s }));
            layer.renderer?.setMagnitudeStops(next);
            layer._reportRamp(next);
        },
    };
}

/** GeoJSON features of a REST query (its requests merged), e.g. an earthquake catalogue. */
async function fetchRestFeatures(query) {
    const url = query.endpoint ? `${query.baseUrl}/${query.endpoint}` : query.baseUrl;
    const seen = new Set();
    const features = [];
    for (const { params } of query.requests || []) {
        const res = await fetch(`${url}?${new URLSearchParams({ format: 'geojson', ...params })}`);
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        for (const f of (await res.json()).features || []) {
            if (query.mergeStrategy === 'dedupe-by-id') {
                const id = f.id || f.properties?.code;
                if (id && seen.has(id)) continue;
                if (id) seen.add(id);
            }
            features.push(f);
        }
    }
    return features;
}

/** A description from the data: a REST catalogue's event count and requests, else the features and geometry. */
function featuresDescription(data, query) {
    const n = data.features.length;
    const requests = query?.type === 'rest-api' ? (query.requests || []).map((r) => r.label).filter(Boolean) : [];
    return requests.length ? `${n} events: ${requests.join(' + ')}` : `${n} features — ${data.geomType}`;
}

// GeoPackages can be hundreds of MB: one layer is read at a time, and the
// layers waiting on the same file share one download.
let gpkgQueue = Promise.resolve();
let gpkgFile = null; // {url, buffer, readers}: the file the queued layers read

function readGpkgLayer(url, layer) {
    const file = gpkgFile?.url === url ? gpkgFile : (gpkgFile = { url, buffer: null, readers: 0 });
    file.readers++;
    const job = gpkgQueue.then(async () => {
        try {
            if (!file.buffer) {
                const res = await fetch(url);
                if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
                file.buffer = await res.arrayBuffer();
            }
            const { loadGpkgLayer } = await import('../data/loaders/GeoPackageLoader.js');
            return await loadGpkgLayer(file.buffer, layer);
        } finally {
            if (--file.readers === 0 && gpkgFile === file) gpkgFile = null;
        }
    });
    gpkgQueue = job.catch(() => {});
    return job;
}

/** A bundled GeoJSON file's features (a FeatureCollection, or a list of features). */
async function readGeoJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const json = await res.json();
    const features = Array.isArray(json) ? json : json?.features;
    if (!Array.isArray(features)) throw new Error(`${url}: no features`);
    return { features };
}

const MIN_SPAN_DEG = 0.1; // a single point still has an area to frame

/** @returns {{west, east, south, north}|null} Extent of the features' coordinates */
function featureBounds(features) {
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let n = -Infinity;
    const visit = (c) => {
        if (typeof c[0] === 'number') {
            if (c[0] < w) w = c[0];
            if (c[0] > e) e = c[0];
            if (c[1] < s) s = c[1];
            if (c[1] > n) n = c[1];
        } else for (const x of c) visit(x);
    };
    for (const f of features) if (Array.isArray(f.geometry?.coordinates)) visit(f.geometry.coordinates);
    if (!Number.isFinite(w)) return null;
    const pad = (lo, hi) =>
        hi - lo >= MIN_SPAN_DEG ? [lo, hi] : [(lo + hi - MIN_SPAN_DEG) / 2, (lo + hi + MIN_SPAN_DEG) / 2];
    const [west, east] = pad(w, e);
    const [south, north] = pad(s, n);
    return { west, east, south, north };
}

/** @returns {{min: number, max: number}|null} Span of the features' `time` (epoch ms) */
function featureTimeRange(features) {
    let min = Infinity;
    let max = -Infinity;
    for (const f of features) {
        const t = f.properties?.time;
        if (!Number.isFinite(t)) continue;
        if (t < min) min = t;
        if (t > max) max = t;
    }
    return max > min ? { min, max } : null;
}

/** GeoJSON features' geometry kind ('Point' when they hold any). */
function geomTypeOf(features) {
    const types = new Set(features.map((f) => f.geometry?.type).filter(Boolean));
    if ([...types].some((t) => t.includes('Point'))) return 'Point';
    if ([...types].some((t) => t.includes('Polygon'))) return 'Polygon';
    return types.size ? 'LineString' : 'Point';
}
