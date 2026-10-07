/**
 * K04 / F13 for 2-D fields: a local S-102 import comes back from a saved
 * project with its own grid (embedded in the file), relief, opacity, ramp
 * and visibility; a field read from grid files (as the bundled S-102 is)
 * is saved by reference and read again on open; a local S-104 import comes
 * back with its grids, times and the grids hidden in the Outliner.
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const N_LON = 8;
const N_LAT = 6;
const META = {
    format: 's102',
    bounds: { west: -2.2, east: -1.9, south: 48.5, north: 48.8 },
    grid: { nLon: N_LON, nLat: N_LAT },
    depth: { min: -3, max: 25, coverage: 1 },
    noDataValue: -9999,
};
const DEPTHS = Array.from({ length: N_LON * N_LAT }, (_, i) => -3 + (i % N_LON) * 4);
const FILE_META = { ...META, bounds: { west: -1.8, east: -1.5, south: 48.5, north: 48.8 } };
const FILE_VALUES = Buffer.from(new Float32Array(N_LON * N_LAT).fill(7).buffer);

let fileReads = 0;

test.beforeEach(async ({ page }) => {
    fileReads = 0;
    await page.route('**/data/test-fields/**', (route) => {
        const name = new URL(route.request().url()).pathname.split('/').pop();
        if (name === 'ref.bin') fileReads++;
        if (name === 'ref.json')
            return route.fulfill({ body: JSON.stringify(FILE_META), contentType: 'application/json' });
        if (name === 'ref.bin') return route.fulfill({ body: FILE_VALUES, contentType: 'application/octet-stream' });
        return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** Import .json/.bin pairs through the Data Import panel, the named candidates ticked. */
function importPairs(page, pairs) {
    return page.evaluate(async (pairs) => {
        const files = new Map();
        for (const { name, meta, values } of pairs) {
            files.set(`${name}.json`, new File([JSON.stringify(meta)], `${name}.json`));
            files.set(`${name}.bin`, new File([new Float32Array(values).buffer], `${name}.bin`));
        }
        APP.dataImportPanel._scanFiles(files);
        await new Promise((r) => setTimeout(r, 300));
        for (const c of APP.dataImportPanel.candidates) c.checked = true;
        await APP.dataImportPanel._importSelected();
    }, pairs);
}

async function save(page) {
    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('k04-field', { portable: false });
    });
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
    await (await chooser).setFiles({ name: 'k04-field.prism', mimeType: 'application/zip', buffer });
}

const STOPS = [
    { position: 0, color: '#000080' },
    { position: 1, color: '#ffcc00' },
];

/** A local S-102 import (restyled) and a field read from grid files (hidden). */
async function buildS102(page) {
    await importPairs(page, [{ name: 's102_local', meta: META, values: DEPTHS }]);
    await page.evaluate(async (stops) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const local = [...projectManager.datasets.values()].find((d) => d.name === 's102_local');
        await APP.layers.get(local.id).ready;
        const bridge = createBridgeForDataset(APP, local);
        bridge.applyValue('opacity', 0.5);
        bridge.applyValue('relief', 'height');
        APP.layers.get(local.id).gradient.setGradientStops(stops);

        const ref = new Dataset({
            name: 'Field by reference',
            dataSpec: '2d-field',
            dataSource: { type: 'grid-files', files: ['data/test-fields/ref.json'] },
            fieldMetadata: { relief: 'depth' },
            visualization: { visible: true, opacity: 1 },
        });
        await APP.layers.create(ref).ready;
        projectManager.addDataset(ref);
        ref.setVisible(false);
    }, STOPS);
}

/** Fields as drawn: grid, relief, opacity, ramp, eye. */
function readBack(page) {
    return page.evaluate(() =>
        [...projectManager.datasets.values()]
            .filter((d) => d.dataSpec === '2d-field')
            .map((d) => {
                const layer = APP.layers.get(d.id);
                const tile = layer?.tiles[0];
                return {
                    name: d.name,
                    cells: tile ? tile.nLon * tile.nLat : 0,
                    range: d.fieldMetadata.valueRange,
                    relief: d.fieldMetadata.relief,
                    opacity: tile?.surface.planarMaterial.uniforms.alphaMultiplier.value,
                    stops: layer?.gradient.gradientStops.map((s) => s.color),
                    shown: !!tile?.surface.planar.visible,
                };
            })
            .sort((a, b) => a.name.localeCompare(b.name))
    );
}

test('a local S-102 and a field read from files come back from a saved project', async ({ page }) => {
    await buildS102(page);
    const buffer = await save(page);
    const expected = [
        {
            name: 'Field by reference',
            cells: 48,
            range: { min: 7, max: 8 },
            relief: 'depth',
            opacity: 1,
            stops: expect.any(Array),
            shown: false,
        },
        {
            name: 's102_local',
            cells: 48,
            range: { min: -3, max: 25 },
            relief: 'height',
            opacity: 0.5,
            stops: ['#000080', '#ffcc00'],
            shown: true,
        },
    ];
    expect(await readBack(page)).toEqual(expected);

    // The local grid travels in the file; the other is only referenced.
    const zip = unzipSync(new Uint8Array(buffer));
    const grids = Object.keys(zip).filter((p) => /^assets\/entries\/.+\/grid-0\.(json|bin)$/.test(p));
    expect(grids).toHaveLength(2);
    expect(zip[grids.find((p) => p.endsWith('.bin'))].byteLength).toBe(N_LON * N_LAT * 4);

    const readsBefore = fileReads;
    await reopen(page, buffer);
    await expect.poll(async () => (await readBack(page)).map((d) => d.cells), { timeout: 60000 }).toEqual([48, 48]);
    expect(await readBack(page)).toEqual(expected);
    expect(fileReads).toBeGreaterThan(readsBefore); // read again from its file
});

/** Two S-104 areas (3 hourly frames, each frame one value: 10 × area + step), one hidden. */
async function buildS104(page) {
    const pair = (area, west, k) => ({
        name: `s104_104FR00_20251201-20251205_${area}_Pred`,
        meta: {
            format: 's104',
            bounds: { west, east: west + 0.3, south: 48.5, north: 48.8 },
            grid: { nLon: 4, nLat: 3 },
            time: { steps: 3, first: '20251201T000000Z', last: '20251201T020000Z' },
            height: { min: 10, max: 22 },
            noDataValue: -9999,
        },
        values: Array.from({ length: 36 }, (_, i) => 10 * k + Math.floor(i / 12)),
    });
    await importPairs(page, [pair('AAA', -2.2, 1), pair('BBB', -1.8, 2)]);
    await page.evaluate(async () => {
        const ds = [...projectManager.datasets.values()].find((d) => d.dataMetadata.group === 'IHO S-104');
        await APP.layers.get(ds.id).ready;
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        typeRegistry.get(ds.dataSpec).outliner.toggle({ datasetId: ds.id, tileIndex: 1 });
    });
}

function readS104(page) {
    return page.evaluate(() => {
        const ds = [...projectManager.datasets.values()].find((d) => d.dataMetadata.group === 'IHO S-104');
        const layer = APP.layers.get(ds?.id);
        return {
            name: ds?.name,
            timeRange: ds?.fieldMetadata.timeRange,
            tiles: ds?.fieldMetadata.tiles?.map(({ name, group, visible }) => ({ name, group, visible })),
            frames: layer?.tiles.map((t) => (t.surface.planar.visible ? t.surface.frame[0] : null)),
        };
    });
}

test('a local S-104 comes back with its grids, times and hidden grids', async ({ page }) => {
    await buildS104(page);
    const buffer = await save(page);
    const expected = {
        name: 'S-104 Water Level',
        timeRange: { min: Date.UTC(2025, 11, 1, 0), max: Date.UTC(2025, 11, 1, 2) },
        tiles: [
            { name: 'AAA', group: 'Dec 1-5', visible: true },
            { name: 'BBB', group: 'Dec 1-5', visible: false },
        ],
        frames: [10, null], // timeline at its start
    };
    expect(await readS104(page)).toEqual(expected);
    const zip = unzipSync(new Uint8Array(buffer));
    expect(Object.keys(zip).filter((p) => /\/grid-[01]\.bin$/.test(p))).toHaveLength(2);

    await reopen(page, buffer);
    await expect.poll(async () => (await readS104(page)).frames?.length, { timeout: 60000 }).toBe(2);
    expect(await readS104(page)).toEqual(expected);
});
