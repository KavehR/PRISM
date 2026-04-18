#!/usr/bin/env node
/**
 * record-ncom-fixture.mjs — Snapshot NCOM Region 2 Cyprus responses
 *
 * Hits NCEI once for the exact URLs ERDDAPStreamLoader issues when the
 * user streams NCOM_Region2_3D_agg water_temp at the Cyprus ROI for a
 * single day. Writes each response to data/fixtures/ncom_cyprus/*.json
 * and a manifest.json mapping each canonical URL to its file.
 *
 * Used by the `?fixture=ncom_cyprus` replay path in prism-app.html so
 * debug sessions on the Spakman shader-kill hunt don't have to wait on
 * NCEI (or depend on NCEI being reachable). Running once is enough —
 * the captured files are checked in and reused for every subsequent
 * repro.
 *
 * Usage:
 *   node tools/record-ncom-fixture.mjs
 *
 * Config: edit the `params` block below for a different ROI / time.
 */
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(__dirname, '..', 'data', 'fixtures', 'ncom_cyprus');

// ─────────────────────────────────────────────────────────────────────────
// Query parameters — mirror what RemoteDataPanel sends for Cyprus/2 m.
// ─────────────────────────────────────────────────────────────────────────
const params = {
    serverUrl: 'https://www.ncei.noaa.gov/erddap',
    datasetId: 'NCOM_Region2_3D_agg',
    variable: 'water_temp',
    timeISO: '2011-10-11T00:00:00Z',
    // Depth values the Cyprus 0–2 m extent maps to in NCOM's depth grid.
    // NCOM level 0 = 0 m, level 1 = 2 m, level 2 = 4 m (verified against
    // `.das`). We capture the first 2 levels so the fixture produces a
    // thin slab identical to the live stream used for repros.
    depthValues: [0, 2],
    depthIndices: [0, 1],
    // Cyprus ROI as prefilled from UU-P07's viewport bounds.
    lonMin: 29.209375,
    lonMax: 37.198264,
    latMin: 32.160417,
    latMax: 37.146528,
    latStride: 1,
    lonStride: 1,
    // NCOM actual_range storage order (from .das): ascending lat, ascending lon.
    latAscending: true,
    lonAscending: true,
};

// ─────────────────────────────────────────────────────────────────────────
// URL builders — keep in sync with ERDDAPStreamLoader.buildSliceUrl()
// ─────────────────────────────────────────────────────────────────────────
function encodeBrackets(url) {
    return url.replace(/\[/g, '%5B').replace(/\]/g, '%5D');
}

function buildSliceUrl({
    serverUrl, datasetId, variable, timeISO, depthValue,
    latMin, latMax, lonMin, lonMax, latStride, lonStride,
    latAscending, lonAscending,
}) {
    const base = serverUrl.replace(/\/$/, '');
    const latStart = latAscending ? latMin : latMax;
    const latEnd = latAscending ? latMax : latMin;
    const lonStart = lonAscending ? lonMin : lonMax;
    const lonEnd = lonAscending ? lonMax : lonMin;
    const query =
        `${encodeURIComponent(variable)}` +
        `[(${timeISO}):1:(${timeISO})]` +
        `[(${depthValue}):1:(${depthValue})]` +
        `[(${latStart}):${latStride}:(${latEnd})]` +
        `[(${lonStart}):${lonStride}:(${lonEnd})]`;
    return encodeBrackets(`${base}/griddap/${datasetId}.json?${query}`);
}

function buildCoordinateUrl(serverUrl, datasetId, dimName) {
    const base = serverUrl.replace(/\/$/, '');
    return `${base}/griddap/${datasetId}.json?${encodeURIComponent(dimName)}`;
}

// ─────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────
async function captureUrl(url, label) {
    process.stdout.write(`  ${label} → ${url.slice(0, 120)}${url.length > 120 ? '...' : ''}\n`);
    const res = await fetch(url);
    if (!res.ok) {
        const body = await res.text().catch(() => '<unreadable>');
        throw new Error(`HTTP ${res.status} ${res.statusText}\n${body.slice(0, 500)}`);
    }
    return await res.json();
}

async function main() {
    await mkdir(FIXTURE_DIR, { recursive: true });

    const entries = [];
    let idx = 0;
    const save = async (url, json, label) => {
        const file = `${label}.json`;
        await writeFile(resolve(FIXTURE_DIR, file), JSON.stringify(json));
        entries.push({ url, file });
    };

    console.log('Recording NCOM Cyprus fixture...');
    console.log('Target: ' + FIXTURE_DIR);

    // 1) time coordinate
    const timeUrl = buildCoordinateUrl(params.serverUrl, params.datasetId, 'time');
    const timeJson = await captureUrl(timeUrl, 'time coord');
    await save(timeUrl, timeJson, 'coord_time');

    // 2) depth coordinate
    const depthUrl = buildCoordinateUrl(params.serverUrl, params.datasetId, 'depth');
    const depthJson = await captureUrl(depthUrl, 'depth coord');
    await save(depthUrl, depthJson, 'coord_depth');

    // 3) per-depth slices
    for (let i = 0; i < params.depthIndices.length; i++) {
        const depthValue = params.depthValues[i];
        const url = buildSliceUrl({
            serverUrl: params.serverUrl,
            datasetId: params.datasetId,
            variable: params.variable,
            timeISO: params.timeISO,
            depthValue,
            latMin: params.latMin,
            latMax: params.latMax,
            lonMin: params.lonMin,
            lonMax: params.lonMax,
            latStride: params.latStride,
            lonStride: params.lonStride,
            latAscending: params.latAscending,
            lonAscending: params.lonAscending,
        });
        const json = await captureUrl(url, `slice ${i} (depth=${depthValue})`);
        await save(url, json, `slice_${String(idx++).padStart(3, '0')}_depth${depthValue}`);
    }

    const manifest = { key: 'ncom_cyprus', recordedAt: new Date().toISOString(), params, entries };
    await writeFile(resolve(FIXTURE_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));

    console.log(`\nCaptured ${entries.length} responses. Manifest: manifest.json`);
    console.log('Usage: http://localhost/prism/prism-app.html?fixture=ncom_cyprus');
}

main().catch((err) => {
    console.error('\nFixture recording failed:', err.message);
    process.exit(1);
});
