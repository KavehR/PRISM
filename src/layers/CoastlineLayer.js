/**
 * CoastlineLayer.js - Layer of a coastlines dataset: the world overview
 * (CoastlineRenderer: the line strings of one JSON file at dataSource.path)
 * or the HD pyramid (CoastlineTileRenderer: tiles under dataSource.path,
 * dataSource.type 'tiles', loaded for the view). Either sits at sea level
 * plus its stacking offset and is cut to the view; on the globe to its data
 * viewport box, its lift divided by the globe's growth (grownGlobe.js).
 */
import * as THREE from 'three';
import { CoastlineRenderer } from '../rendering/renderers/CoastlineRenderer.js';
import { CoastlineTileRenderer } from '../rendering/renderers/CoastlineTileRenderer.js';
import { drawnParts } from '../rendering/renderers/GlobeQuadtree.js';
import { GLOBE_R, STACK_OFFSET_M, metersToWorldY } from '../utils/CoordinateTransforms.js';
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';
import { datasetOpacity } from './common.js';
import { GlobeBoxClip, grownRadius } from './grownGlobe.js';

const log = createLogger('CoastlineLayer');

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `camera()` for the globe's view-dependent fade
 */
export function createCoastlineLayer(dataset, host) {
    return new CoastlineLayer(dataset, host);
}

/** @returns {Object[]} The coastline layers among the app's layers */
export function coastlineLayers(app) {
    return app?.layers ? [...app.layers.values()].filter((l) => l instanceof CoastlineLayer) : [];
}

/** @returns {boolean} Whether the dataset is a tile pyramid (HD) */
export function isTiled(dataset) {
    return dataset.dataSource?.type === 'tiles';
}

class CoastlineLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `coastline-layer:${dataset.id}`;
        host.scene.add(this.root);
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._order = null;
        this.tiled = isTiled(dataset);
        this._opacity = datasetOpacity(dataset, this.tiled ? 0.9 : 0.8);
        this._clip = new GlobeBoxClip(); // on the globe, only inside its data viewport box
        this._growth = 1;
        this.renderer = null;
        if (this.tiled) {
            // Tiles load for each view as it comes
            const r = new CoastlineTileRenderer(this.root, { tileDir: dataset.dataSource.path, globeClip: this._clip });
            r.setCamera(host.camera?.());
            r.setPlanarYOffset(metersToWorldY(STACK_OFFSET_M.coastHD));
            r.setOpacity(this._opacity);
            // On the globe each area's tiles at the level the terrain draws there (Kaveh 2026-11-26, coastline detail
            // by distance), chosen again as it draws other levels
            r.setGroundParts(() => this._groundParts());
            this._offTerrain =
                host.terrain?.onChange?.(() => {
                    if (this._mode === 'spherical') this.renderer?.groundChanged();
                }) ?? null;
            this.renderer = r;
            this._applyGrowth();
            // Drawn after the terrain (1) and its depth clear (2) until the Outliner orders it
            this.setRenderOrder(100);
            this.ready = Promise.resolve(true);
        } else {
            /** Resolves true once the coastlines are drawn, false when they could not load. */
            this.ready = this._load().catch((err) => {
                if (!this._disposed) log.warn(`Coastlines of ${dataset.name} did not load: ${err?.message || err}`);
                return false;
            });
        }
    }

    async _load() {
        const r = new CoastlineRenderer(this.root, {
            color: 0xffffff,
            opacity: this._opacity,
            projection: this._mode,
            globeClip: this._clip,
        });
        if (!(await r.loadData(dataUrl(this.dataset.dataSource?.path || ''))) || this._disposed) return false;
        r.init(this.host.camera?.());
        r.setPlanarYOffset(metersToWorldY(STACK_OFFSET_M.coast));
        this.renderer = r;
        this._applyGrowth();
        r.setProjection(this._mode);
        r.setVisible(this._visible);
        if (this._view) this.setViewport(this._view);
        if (this._order !== null) this.setRenderOrder(this._order);
        return true;
    }

    /**
     * @returns {{level: number, w: number, e: number, s: number, n: number}[]|null} Where the reference terrain draws
     *   each level on the globe (its Quadtree's drawn parts, as the drape reads them), null where it draws none
     */
    _groundParts() {
        if (this._mode !== 'spherical') return null;
        const nodes = this.host.terrain?.layer?.()?.renderer?._globeQuadtree?.drapeNodes?.();
        return nodes ? drawnParts(nodes.grid, nodes.leaves, nodes.plan) : null;
    }

    /** Prefetch the HD tiles around the view (pan direction dx, dy: -1, 0, 1). */
    prefetch(dx, dy) {
        if (this.tiled) this.renderer.prefetchSurrounding(dx, dy);
    }

    setVisible(visible) {
        this._visible = !!visible;
        this.renderer?.setVisible(this._visible);
    }

    setProjection(mode) {
        this._mode = mode;
        this._clip.set(this._clip.box, mode === 'spherical');
        this.renderer?.setProjection(mode);
    }

    /**
     * The globe grown k times: its lift above sea level divided by k (one radius: the group scaled), so it stays on the
     * terrain's sea level as grown (its globeRadius).
     */
    setGrowth(k) {
        this._growth = k;
        this._applyGrowth();
    }

    _applyGrowth() {
        this.renderer?.groupSpherical?.scale.setScalar(grownRadius(GLOBE_R.coast, this._growth) / GLOBE_R.coast);
    }

    /** The globe's data viewport box: drawn only inside it; the HD tiles under it. */
    setGlobeBox(box) {
        this._clip.set(box, this._mode === 'spherical');
        if (this.tiled) this.renderer?.setGlobeBox(box);
    }

    setViewport(view) {
        this._view = view;
        const r = this.renderer;
        if (!r) return;
        // The overview's lines made once for a view and its scale (the HD tiles take them apart)
        if (r.setView) {
            r.setView(view.lonMin, view.lonMax, view.latMin, view.latMax, view.scaleX, view.scaleZ);
            return;
        }
        r.setViewport(view.lonMin, view.lonMax, view.latMin, view.latMax);
        r.setMeshScale(view.scaleX, view.scaleZ);
    }

    // Coastlines sit at a fixed height above sea level (frame stacking offset).
    setExaggeration() {}

    setOpacity(opacity) {
        this._opacity = opacity;
        this.renderer?.setOpacity(opacity);
    }

    // The renderer's planar / globe groups order their lines among the other layers.
    setRenderOrder(order) {
        this._order = order;
        this.root.renderOrder = order;
        const r = this.renderer;
        if (!r) return;
        for (const group of [r.groupPlanar, r.groupSpherical]) if (group) group.renderOrder = order;
    }

    // World-wide data
    getBounds() {
        return { west: -180, east: 180, south: -90, north: 90 };
    }

    dispose() {
        this._disposed = true;
        this._offTerrain?.();
        this.renderer?.dispose();
        this.renderer = null;
        this.host.scene.remove(this.root);
    }
}
