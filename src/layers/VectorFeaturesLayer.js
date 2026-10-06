/**
 * VectorFeaturesLayer.js - Layer of a vector-features dataset (points,
 * lines, polygons): its own GeoTectonicRenderer drawing the dataset's
 * features. They come from the dataset (`_localData` of a local import:
 * {shp, dbf, prj} files or {geomType, features}; `_geoJsonFeatures` already
 * fetched) or from where it points: a REST query (dataMetadata.remoteQuery),
 * a GeoJSON on the user's disk (host.localGeoJson), a bundled GeoPackage
 * layer or shapefile. Colour-quantified layers (earthquakes) reveal their
 * points with the timeline.
 */
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('VectorFeaturesLayer');

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `app` for the renderer's terrain
 *   drape and quake depths, `timeline` {register, unregister, progress},
 *   `localGeoJson(datasetId, filename)` → features of a file on the user's disk
 */
export function createVectorFeaturesLayer(dataset, host) {
    return new VectorFeaturesLayer(dataset, host);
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
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._order = null;
        this._exag = null;
        // Earthquake points are revealed by the timeline (declared by the type).
        if (dataset.dataMetadata?.colorQuantified) {
            this.setProgress = (progress) => this.renderer?.setTimeProgress(progress);
        }
        /** Resolves true once the features are drawn, false when they could not load. */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`Features of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    /** The loaded layer's style (label, color, …), or null before load. */
    get style() {
        return this.renderer?.layers.get(this.layerName)?.style ?? null;
    }

    async _load() {
        const { GeoTectonicRenderer } = await import('../rendering/renderers/GeoTectonicRenderer.js');
        if (this._disposed) return false;
        const r = new GeoTectonicRenderer(this.host.app ?? null);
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
        md.description ||= `${layer.data.features.length} features — ${layer.data.geomType}`;
        md.bounds ||= layer.data.bbox || featureBounds(layer.data.features);
        md.layerColor ||= '#' + (layer.style.color || 0x888888).toString(16).padStart(6, '0');
        // A catalogue label names a layer still called after its file
        if (layer.style.label && ds.name === this.layerName) ds.name = layer.style.label;

        if (this._exag) this.setExaggeration(this._exag.surface, this._exag.depth);
        else r.drapeOnDEM();
        if (this.setProgress) {
            md.timeRange ||= featureTimeRange(layer.data.features);
            this.setProgress(this.host.timeline?.progress?.() ?? 0);
            this.host.timeline?.register(this);
        }
        return true;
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
        return r.loadLayerFromData(name, { ...data, geomType: data.geomType || geomTypeOf(data.features) });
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
        const src = ds.dataSource || {};
        const query = ds.dataMetadata?.remoteQuery;
        if (src.type === 'remote' && query?.type === 'rest-api') {
            // Kept for Convert to Static
            ds._geoJsonFeatures = await fetchRestFeatures(query);
            return { features: ds._geoJsonFeatures };
        }
        if (src.type === 'file' && src.format === 'geojson' && src.path) {
            const features = await this.host.localGeoJson?.(ds.id, src.path);
            return features ? { features } : null;
        }
        if (src.type === 'geopackage' && src.file && src.layer) return readGpkgLayer(dataUrl(src.file), src.layer);
        return null;
    }

    setVisible(visible) {
        this._visible = !!visible;
        this.renderer?.setVisible(this._visible);
    }

    setProjection(mode) {
        this._mode = mode;
        this.renderer?.setProjection(mode);
    }

    setViewport(view) {
        this._view = view;
        this.renderer?.setViewport(view.lonMin, view.lonMax, view.latMin, view.latMax, {
            x: view.scaleX,
            y: 1,
            z: view.scaleZ,
        });
    }

    // Features follow the terrain (draped); earthquakes sit at their depth.
    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        if (!this.renderer) return;
        this.renderer.drapeOnDEM();
        this.renderer.setSeismicityExaggeration(depth);
    }

    // Colours and widths come from the style catalogue and the Color control.
    setOpacity() {}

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
        return { west: -180, east: 180, south: -90, north: 90 };
    }

    dispose() {
        this._disposed = true;
        if (this.setProgress) this.host.timeline?.unregister(this);
        const r = this.renderer;
        if (!r) return;
        this.host.scene.remove(r.groupPlanar);
        this.host.scene.remove(r.groupSpherical);
        r.dispose();
        this.renderer = null;
    }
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

// GeoPackages can be hundreds of MB: one layer is read at a time.
let gpkgQueue = Promise.resolve();

function readGpkgLayer(url, layer) {
    const job = gpkgQueue.then(async () => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        const { loadGpkgLayer } = await import('../data/loaders/GeoPackageLoader.js');
        return loadGpkgLayer(await res.arrayBuffer(), layer);
    });
    gpkgQueue = job.catch(() => {});
    return job;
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
