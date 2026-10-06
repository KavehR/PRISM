/**
 * WcsLayer.js - Layer of an OGC WCS coverage dataset. GetCoverage (GeoTIFF)
 * is fetched and decoded once at creation; the decoded value range and bbox
 * are written back to the dataset for the Outliner and gradient editor.
 * Relief keeps the type's own exaggeration slider (wcs_elevation_exaggeration).
 */
import * as THREE from 'three';
import { WCSCoverageRenderer } from '../rendering/renderers/WCSCoverageRenderer.js';
import { decodeCoverage } from '../data/decoders/GeoTIFFDecoder.js';
import { createLogger } from '../utils/Logger.js';
import { datasetBBox, datasetOpacity } from './common.js';

const log = createLogger('WcsLayer');

export function createWcsLayer(dataset, host) {
    return new WcsLayer(dataset, host);
}

/**
 * GetCoverage URL. WCS 2.x subsets with `SUBSET=axis(min,max)` (Long/Lat);
 * CRS84 output keeps lon-first order, matching our bbox convention.
 */
function getCoverageUrl(wm, bbox) {
    const u = new URL(wm.serverUrl);
    const params = u.searchParams;
    const v = wm.version || '2.0.1';
    params.set('SERVICE', 'WCS');
    params.set('VERSION', v);
    params.set('REQUEST', 'GetCoverage');
    if (v.startsWith('2')) {
        params.set('COVERAGEID', wm.coverageId);
        params.set('SUBSET', `Long(${bbox.west},${bbox.east})`);
        params.append('SUBSET', `Lat(${bbox.south},${bbox.north})`);
        params.set('FORMAT', 'image/tiff');
        params.set('OUTPUTCRS', 'http://www.opengis.net/def/crs/OGC/1.3/CRS84');
    } else {
        params.set('IDENTIFIER', wm.coverageId);
        params.set(
            'BOUNDINGBOX',
            `${bbox.west},${bbox.south},${bbox.east},${bbox.north},urn:ogc:def:crs:OGC:1.3:CRS84`
        );
        params.set('FORMAT', 'image/tiff');
        params.set('GRIDBASECRS', 'urn:ogc:def:crs:OGC:1.3:CRS84');
    }
    return u.toString();
}

class WcsLayer {
    constructor(dataset, host) {
        const wm = dataset.wcsMetadata || {};
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `wcs-layer:${dataset.id}`;
        host.scene.add(this.root);
        this.scene = host.scene;
        this.renderer = new WCSCoverageRenderer(this.root, {
            coverageId: wm.coverageId,
            bbox: wm.bbox || datasetBBox(dataset),
            opacity: datasetOpacity(dataset, 0.95),
            projection: host.projection(),
        });
        this._abort = new AbortController();
        this._load(dataset).catch((err) => {
            if (!this._disposed) log.warn(`WCS GetCoverage failed for ${wm.coverageId}: ${err?.message || err}`);
        });
    }

    async _load(dataset) {
        const wm = dataset.wcsMetadata;
        const bbox = this.renderer.bbox;
        const res = await fetch(getCoverageUrl(wm, bbox), {
            headers: { Accept: 'image/tiff, application/octet-stream, */*' },
            signal: this._abort.signal,
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            throw new Error(`GetCoverage HTTP ${res.status}: ${body.slice(0, 200)}`);
        }
        const decoded = await decodeCoverage(await res.arrayBuffer(), { fallbackBbox: bbox });
        if (this._disposed) return;
        this.renderer.setCoverage(decoded);
        wm.bbox = { ...decoded.bbox };
        wm.nodataValue = decoded.nodataValue;
        wm.valueRange = this.renderer.getValueRange();
        wm.decodedAt = Date.now();
        log.info(
            `WCS coverage ready: ${dataset.name} (${decoded.nLon}×${decoded.nLat}, range=[${wm.valueRange.min.toFixed(3)}, ${wm.valueRange.max.toFixed(3)}])`
        );
    }

    setVisible(visible) {
        this.renderer.setVisible(visible);
        this._reclip();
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
        this.renderer.setViewport(view.scaleX, view.scaleZ, view.lonMin, view.lonMax, view.latMin, view.latMax);
    }

    setExaggeration() {}

    setOpacity(opacity) {
        this.renderer.setOpacity(opacity);
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
    }

    getBounds() {
        return { ...this.renderer.bbox };
    }

    dispose() {
        this._disposed = true;
        this._abort.abort();
        this.renderer.dispose();
        this.scene.remove(this.root);
    }
}
