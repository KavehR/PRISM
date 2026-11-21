/**
 * Terrain.js - The reference terrain: the elevation DEM whose ground the
 * other layers read (draped overlays, seabed culling, placement). One DEM
 * layer holds the role: the one picked (`use`), else the first elevation DEM
 * (a pyramid whose values are metres). A DEM of other values (a gravity
 * gradient) never holds it. Without a holder there is no ground:
 * elevationAt answers NaN.
 *
 * Listeners hear 'holder' when the role moves (a pick, a DEM read or
 * removed), 'tiles' when the holder drew new tiles (the ground under the
 * view is better known) and 'nodes' when it drew the ground it holds at
 * other levels (the globe's Quadtree as the camera moves: the drape follows
 * at once, the layers placed on the ground wait for its 'tiles', sent once
 * the camera rests; Kaveh 2026-11-21, phase 4).
 */
import { createLogger } from '../utils/Logger.js';

const log = createLogger('Terrain');

/** A DEM layer that may hold the role: its pyramid is read and holds metres. */
const holds = (layer) => layer?.isElevation === true;

export class Terrain {
    /** @param {Object} layers - The LayerList whose DEM layers may hold the role */
    constructor(layers) {
        this._layers = layers;
        this._picked = null; // dataset id of the DEM picked by `use`
        this._holder = null; // holder at the last 'holder' notice
        this._listeners = new Set();
    }

    /** @returns {Object|null} The DEM layer holding the role */
    layer() {
        const picked = this._picked && this._layers.get(this._picked);
        if (holds(picked)) return picked;
        for (const layer of this._layers.values()) if (holds(layer)) return layer;
        return null;
    }

    /** @returns {string|null} Dataset id of the DEM holding the role */
    get datasetId() {
        return this.layer()?.dataset.id ?? null;
    }

    /** @returns {boolean} Whether that dataset's layer may hold the role */
    accepts(datasetId) {
        return holds(this._layers.get(datasetId));
    }

    /**
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     * @param {{level: number}|null} [out] - Receives the zoom level read (-1 when unknown)
     * @returns {number} Ground elevation in signed metres (+ above sea level), NaN where unknown
     */
    elevationAt(lon, lat, out = null) {
        const layer = this.layer();
        return layer ? layer.elevationAt(lon, lat, out) : NaN;
    }

    /** @returns {{west, east, south, north}|null} The holder's plane under the view, in degrees */
    bounds() {
        return this.layer()?.planeBounds() ?? null;
    }

    /**
     * Give the role to a dataset's DEM; one still loading takes it once read.
     * @param {string} datasetId
     * @returns {boolean} False when the dataset has no DEM that may hold it
     */
    use(datasetId) {
        const layer = this._layers.get(datasetId);
        // null: a DEM not read yet; true / false once read
        if (layer?.isElevation !== null && !holds(layer)) return false;
        this._picked = datasetId;
        this.update();
        return true;
    }

    /** A DEM was added, read or removed: tell the listeners when the holder changed. */
    update() {
        if (this._picked && !this._layers.has(this._picked)) this._picked = null;
        const layer = this.layer();
        if (layer === this._holder) return;
        this._holder = layer;
        this._notify('holder');
    }

    /**
     * A DEM layer drew new tiles ('tiles'), or the ground it holds at other levels ('nodes').
     * @param {Object} layer
     * @param {'tiles'|'nodes'} [what]
     */
    rendered(layer, what = 'tiles') {
        if (layer === this._holder) this._notify(what === 'nodes' ? 'nodes' : 'tiles');
    }

    /**
     * @param {(what: 'holder'|'tiles'|'nodes') => void} listener
     * @returns {Function} Unsubscribe
     */
    onChange(listener) {
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }

    _notify(what) {
        for (const listener of [...this._listeners]) {
            try {
                listener(what);
            } catch (err) {
                log.warn(`Terrain listener failed: ${err?.message || err}`);
            }
        }
    }
}
