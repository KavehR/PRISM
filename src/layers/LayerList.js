/**
 * LayerList.js - The host's dataset layers, one per dataset whose type
 * registers createLayer (contract: LayerContract.js).
 *
 * A new layer starts from the host's current projection, view, exaggeration
 * and the dataset's visibility. A layer shows only while its dataset's eye is
 * on and its type registers the current projection. Removal disposes it.
 * The list keeps the reference terrain (Terrain.js); layers reach it as
 * `host.terrain`.
 */
import { typeRegistry } from '../types/TypeRegistry.js';
import { ownExaggeration } from '../project/Dataset.js';
import { declaration, declares } from './LayerContract.js';
import { Terrain } from './Terrain.js';

export class LayerList {
    /**
     * @param {Object} host - Handed to createLayer (contract: src/app/HostContract.js)
     */
    constructor(host) {
        /** The reference terrain: the elevation DEM the other layers read the ground from */
        this.terrain = new Terrain(this);
        // What the layers get: the host's services and this list's terrain
        this.host = Object.create(host, { terrain: { value: this.terrain } });
        this._layers = new Map(); // datasetId → layer
        this._datasets = new Map(); // datasetId → dataset
        this._ticking = new Set(); // layers whose type declares `tick`
        this._sun = null; // the globe's Sun (setSun), null on the plane
        this._growth = 1; // how many times the globe is grown (setGrowth)
        this._globeBox = null; // the globe's data viewport box (setGlobeBox)
        this._globeView = null; // what the camera sees of the globe (setGlobeView)
        this._planeView = null; // the plane's camera (setPlaneView)
    }

    /**
     * Create the dataset's layer, replacing any previous one.
     * @param {Object} dataset
     * @returns {Object|null} The layer, or null when the type has none
     */
    create(dataset) {
        const type = typeRegistry.get(dataset.dataSpec);
        if (!type?.createLayer) return null;
        this.remove(dataset.id);
        const layer = type.createLayer(dataset, this.host);
        this._layers.set(dataset.id, layer);
        this._datasets.set(dataset.id, dataset);
        if (declares(type, 'tick', dataset)) this._ticking.add(layer);
        const mode = this.host.projection();
        const { surface, depth } = ownExaggeration(dataset) ?? this.host.exaggeration();
        layer.setProjection(mode);
        layer.setViewport(this.host.view());
        layer.setExaggeration(surface, depth);
        if (declares(type, 'sun', dataset)) layer.setSun(this._sun);
        if (declares(type, 'growth', dataset)) layer.setGrowth(this._growth);
        if (declares(type, 'globeView', dataset)) layer.setGlobeView(this._globeView);
        if (declares(type, 'globeBox', dataset)) layer.setGlobeBox(this._globeBox);
        if (declares(type, 'planeView', dataset)) layer.setPlaneView(this._planeView);
        this._show(dataset.id, dataset.visualization?.visible !== false, mode);
        this.terrain.update();
        return layer;
    }

    /**
     * The scene's light to every sunlit layer: the globe's Sun (Kaveh 2026-11-14, "Everything lit follows it") and
     * the camera's (Kaveh 2026-11-16, Lighting Mode "From Camera"); null on the plane in Sun mode.
     * @param {{frame: Object|null, direction: Object|null, view: Object|null}|null} sun - The data viewport centre's
     *   frame (quaternion) and the Sun's direction on the globe (GlobeViewport.js); the light in the camera's frame
     */
    setSun(sun) {
        this._sun = sun;
        for (const [, layer] of this.declaring('sun')) layer.setSun(sun);
    }

    /**
     * How many times the globe is grown under the camera (Kaveh 2026-11-15, "Globe grows, camera stays"), to every
     * layer that grows with it: its relief and lift divided by k keep the plane's scale.
     * @param {number} k - At least 1
     */
    setGrowth(k) {
        this._growth = k;
        for (const [, layer] of this.declaring('growth')) layer.setGrowth(k);
    }

    /**
     * The globe's data viewport box, to every layer that draws it alone on the globe (Kaveh 2026-11-15, "A: patch
     * over the box": the terrain).
     * @param {{west: number, east: number, south: number, north: number}|null} box - Degrees (GlobeViewport.box)
     */
    setGlobeBox(box) {
        this._globeBox = box;
        for (const [, layer] of this.declaring('globeBox')) layer.setGlobeBox(box);
    }

    /**
     * What the camera sees of the globe, to every layer that draws only that (Kaveh 2026-11-18, "Globe Detail by
     * Distance": the terrain's patch, its level and mesh following the camera's distance).
     * @param {{west: number, east: number, south: number, north: number}|null} box - Degrees (GlobeVisible.visibleBox)
     */
    setGlobeView(box) {
        this._globeView = box;
        for (const [, layer] of this.declaring('globeView')) layer.setGlobeView(box);
    }

    /**
     * The plane's camera, to every layer that chooses by it (Kaveh 2026-11-20, phase 5: the terrain's quadtree laid
     * flat on the plane, its nodes by their distance), when it moved.
     * @param {{camera: Object, rows: number}|null} view - The camera the plane is drawn with; the canvas's rows in
     *   page pixels
     */
    setPlaneView(view) {
        this._planeView = view;
        for (const [, layer] of this.declaring('planeView')) layer.setPlaneView(view);
    }

    /** Switch every layer to `mode`, hiding those whose type does not register it. */
    setProjection(mode) {
        for (const [id, layer] of this._layers) {
            layer.setProjection(mode);
            this._show(id, this._datasets.get(id).visualization?.visible !== false, mode);
        }
    }

    /** Push the host's view ({lonMin, lonMax, latMin, latMax, scaleX, scaleZ}) to every layer. */
    setViewport(view) {
        for (const layer of this._layers.values()) layer.setViewport(view);
    }

    /**
     * [datasetId, layer, declaration] of the layers whose type declares
     * `capability` for their dataset (LayerContract), with the declaration's value.
     * @param {string} capability - Key of LAYER_CAPABILITIES
     */
    *declaring(capability) {
        for (const [id, layer] of this._layers) {
            const dataset = this._datasets.get(id);
            const type = typeRegistry.get(dataset.dataSpec);
            if (declares(type, capability, dataset)) yield [id, layer, declaration(type, capability, dataset)];
        }
    }

    /** Per-frame work of the layers that declare it (render loop). */
    tick() {
        for (const layer of this._ticking) layer.tick();
    }

    /**
     * Global surface (above sea level) and depth (below) exaggeration, to every
     * layer that follows it; a layer whose dataset keeps its own (Elevation
     * "(all sync)" unticked) keeps its own.
     */
    setExaggeration(surface, depth) {
        for (const [id, layer] of this._layers) {
            const own = ownExaggeration(this._datasets.get(id));
            layer.setExaggeration(own?.surface ?? surface, own?.depth ?? depth);
        }
    }

    /** One dataset's layer to its exaggeration again: its own, else the host's (after its own changed). */
    applyExaggeration(datasetId) {
        const layer = this._layers.get(datasetId);
        if (!layer) return;
        const { surface, depth } = ownExaggeration(this._datasets.get(datasetId)) ?? this.host.exaggeration();
        layer.setExaggeration(surface, depth);
    }

    /**
     * Apply a dataset's eye state, within the projections its type registers.
     * @returns {boolean} Whether the dataset has a layer
     */
    setVisible(datasetId, visible) {
        if (!this._layers.has(datasetId)) return false;
        this._show(datasetId, visible, this.host.projection());
        return true;
    }

    _show(datasetId, visible, mode) {
        const projections = typeRegistry.get(this._datasets.get(datasetId).dataSpec)?.projections || [];
        this._layers.get(datasetId).setVisible(!!visible && projections.some((p) => p.value === mode));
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
        this._ticking.delete(layer);
        layer.dispose();
        this.terrain.update();
        return true;
    }

    /** Remove every layer. */
    clear() {
        for (const id of [...this._layers.keys()]) this.remove(id);
    }
}
