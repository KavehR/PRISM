/**
 * WmsLayer.js - Layer of an OGC WMS overlay dataset. Server-rendered map
 * tiles go on the renderer's own plane / sphere segment or, draped, into the
 * reference terrain's overlay texture (no geometry of its own), following
 * the role to whichever DEM holds it. A picture imported from a file (the
 * dataset's local data) takes the server's place.
 */
import * as THREE from 'three';
import { WMSOverlayRenderer } from '../rendering/renderers/WMSOverlayRenderer.js';
import { datasetBBox, datasetOpacity } from './common.js';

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
            r.planarMesh.visible = false;
            r.sphereMesh.visible = false;
            this.root.remove(r.planarMesh);
            this.root.remove(r.sphereMesh);
            r.isDrapeMode = true;
            this.terrain = host.terrain ?? null;
            // Live: the terrain's plane under the view at composite time.
            r._getDrapeGeoBounds = () => this.terrain?.bounds() ?? null;
            this._offTerrain = this.terrain?.onChange((what) => this._terrainChanged(what));
            this._paintOn(this.terrain?.layer()?.renderer ?? null);
        }
    }

    /** The terrain renderer this overlay is draped on, or null. */
    get drapeTerrain() {
        return this._dem;
    }

    /** Paint on another terrain renderer (null: none), leaving the previous one bare. */
    _paintOn(dem) {
        if (dem === this._dem) return;
        this._dem?.setOverlayTexture(null);
        this._dem = dem;
        this._composited = false;
        this.renderer.onTileComposite = dem
            ? (tex, bounds) => dem.setOverlayTexture(tex, this._drapeOpacity(), bounds)
            : null;
        if (dem && this._view) this._firstComposite();
    }

    /** The role moved: paint on the new holder. The holder drew tiles: composite on its new plane. */
    _terrainChanged(what) {
        if (what === 'holder') {
            this._paintOn(this.terrain.layer()?.renderer ?? null);
            return;
        }
        const bounds = this._dem && this.terrain.bounds();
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

    /** Re-apply the drape opacity, keeping the cached texture (no tile-fetch flash). */
    _applyDrapeOpacity(opacity) {
        const dem = this.drapeTerrain;
        if (dem) dem.setOverlayTexture(dem.planeMaterial?.uniforms?.overlayTexture?.value, opacity);
    }

    setVisible(visible) {
        this.shown = !!visible;
        if (!this.draped) {
            this.renderer.setVisible(visible);
            this._reclip();
            return;
        }
        this.renderer._datasetVisible = this.shown;
        this._applyDrapeOpacity(this._drapeOpacity());
        if (this.shown && this.drapeTerrain) this.renderer.forceRefresh();
    }

    setProjection(mode) {
        this.renderer.setProjection(mode);
        this._reclip();
    }

    /** setVisible / setProjection re-show the plane; re-clip so one out of view stays hidden. */
    _reclip() {
        this.renderer._updatePlanarPlacement();
    }

    setViewport(view) {
        this._view = view;
        this.renderer.setViewport(view.scaleX, view.scaleZ, view.lonMin, view.lonMax, view.latMin, view.latMax);
        if (this._dem && !this._composited) this._firstComposite();
    }

    setExaggeration() {}

    setOpacity(opacity) {
        if (this.draped) this._applyDrapeOpacity(this.shown ? opacity : 0);
        else this.renderer.setOpacity(opacity);
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
    }

    getBounds() {
        return { ...this.renderer.bbox };
    }

    dispose() {
        this._offTerrain?.();
        this._dem?.setOverlayTexture(null);
        this.renderer.dispose();
        this.scene.remove(this.root);
    }
}
