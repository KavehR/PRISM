/**
 * WFSFeatureLoader.js — One OGC WFS GetFeature request, as GeoJSON features.
 *
 * The whole feature type within a bbox is read once (capped at
 * FEATURE_CAPS.wfsFeatures); the vector-features layer keeps the features
 * and re-projects them on pan and zoom without refetching.
 *
 * @license MIT
 */

import { FEATURE_CAPS } from '../../utils/EngineConfig.js';
import { pickJsonOutputFormat } from '../parsers/wfs/WfsCapabilitiesParser.js';

const MAX_FEATURES = FEATURE_CAPS.wfsFeatures;

/**
 * Build the GetFeature URL. Uses CRS84 (lon-first) when the server is
 * WFS 2.0.0 so the BBox + emitted GeoJSON coordinate order match our
 * expectation, falling back to EPSG:4326 for 1.1.0 (where that CRS was
 * already lon-first).
 */
function getFeatureUrl(serverUrl, typeName, version, bbox, outputFormat, count) {
    const u = new URL(serverUrl);
    const params = u.searchParams;
    params.set('SERVICE', 'WFS');
    params.set('VERSION', version);
    params.set('REQUEST', 'GetFeature');
    // WFS 2.0.0 uses TYPENAMES (plural); 1.1.0 uses TYPENAME.
    if (version.startsWith('2')) {
        params.set('TYPENAMES', typeName);
        params.set('COUNT', String(count));
    } else {
        params.set('TYPENAME', typeName);
        params.set('MAXFEATURES', String(count));
    }
    params.set('OUTPUTFORMAT', outputFormat);
    params.set('SRSNAME', version.startsWith('2') ? 'urn:ogc:def:crs:OGC:1.3:CRS84' : 'EPSG:4326');
    if (bbox) {
        params.set('BBOX', `${bbox.west},${bbox.south},${bbox.east},${bbox.north},urn:ogc:def:crs:OGC:1.3:CRS84`);
    }
    return u.toString();
}

/**
 * @param {{serverUrl: string, typeName: string, version?: string, outputFormats?: string[]}} service
 * @param {{west, east, south, north}} [bbox]
 * @param {AbortSignal} [signal]
 * @returns {Promise<{features: Object[], truncated: boolean}>}
 */
export async function loadWfsFeatures(service, bbox, signal) {
    const version = service.version || '2.0.0';
    const outputFormat = pickJsonOutputFormat(service.outputFormats || []) || 'application/json';
    const url = getFeatureUrl(service.serverUrl, service.typeName, version, bbox, outputFormat, MAX_FEATURES);
    const res = await fetch(url, { signal, headers: { Accept: 'application/json, application/geo+json, */*' } });
    if (!res.ok) throw new Error(`WFS: ${url} → HTTP ${res.status}: ${res.statusText}`);
    const features = ((await res.json())?.features || []).filter((f) => f?.geometry);
    return { features, truncated: features.length >= MAX_FEATURES };
}
