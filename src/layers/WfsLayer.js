/**
 * WfsLayer.js - Layer of an OGC WFS vector dataset. One GetFeature at
 * creation; the renderer keeps the features and re-projects them on pan and
 * zoom without refetching.
 */
import { WFSVectorRenderer } from '../rendering/renderers/WFSVectorRenderer.js';
import { createLogger } from '../utils/Logger.js';
import { datasetBBox, datasetOpacity } from './common.js';

const log = createLogger('WfsLayer');

export function createWfsLayer(dataset, host) {
    return new WfsLayer(dataset, host);
}

class WfsLayer {
    constructor(dataset, host) {
        const wf = dataset.wfsMetadata || {};
        this.renderer = new WFSVectorRenderer(host.scene, {
            serverUrl: wf.serverUrl,
            typeName: wf.typeName,
            version: wf.version || '2.0.0',
            bbox: datasetBBox(dataset),
            outputFormats: wf.outputFormats || [],
            opacity: datasetOpacity(dataset, 1.0),
            color: Number.isFinite(wf.color) ? wf.color : 0xffd95a,
            pointSize: Number.isFinite(wf.pointSize) ? wf.pointSize : 6,
            projection: host.projection(),
        });
        this.renderer
            .loadFeatures()
            .then((info) => {
                // Totals for the Outliner's metadata rows.
                dataset.wfsMetadata.featureCount = info.featureCount;
                dataset.wfsMetadata.truncated = info.truncated;
            })
            .catch((err) => {
                if (!this._disposed) log.warn(`WFS GetFeature failed for ${wf.typeName}: ${err?.message || err}`);
            });
    }

    setVisible(visible) {
        this.renderer.setVisible(visible);
    }

    setProjection(mode) {
        this.renderer.setProjection(mode);
    }

    setViewport(view) {
        this.renderer.setViewport(view.scaleX, view.scaleZ, view.lonMin, view.lonMax, view.latMin, view.latMax);
    }

    setExaggeration() {}

    setOpacity(opacity) {
        this.renderer.setOpacity(opacity);
    }

    setRenderOrder(order) {
        this.renderer._group.renderOrder = order;
    }

    getBounds() {
        return { ...this.renderer.bbox };
    }

    dispose() {
        this._disposed = true;
        this.renderer.dispose();
    }
}
