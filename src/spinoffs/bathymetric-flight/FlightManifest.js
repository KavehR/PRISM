/**
 * FlightManifest.js — What the flight page flies: the manifest it holds
 * (#manifest, prism-manifest/v1), read into the flight's content.  The
 * flight keeps its own engine and tuning (TerrainScene, FlightNavigation,
 * main.js); the manifest names only the content:
 *
 *   entries  the DEM flown — type 'dem', source.dataSource.metadataPath (its
 *            tile pyramid is described there) — and an optional imagery
 *            drape — type 'wms' with source.wmsMetadata.drapeOnTerrain
 *   view     flight: {lat, lon, heading (degrees clockwise from north),
 *            scale (degrees of longitude across the view)};
 *            elevationExaggerationSurface / elevationExaggerationDepth
 *   spinoff  app 'flight'; about.credits (help-panel lines, '\n'-separated);
 *            labels: the name files [{kind: 'undersea'|'places', path, details}]
 *
 * Paths are relative to the data root (appUrls.dataUrl).
 *
 * @license MIT
 */

import { manifestInPage } from '../../app/ManifestFormat.js';

/** Name-file kinds the flight draws (FeatureLabels), in collision priority order. */
export const LABEL_KINDS = Object.freeze(['undersea', 'places']);

const DEFAULT_SCALE = 30; // degrees of longitude
const DEFAULT_EXAGGERATION = 4;
const DEFAULT_FORMATS = ['image/jpeg', 'image/png'];

/**
 * @param {string} [selector='#manifest'] - The page's manifest element
 * @returns {ReturnType<typeof flightContent>}
 */
export function readFlightManifest(selector = '#manifest') {
    return flightContent(manifestInPage(selector));
}

/**
 * @param {Object} manifest - A prism-manifest/v1 manifest
 * @returns {{dem: {name: string, metadataPath: string, tileFolder: string|null, description: string},
 *   imagery: {name: string, layerName: string, serverUrl?: string, version?: string, formats: string[],
 *     tileGrid?: string, maxZoom?: number}|null,
 *   start: {lat: number, lon: number, heading: number, scale: number},
 *   exaggeration: {surface: number, depth: number},
 *   labels: {kind: string, path: string, details: string|null}[],
 *   credits: string[]}} heading in radians; labels in LABEL_KINDS order
 */
export function flightContent(manifest) {
    const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];

    const demEntry = entries.find((e) => e?.type === 'dem' && e.source?.dataSource?.metadataPath);
    if (!demEntry) throw new Error('The flight manifest names no tiled DEM to fly');
    const src = demEntry.source;
    const dem = {
        name: demEntry.name || 'DEM',
        metadataPath: src.dataSource.metadataPath,
        tileFolder: src.dataSource.tileFolder ?? null,
        description: src.dataMetadata?.description ?? '',
    };

    const drape = entries.find((e) => e?.type === 'wms' && e.source?.wmsMetadata?.drapeOnTerrain);
    const wm = drape?.source.wmsMetadata;
    let imagery = null;
    // A WMS server's, or a tile set kept on another grid (tileGrid: its tiles.json; NASA's Blue Marble, PRISM's
    // own copy, Kaveh 2026-11-12 "Our own copy")
    if (wm?.layerName && (wm.serverUrl || wm.tileGrid)) {
        imagery = {
            name: drape.name || wm.layerName,
            layerName: wm.layerName,
            formats: Array.isArray(wm.formats) && wm.formats.length ? [...wm.formats] : [...DEFAULT_FORMATS],
            ...(wm.tileGrid
                ? { tileGrid: wm.tileGrid, ...(Number.isFinite(wm.maxZoom) ? { maxZoom: wm.maxZoom } : {}) }
                : { serverUrl: wm.serverUrl, version: wm.version || '1.1.1' }),
        };
    }

    const view = manifest.view || {};
    const f = view.flight || {};
    const start = {
        lat: finite(f.lat, 0),
        lon: finite(f.lon, 0),
        heading: (finite(f.heading, 0) * Math.PI) / 180,
        scale: finite(f.scale, 0) > 0 ? f.scale : DEFAULT_SCALE,
    };
    const exaggeration = {
        surface: finite(view.elevationExaggerationSurface, DEFAULT_EXAGGERATION),
        depth: finite(view.elevationExaggerationDepth, DEFAULT_EXAGGERATION),
    };

    const shell = manifest.spinoff || {};
    const listed = Array.isArray(shell.labels) ? shell.labels : [];
    for (const l of listed) {
        if (LABEL_KINDS.includes(l?.kind)) continue;
        console.warn(`Flight manifest: name files of kind "${l?.kind}" are not drawn`);
    }
    const labels = [];
    for (const kind of LABEL_KINDS) {
        const l = listed.find((x) => x?.kind === kind && x.path);
        if (l) labels.push({ kind, path: l.path, details: l.details ?? null });
    }

    const credits = String(shell.about?.credits ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

    return { dem, imagery, start, exaggeration, labels, credits };
}

function finite(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
