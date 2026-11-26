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
 * The sources join in the order they were made, a bundle's (Kaveh 2026-11-26, "Fixed: example's order"), whatever
 * order their pyramids are read in: among equal last levels the later one is drawn above (DemLayer), the same on every
 * load (the Var canyon's 2007 synthesis over its 1991 grid); an eye shown again still brings its source above.
 *
 * While the pointer is over its Outliner row, the outline of where it has data pulses on the ground (Kaveh
 * 2026-11-26, "highlight the extents of a layer when I hover it in the Outliner", "Its data footprint"): traced once
 * from its coarsest level's tiles (footprint.js), drawn by FootprintOutline.js.
 *
 * @license MIT
 */
import { sourceIndex } from '../rendering/renderers/demMosaic.js';
import { dataUrl } from '../utils/appUrls.js';
import { demPyramid } from '../utils/demPyramid.js';
import { createLogger } from '../utils/Logger.js';
import { MAX_FOOTPRINT_TILES, footprintSegments } from './footprint.js';

const log = createLogger('MosaicSourceLayer');

/** How long a source waits for those made before it to join (ms): one stuck on the network holds no later one longer */
export const JOIN_WAIT_MS = 10000;

/** Settles once the last source made has joined its terrain, or could not */
let joinTurn = Promise.resolve();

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
        this._zooms = null; // its index's tiles per level ({z: [y × 2^z + x, …]})
        // Its footprint's outline (made at the first hover), the host's state it is drawn in
        this._outline = null;
        this._outlineReady = null; // the promise of it (null when it has none to draw)
        this._highlighted = false;
        this._selected = false;
        this._mode = 'planar';
        this._view = null;
        this._exag = null;
        this._growth = 1;
        this._globeBox = null;
        // The role moved to another DEM (one picked, read or removed): it joins that one
        this._offTerrain =
            host.terrain?.onChange?.((what) => {
                if (what === 'holder') this._join();
            }) ?? null;
        const loaded = this._load().catch((err) => {
            if (!this._disposed) log.warn(`${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
        const before = Promise.race([joinTurn, new Promise((done) => setTimeout(done, JOIN_WAIT_MS))]);
        /** Resolves true once its pyramid is read and it joined, after the sources made before it; false: not loaded */
        this.ready = before
            .then(() => loaded)
            .then((ok) => {
                if (ok) this._join();
                return ok;
            })
            .catch((err) => {
                log.warn(`${dataset.name} did not join: ${err?.message || err}`);
                return false;
            });
        joinTurn = this.ready;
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
        const raw = await readJson(`${p.tileFolder}/index.json`);
        const index = sourceIndex(raw);
        if (this._disposed) return false;
        this._zooms = raw?.zooms ?? {};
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

    /**
     * While the pointer is over its Outliner row: the outline of where it has data, pulsing on the ground (traced at
     * the first hover or selection from its coarsest level; none past MAX_FOOTPRINT_TILES tiles there)
     * @param {boolean} on
     */
    highlight(on) {
        this._highlighted = !!on;
        this._showOutline();
    }

    /**
     * While its dataset is selected (or its group): its outline kept, steady red (Kaveh 2026-11-26, "if the layer is
     * selected, keep a red outline on it")
     * @param {boolean} on
     */
    select(on) {
        this._selected = !!on;
        this._showOutline();
    }

    /** Its outline as hovered, selected or neither (made the first time it shows) */
    _showOutline() {
        if (!this._highlighted && !this._selected) {
            this._outline?.setState(false, false);
            return;
        }
        this._outlineReady ??= this._makeOutline().catch((err) => {
            log.warn(`${this.dataset.name}: no footprint (${err?.message || err})`);
            return null;
        });
        this._outlineReady.then((outline) => outline?.setState(this._highlighted, this._selected));
    }

    /**
     * @returns {Promise<Object|null>} Its footprint's outline (FootprintOutline), made at the first hover: its drawing
     *   (three's fat lines) loaded then, out of the type registry's imports
     */
    async _makeOutline() {
        const lonLat = await this._traceFootprint();
        if (!lonLat?.length || this._disposed) return null;
        const { FootprintOutline } = await import('./FootprintOutline.js');
        if (this._disposed) return null;
        const outline = new FootprintOutline(this.host, this.dataset.id);
        outline.setProjection(this._mode);
        outline.setViewport(this._view);
        if (this._exag) outline.setExaggeration(...this._exag);
        outline.setGrowth(this._growth);
        outline.setGlobeBox(this._globeBox);
        outline.setSegments(lonLat);
        this._outline = outline;
        return outline;
    }

    /** @returns {Promise<Float64Array|null>} Its footprint's segments (lon, lat of each end), from its coarsest level */
    async _traceFootprint() {
        if (!(await this.ready) || !this.source) return null;
        const z = this.source.minZoom;
        const list = this._zooms?.[z] ?? [];
        if (!list.length || list.length > MAX_FOOTPRINT_TILES) return null;
        const n = 2 ** z;
        const tiles = new Map();
        await Promise.all(
            list.map(async (key) => {
                const x = key % n;
                const y = Math.floor(key / n);
                const response = await fetch(`${this.source.folder}/${z}/${x}/${y}.bin`);
                if (response.ok) tiles.set(`${x}/${y}`, new Float32Array(await response.arrayBuffer()));
            })
        );
        return footprintSegments(tiles, z);
    }

    /** @returns {Object|null} Its footprint's outline (FootprintOutline), once hovered */
    get outline() {
        return this._outline;
    }

    // Its surface is drawn by its terrain (the projection, the view, the exaggeration, the opacity and the order are
    // the terrain's); these place its footprint's outline
    setProjection(mode) {
        this._mode = mode;
        this._outline?.setProjection(mode);
    }

    setViewport(view) {
        this._view = view;
        this._outline?.setViewport(view);
    }

    setExaggeration(surface, depth) {
        this._exag = [surface, depth];
        this._outline?.setExaggeration(surface, depth);
    }

    setGrowth(k) {
        this._growth = k;
        this._outline?.setGrowth(k);
    }

    setGlobeBox(box) {
        this._globeBox = box;
        this._outline?.setGlobeBox(box);
    }

    tick() {
        this._outline?.tick();
    }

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
        this._outline?.dispose();
        this._outline = null;
    }
}
