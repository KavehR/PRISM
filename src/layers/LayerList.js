/**
 * LayerList.js - The host's dataset layers, one per dataset whose type
 * registers createLayer (contract: LayerContract.js).
 *
 * A new layer starts from the host's current projection, view, exaggeration
 * and the dataset's visibility. A layer shows only while its dataset's eye is
 * on and its type registers the current projection. Removal disposes it.
 */
import { typeRegistry } from '../types/TypeRegistry.js';

export class LayerList {
    /**
     * @param {Object} host - Handed to createLayer: `scene`, `projection()`,
     *   `view()`, `exaggeration()` → {surface, depth}, plus the services the
     *   types document.
     */
    constructor(host) {
        this.host = host;
        this._layers = new Map(); // datasetId → layer
        this._datasets = new Map(); // datasetId → dataset
    }

    /**
     * Create the dataset's layer, replacing any previous one.
     * @param {Object} dataset
     * @returns {Object|null} The layer, or null when the type has none
     */
    create(dataset) {
        const createLayer = typeRegistry.get(dataset.dataSpec)?.createLayer;
        if (!createLayer) return null;
        this.remove(dataset.id);
        const layer = createLayer(dataset, this.host);
        this._layers.set(dataset.id, layer);
        this._datasets.set(dataset.id, dataset);
        const mode = this.host.projection();
        const { surface, depth } = this.host.exaggeration();
        layer.setProjection(mode);
        layer.setViewport(this.host.view());
        layer.setExaggeration(surface, depth);
        layer.setVisible(dataset.visualization?.visible !== false && this._registers(dataset, mode));
        return layer;
    }

    /** Switch every layer to `mode`, hiding those whose type does not register it. */
    setProjection(mode) {
        for (const [id, layer] of this._layers) {
            const dataset = this._datasets.get(id);
            layer.setProjection(mode);
            layer.setVisible(dataset.visualization?.visible !== false && this._registers(dataset, mode));
        }
    }

    _registers(dataset, mode) {
        return (typeRegistry.get(dataset.dataSpec)?.projections || []).some((p) => p.value === mode);
    }

    /** @returns {Object|null} */
    get(datasetId) {
        return this._layers.get(datasetId) || null;
    }

    has(datasetId) {
        return this._layers.has(datasetId);
    }

    get size() {
        return this._layers.size;
    }

    keys() {
        return this._layers.keys();
    }

    values() {
        return this._layers.values();
    }

    entries() {
        return this._layers.entries();
    }

    [Symbol.iterator]() {
        return this._layers.entries();
    }

    /**
     * Dispose and forget a dataset's layer.
     * @returns {boolean} Whether there was one
     */
    remove(datasetId) {
        const layer = this._layers.get(datasetId);
        if (!layer) return false;
        this._layers.delete(datasetId);
        this._datasets.delete(datasetId);
        layer.dispose();
        return true;
    }

    /** Remove every layer. */
    clear() {
        for (const id of [...this._layers.keys()]) this.remove(id);
    }
}
