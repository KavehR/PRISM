/**
 * K04 / F13 for vector features: imported shapefiles come back from a saved
 * project with their own features, colour and visibility (they used to
 * reload as the Mascle map); a REST layer (earthquake catalogue) is fetched
 * again from its query, or read from the file when saved portable.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const REST = 'https://rest.test/query';
const QUAKES = {
    type: 'FeatureCollection',
    features: [
        [10, 40, 1000],
        [12, 41, 2000],
        [14, 42, 3000],
        [16, 43, 4000],
        [18, 44, 5000],
    ].map(([lon, lat, time], i) => ({
        type: 'Feature',
        id: `q${i}`,
        geometry: { type: 'Point', coordinates: [lon, lat, -10] },
        properties: { mag: 4 + i / 2, time },
    })),
};

/** A point shapefile (.shp only, WGS84) holding the given [lon, lat] points. */
function pointShp(points) {
    const size = 100 + points.length * 28;
    const b = Buffer.alloc(size);
    b.writeInt32BE(9994, 0);
    b.writeInt32BE(size / 2, 24);
    b.writeInt32LE(1000, 28);
    b.writeInt32LE(1, 32); // Point
    points.forEach(([lon, lat], i) => {
        const o = 100 + i * 28;
        b.writeInt32BE(i + 1, o);
        b.writeInt32BE(10, o + 4);
        b.writeInt32LE(1, o + 8);
        b.writeDoubleLE(lon, o + 12);
        b.writeDoubleLE(lat, o + 20);
    });
    return [...b];
}

let restCalls = 0;
let restDown = false;

test.beforeEach(async ({ page }) => {
    restCalls = 0;
    restDown = false;
    await page.route(`${REST}**`, (route) => {
        restCalls++;
        if (restDown) return route.fulfill({ status: 503, body: '' });
        return route.fulfill({
            body: JSON.stringify(QUAKES),
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
    });
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** Two same-name shapefiles (one recoloured, one hidden) and a REST catalogue; save. */
async function buildAndSave(page, portable) {
    const shps = {
        a: pointShp([
            [4, 42],
            [6, 43],
            [8, 44],
        ]),
        b: pointShp([
            [22, 41],
            [24, 42],
            [26, 43],
            [28, 44],
        ]),
    };
    await page.evaluate(
        async ({ shps, rest }) => {
            APP.dataImportPanel._scanFiles(
                new Map([
                    ['x/sites.shp', new File([new Uint8Array(shps.a)], 'sites.shp')],
                    ['y/sites.shp', new File([new Uint8Array(shps.b)], 'sites.shp')],
                ])
            );
            await APP.dataImportPanel._importSelected();
            const { Dataset } = await import('./src/project/Dataset.js');
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            const sites = [...projectManager.datasets.values()].filter((d) => d.name === 'sites');
            const ofA = sites.find((d) => APP.layers.get(d.id).renderer.layers.get('sites').data.features.length === 3);
            createBridgeForDataset(APP, ofA).applyValue('layer_color', '#33cc66');
            sites.find((d) => d !== ofA).setVisible(false);
            const quakes = new Dataset({
                name: 'Quakes',
                dataSpec: 'vector-features',
                dataSource: { type: 'remote' },
                dataMetadata: {
                    colorQuantified: true,
                    geoTectonicLayer: 'Quakes',
                    remoteQuery: { type: 'rest-api', baseUrl: rest, requests: [{ label: 'all', params: {} }] },
                },
            });
            await APP.layers.create(quakes).ready;
            projectManager.addDataset(quakes);
        },
        { shps, rest: REST }
    );
    const download = page.waitForEvent('download');
    await page.evaluate((portable) => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('k04-vector', { portable });
    }, portable);
    return fs.readFileSync(await (await download).path());
}

async function reopen(page, buffer) {
    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    expect(await page.evaluate(() => APP.layers.size)).toBe(0);
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'k04-vector.prism', mimeType: 'application/zip', buffer });
}

/** Vector datasets as drawn: features, colour, eye. */
function readBack(page) {
    return page.evaluate(() =>
        [...projectManager.datasets.values()]
            .filter((d) => d.dataSpec === 'vector-features')
            .map((d) => {
                const r = APP.layers.get(d.id)?.renderer;
                const layer = r?.layers.get(d.dataMetadata.geoTectonicLayer);
                return {
                    name: d.name,
                    features: layer?.data.features.length ?? 0,
                    color: layer?.meshPoints?.material.uniforms.uColor.value.getHex(),
                    shown: !!r?.groupPlanar.visible,
                };
            })
            .sort((a, b) => a.features - b.features)
    );
}

const EXPECTED = [
    { name: 'sites', features: 3, color: 0x33cc66, shown: true },
    { name: 'sites', features: 4, color: expect.any(Number), shown: false },
    { name: 'Quakes', features: 5, color: expect.any(Number), shown: true },
];

test('imported shapefiles and a REST layer come back from a saved project', async ({ page }) => {
    const buffer = await buildAndSave(page, false);
    expect(await readBack(page)).toEqual(EXPECTED);
    const callsBefore = restCalls;
    await reopen(page, buffer);
    await expect.poll(async () => (await readBack(page)).map((d) => d.features), { timeout: 60000 }).toEqual([3, 4, 5]);
    expect(await readBack(page)).toEqual(EXPECTED);
    expect(restCalls).toBeGreaterThan(callsBefore); // the catalogue was fetched again
});

test('a portable save carries the REST features with it', async ({ page }) => {
    const buffer = await buildAndSave(page, true);
    restDown = true;
    await reopen(page, buffer);
    await expect.poll(async () => (await readBack(page)).map((d) => d.features), { timeout: 60000 }).toEqual([3, 4, 5]);
});
