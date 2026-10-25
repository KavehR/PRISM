/**
 * WmsLayer.js - Layer of an OGC WMS overlay dataset. Server-rendered map
 * tiles go on the renderer's own plane / sphere segment or, draped, into the
 * reference terrain's overlay (no mesh of its own), following the role to
 * whichever DEM holds it: on the plane its tile composite, on the globe one
 * image of its box at the terrain's globe level, raised with the relief
 * (Kaveh, globe-drape pass). The terrain takes one draped overlay: the shown
 * draped layer highest in the Outliner paints it, the others show nowhere
 * (GeoTIFF step 6 [6/8]). A picture imported from a file (the dataset's local
 * data) takes the server's place; draped, the terrain keeps its colours
 * around it and under its clear pixels ([5/8]).
 */
import * as THREE from 'three';
import { WMSOverlayRenderer } from '../rendering/renderers/WMSOverlayRenderer.js';
import { datasetBBox, datasetOpacity } from './common.js';

/** The draped layers, in the order they were made */
const draped = new Set();

/**
 * The draped layer that paints a terrain renderer: of those shown on it, the
 * highest in render order (the Outliner's top), the latest made among
 * equals; null when none shows.
 */
function painterOf(dem) {
    let top = null;
    for (const layer of draped) {
        if (layer._dem !== dem || !layer.shown) continue;
        if (!top || layer.root.renderOrder >= top.root.renderOrder) top = layer;
    }
    return top;
}

/** Give a terrain renderer's overlays (plane and globe) to its painter, or none. */
function repaint(dem) {
    if (!dem) return;
    const painter = painterOf(dem);
    if (painter) {
        painter._publish();
    } else {
        dem.setOverlayTexture(null);
        dem.setGlobeOverlay(null);
    }
}

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `terrain` (Terrain.js) a draped overlay paints on
 */
export function createWmsLayer(dataset, host) {
    return new WmsLayer(dataset, host);
}

class WmsLayer {
    constructor(dataset, host) {
        const wm = dataset.wmsMetadata || {};
        this.dataset = dataset;
        this.shown = true;
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `wms-layer:${dataset.id}`;
        // Drawn after the terrain (1) and its depth clear (2) until the Outliner orders it
        this.root.renderOrder = 100;
        host.scene.add(this.root);
        this.scene = host.scene;
        this.renderer = new WMSOverlayRenderer(this.root, {
            serverUrl: wm.serverUrl,
            layerName: wm.layerName,
            version: wm.version || '1.3.0',
            bbox: datasetBBox(dataset),
            formats: wm.formats || [],
            activeStyle: wm.activeStyle || '',
            activeTime: wm.activeTime || '',
            activeElevation: wm.activeElevation || '',
            opacity: datasetOpacity(dataset, 1.0),
            projection: host.projection(),
            tileMode: !!wm.tileMode,
            yPosition: 0,
            // CMEMS overlays: GetMap authenticates through credentialManager.
            authContext: dataset.dataSource?.authContext || null,
            // A WMTS layer (Copernicus Marine): images drawn from its tiles
            wmts: wm.wmts || null,
            // A picture imported from a file (GeoTIFF): drawn whole, nothing fetched
            picture: dataset._localData?.picture ?? null,
        });
        // Images arrive after the input that asked for them: the idle loop must draw them
        this.renderer.onDrawn = () => host.requestRender?.(2);
        if (this.renderer.picture) this.renderer.onDrawn();

        this.draped = !!wm.drapeOnTerrain;
        this._dem = null; // the terrain renderer the overlay is painted on
        this._view = null;
        if (this.draped) {
            const r = this.renderer;
            // Painted on the terrain, plane and globe: no plane or sphere segment of its own
            r.planarMesh.visible = false;
            r.sphereMesh.visible = false;
            this.root.remove(r.planarMesh);
            this.root.remove(r.sphereMesh);
            r.isDrapeMode = true;
            this.terrain = host.terrain ?? null;
            // Live: the terrain's plane under the view at composite time.
            r._getDrapeGeoBounds = () => this.terrain?.bounds() ?? null;
            // On the globe: the terrain's globe level (its Data Resolution level, at most its best)
            r._getGlobeLevel = () => this._dem?.globeLevel() ?? null;
            this._offTerrain = this.terrain?.onChange((what) => this._terrainChanged(what));
            draped.add(this);
            this._paintOn(this.terrain?.layer()?.renderer ?? null);
        }
    }

    /** The terrain renderer this overlay is draped on, or null. */
    get drapeTerrain() {
        return this._dem;
    }

    /** Whether this layer paints its terrain now: the shown draped layer highest in the Outliner. */
    get paintsTerrain() {
        return !!this._dem && painterOf(this._dem) === this;
    }

    /** Paint on another terrain renderer (null: none); the previous one goes to its next painter. */
    _paintOn(dem) {
        if (dem === this._dem) return;
        const before = this._dem;
        this._dem = dem;
        this._composited = false;
        // Its images reach the terrain while this layer paints it, the plane's
        // composite and the globe's image; a picture keeps the ground's colours
        const keepGround = !!this.renderer.picture;
        this.renderer.onTileComposite = dem
            ? (tex, bounds) => {
                  if (this.paintsTerrain) dem.setOverlayTexture(tex, this._drapeOpacity(), bounds, keepGround);
              }
            : null;
        this.renderer.onGlobeComposite = dem
            ? (tex, bounds) => {
                  if (this.paintsTerrain) dem.setGlobeOverlay(tex, this._drapeOpacity(), bounds, keepGround);
              }
            : null;
        repaint(before);
        if (dem) repaint(dem);
    }

    /**
     * This layer paints its terrain now: its last images at once, the
     * plane's composite and the globe's image (no flash of an empty terrain;
     * none yet: the terrain bare), then ones of the current view.
     */
    _publish() {
        const r = this.renderer;
        const keepGround = !!r.picture;
        if (r._compositeTexture && r._compositeBounds) {
            this._dem.setOverlayTexture(r._compositeTexture, this._drapeOpacity(), r._compositeBounds, keepGround);
        } else {
            this._dem.setOverlayTexture(null);
        }
        if (r._globeTexture && r._globeBox) {
            this._dem.setGlobeOverlay(r._globeTexture, this._drapeOpacity(), r._globeBox, keepGround);
        } else {
            this._dem.setGlobeOverlay(null);
        }
        if (this._view) this._firstComposite();
        // On the globe: its image at the terrain's globe level
        r.refreshGlobe();
    }

    /**
     * The role moved: paint on the new holder. The holder drew tiles: on the
     * plane, composite on its new plane; on the globe, its image again if the
     * globe's level changed.
     */
    _terrainChanged(what) {
        if (what === 'holder') {
            this._paintOn(this.terrain.layer()?.renderer ?? null);
            return;
        }
        if (!this.paintsTerrain) return;
        if (this.renderer.projection === 'spherical') {
            this.renderer.refreshGlobe();
            return;
        }
        const bounds = this.terrain.bounds();
        if (bounds) this.renderer.refreshFromDEM(bounds, !!this._dem._isSettled);
    }

    /** First composite now rather than on the terrain's next render. */
    _firstComposite() {
        const bounds = this.terrain.bounds();
        if (!bounds) return;
        this._composited = true;
        this._dem.setMeshGeoBounds(bounds);
        this.renderer.refreshFromDEM(bounds);
    }

    _drapeOpacity() {
        return this.shown ? datasetOpacity(this.dataset, 1.0) : 0;
    }

    /** Re-apply the drape opacity, plane and globe, keeping the cached textures (no tile-fetch flash). */
    _applyDrapeOpacity(opacity) {
        const dem = this.drapeTerrain;
        if (dem && this.paintsTerrain) dem.setOverlayOpacity(opacity);
    }

    setVisible(visible) {
        this.shown = !!visible;
        // Its own plane and segment (a draped layer has none in the scene)
        this.renderer.setVisible(visible);
        if (!this.draped) {
            this._reclip();
            return;
        }
        repaint(this._dem);
    }

    setProjection(mode) {
        this.renderer.setProjection(mode);
        this._reclip();
        // Draped, on the globe: its image at the terrain's globe level
        if (this.draped && this.paintsTerrain) this.renderer.refreshGlobe();
    }

    /** setVisible / setProjection re-show the plane; re-clip so one out of view stays hidden. */
    _reclip() {
        this.renderer._updatePlanarPlacement();
    }

    setViewport(view) {
        this._view = view;
        this.renderer.setViewport(view.scaleX, view.scaleZ, view.lonMin, view.lonMax, view.latMin, view.latMax);
        if (this._dem && !this._composited && this.paintsTerrain) this._firstComposite();
    }

    setExaggeration() {}

    setOpacity(opacity) {
        this.renderer.setOpacity(opacity);
        if (this.draped) this._applyDrapeOpacity(this.shown ? opacity : 0);
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
        if (this.draped) repaint(this._dem);
    }

    getBounds() {
        return { ...this.renderer.bbox };
    }

    dispose() {
        this._offTerrain?.();
        draped.delete(this);
        repaint(this._dem);
        this._dem = null;
        this.renderer.dispose();
        this.scene.remove(this.root);
    }
}
