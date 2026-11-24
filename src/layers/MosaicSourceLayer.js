/**
 * MosaicSourceLayer.js - A finer elevation source of the terrain's mosaic (Kaveh 2026-11-24, "Multi-source Bathymetry
 * Mosaic", "One surface, finest wins"): EMODnet's DTM, an Ifremer survey. It draws nothing of its own: shown, it joins
 * the reference terrain (Terrain.js: the elevation DEM holding the role), whose quadtree draws it over the terrain's
 * own pyramid where it has data, the finest shown source over the coarser (demMosaic.js); hidden, it leaves it. The
 * Outliner's eye shows and hides it.
 *
 * Its pyramid (tools/dem_tiles.py --source): a metadata JSON (dataSource.metadataPath) with the `pyramid` block
 * (demPyramid.js: its tile folder, its levels, NaN where it has no data) and its `bounds`; the tile folder's
 * index.json (prism-tile-index/v1: per level the tiles it has, y x 2^z + x; `weights`: those with a blend edge).
 *
 * @license MIT
 */
import { sourceIndex } from '../rendering/renderers/demMosaic.js';
import { dataUrl } from '../utils/appUrls.js';
import { demPyramid } from '../utils/demPyramid.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('MosaicSourceLayer');

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `terrain`: the reference terrain it joins
 */
export function createMosaicSourceLayer(dataset, host) {
    return new MosaicSourceLayer(dataset, host);
}

/** @returns {Promise<Object>} A JSON file of the data */
async function readJson(path) {
    const response = await fetch(dataUrl(path));
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
}

class MosaicSourceLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        /** The source the terrain draws (GlobeQuadtree MosaicSource), once its pyramid is read */
        this.source = null;
        this.metadata = null;
        this._visible = false;
        this._terrain = null; // the DEM layer it joined
        this._disposed = false;
        // The role moved to another DEM (one picked, read or removed): it joins that one
        this._offTerrain =
            host.terrain?.onChange?.((what) => {
                if (what === 'holder') this._join();
            }) ?? null;
        /** Resolves true once its pyramid is read, false when it could not load */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _load() {
        const path = this.dataset.dataSource?.metadataPath || '';
        const md = await readJson(path);
        if (this._disposed) return false;
        const p = demPyramid(md, path);
        if (p.unsupported.length || !p.tileFolder) {
            log.error(`${this.dataset.name} not drawn: ${p.unsupported.join('; ') || 'no tile folder'}`);
            return false;
        }
        const index = sourceIndex(await readJson(`${p.tileFolder}/index.json`));
        if (this._disposed) return false;
        this.metadata = md;
        this.source = {
            id: this.dataset.id,
            name: this.dataset.name,
            folder: dataUrl(p.tileFolder),
            minZoom: index.levels[0] ?? p.zoom.min,
            maxZoom: index.levels[index.levels.length - 1] ?? p.zoom.max,
            has: index.has,
            weighted: index.weighted,
        };
        // Data Info: its resolution, levels and value range
        const ranged = Number.isFinite(md.Minimum) && Number.isFinite(md.Maximum);
        Object.assign((this.dataset.tileMetadata ??= {}), {
            resolution: md.resolution ?? null,
            levels: [this.source.minZoom, this.source.maxZoom],
            statistics: ranged ? { min: md.Minimum, max: md.Maximum } : null,
            unit: p.unit,
        });
        this._join();
        return true;
    }

    /** On the terrain holding the role, shown or not; off the one it left */
    _join() {
        const terrain = this.host.terrain?.layer() ?? null;
        if (this._terrain && this._terrain !== terrain) this._terrain.setMosaicSource?.(this, false);
        this._terrain = terrain;
        terrain?.setMosaicSource?.(this, this._visible && !!this.source && !this._disposed);
    }

    /** @returns {Object|null} The DEM layer whose mosaic it joins, shown or not (hover reads it while it is selected) */
    get terrain() {
        return this._terrain;
    }

    setVisible(visible) {
        this._visible = !!visible;
        this._join();
    }

    // Drawn by its terrain: the projection, the view, the exaggeration, the opacity and the order are the terrain's
    setProjection() {}

    setViewport() {}

    setExaggeration() {}

    setOpacity() {}

    setRenderOrder() {}

    /**
     * @returns {{west: number, east: number, south: number, north: number}} Where it has data (degrees); the world until
     *   its pyramid is read (as a DEM's)
     */
    getBounds() {
        const b = this.metadata?.bounds;
        return b
            ? { west: b.west, east: b.east, south: b.south, north: b.north }
            : { west: -180, east: 180, south: -90, north: 90 };
    }

    dispose() {
        this._disposed = true;
        this._visible = false;
        this._join();
        this._offTerrain?.();
    }
}
