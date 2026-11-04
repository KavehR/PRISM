/**
 * GEOTRACES stations are layers: a section file brings one dataset per
 * station, in GEOTRACES › its section › its legs; each column stands at its
 * station from sea level down to its deepest sample (shared depth rule),
 * coloured by the parameter chosen on any station (every station shows it,
 * resampled down the column, linear or logarithmic); on the timeline a
 * station fills from the surface down while it was sampled, grey before;
 * hovering names the station and the value at the depth pointed at; a
 * project file brings the stations back by reference with their settings.
 * The section is served by a fake host.
 */
import fs from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const HOST = 'https://geotraces.test/';
const SECTION = `${HOST}S/section.json`;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2013, 4, 15, 12);
const END = T0 + 10 * DAY + 5 * HOUR;

const FILES = {
    'S/section.json': {
        format: 'prism-geotraces/v1',
        id: 'TEST',
        name: 'GEOTRACES TEST',
        label: 'TEST · 2013',
        credits: 'Test data',
        timeRange: { min: T0, max: END },
        legs: [
            { id: 'L1', label: 'Leg 1 · L1 · A → B' },
            { id: 'L2', label: 'Leg 2 · L2 · B → C' },
        ],
        stations: [
            {
                id: 'L1-01',
                leg: 'L1',
                number: 1,
                lat: 43,
                lon: 10,
                time: T0,
                casts: [T0, T0 + 2 * HOUR],
                maxDepth: 1000,
            },
            { id: 'L1-02', leg: 'L1', number: 2, lat: 43, lon: 10.5, time: T0 + DAY, casts: [T0 + DAY], maxDepth: 500 },
            {
                id: 'L2-01',
                leg: 'L2',
                number: 1,
                lat: 44,
                lon: 11,
                time: T0 + 10 * DAY,
                // As the IDP gives a station: when it was sampled
                span: [T0 + 10 * DAY, END],
                maxDepth: 2000,
            },
        ],
        parameters: [
            {
                id: 'TEMP',
                label: 'Temperature',
                unit: '°C',
                group: 'Hydrography',
                file: 'TEMP.json',
                range: { min: 10, max: 20 },
            },
            {
                id: 'NO3',
                label: 'Nitrate',
                unit: 'µmol/kg',
                group: 'Nutrients',
                file: 'NO3.json',
                range: { min: 0.1, max: 10 },
                // Its own scale (Colour scale Auto)
                scale: 'log',
            },
        ],
    },
    // [station, depth m, value, cast]
    'S/TEMP.json': {
        format: 'prism-geotraces/v1',
        id: 'TEMP',
        bottles: [
            [0, 10, 20, 0],
            [0, 500, 15, 0],
            [0, 1000, 13, 1],
            [1, 10, 19, 0],
            [1, 500, 14, 0],
            [2, 10, 18, 0],
            [2, 1000, 13, 0],
            [2, 2000, 12, 2],
        ],
    },
    'S/NO3.json': {
        format: 'prism-geotraces/v1',
        id: 'NO3',
        bottles: [
            [0, 10, 0.1, 0],
            [0, 1000, 10, 0],
            [2, 10, 1, 0],
            [2, 2000, 9, 0],
        ],
    },
};

test.beforeEach(async ({ page }) => {
    await page.route(`${HOST}**`, (route) => {
        const file = new URL(route.request().url()).pathname.slice(1);
        const json = FILES[file];
        const cors = { 'Access-Control-Allow-Origin': '*' };
        if (!json) return route.fulfill({ status: 404, headers: cors, body: '' });
        return route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify(json) });
    });
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
});

/** The section's stations as a bundle list adds them, shown; their dataset ids by station id. */
function addSection(page) {
    return page.evaluate(async (path) => {
        const { stationListEntries } = await import('./src/modules/geotraces/stations.js');
        const json = await (await fetch(path)).json();
        await APP.bundles.restore('GEOTRACES test', stationListEntries(json, { path, state: { visible: true } }));
        const ids = {};
        for (const ds of projectManager.getAllDatasets()) {
            if (ds.dataSpec !== 'geotraces-station') continue;
            await APP.layers.get(ds.id).ready;
            ids[ds.dataSource.station] = ds.id;
        }
        return ids;
    }, SECTION);
}

/** A level's value (0..1) and coverage in a station's column, at a depth (m). */
function levelAt(page, id, depthM) {
    return page.evaluate(
        ({ id, depthM }) => {
            const layer = APP.layers.get(id);
            const data = layer.texture.image.data;
            const levels = data.length / 2;
            const k = Math.floor((depthM / layer.station.maxDepth) * levels);
            return { value: data[2 * k], covered: data[2 * k + 1] };
        },
        { id, depthM }
    );
}

/** Each station's shown parameter, once all show `id`. */
function parametersShown(page) {
    return page.evaluate(() =>
        projectManager
            .getAllDatasets()
            .filter((d) => d.dataSpec === 'geotraces-station')
            .map((d) => APP.layers.get(d.id).parameter?.id)
    );
}

test("a section's stations: one dataset each, in GEOTRACES › its section › its legs, columns down to their deepest sample", async ({
    page,
}) => {
    const ids = await addSection(page);
    const r = await page.evaluate(async (ids) => {
        const { WORLD_Y_PER_METER } = await import('./src/utils/CoordinateTransforms.js');
        const tree = APP.outlinerPanel._buildTreeData();
        const group = tree.find((n) => n.title === 'GEOTRACES');
        const layer = APP.layers.get(ids['L2-01']);
        const yPerM = WORLD_Y_PER_METER * APP.elevationExaggerationDepth;
        return {
            names: projectManager
                .getAllDatasets()
                .filter((d) => d.dataSpec === 'geotraces-station')
                .map((d) => d.name)
                .sort(),
            // Group → section (open?) → legs → their station rows
            group: [
                group.title,
                group.expanded,
                group.children.map((s) => [
                    s.title,
                    s.expanded,
                    s.children.map((leg) => [leg.title, leg.children.map((row) => row.title)]),
                ]),
            ],
            groupIcon: group.data.groupIcon,
            column: {
                height: layer.mesh.scale.z / yPerM,
                middle: -layer.mesh.position.y / yPerM,
                visible: layer.mesh.visible,
                renderOrder: layer.mesh.renderOrder,
            },
            bounds: layer.getBounds(),
        };
    }, ids);
    expect(r.names).toEqual(['Station 01 · L1', 'Station 01 · L2', 'Station 02 · L1']);
    // The section opens, its legs hold their stations
    expect(r.group).toEqual([
        'GEOTRACES',
        true,
        [
            [
                'TEST · 2013',
                true,
                [
                    ['Leg 1 · L1 · A → B', ['Station 01 · L1', 'Station 02 · L1']],
                    ['Leg 2 · L2 · B → C', ['Station 01 · L2']],
                ],
            ],
        ],
    ]);
    expect(r.groupIcon).toBe('flask');
    expect(r.column.height).toBeCloseTo(2000, 3);
    expect(r.column.middle).toBeCloseTo(1000, 3);
    expect(r.column).toMatchObject({ visible: true, renderOrder: 100 });
    expect(r.bounds).toMatchObject({ topM: 0, bottomM: -2000 });
});

test('every station shows the parameter, scale and interpolation chosen on any of them', async ({ page }) => {
    const ids = await addSection(page);
    // Before any choice: the section's first parameter (temperature), linear, blended between bottles
    const z250 = ((Math.floor(0.25 * 512) + 0.5) / 512) * 1000;
    const temp = 20 + ((z250 - 10) / 490) * (15 - 20);
    expect(await levelAt(page, ids['L1-01'], 250)).toEqual({ value: expect.any(Number), covered: 1 });
    expect((await levelAt(page, ids['L1-01'], 250)).value).toBeCloseTo((temp - 10) / 10, 4);
    expect(await parametersShown(page)).toEqual(['TEMP', 'TEMP', 'TEMP']);

    const set = (controlId, value) =>
        page.evaluate(
            async ({ id, controlId, value }) => {
                const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
                createBridgeForDataset(APP, projectManager.getDataset(id)).applyValue(controlId, value);
            },
            { id: ids['L1-01'], controlId, value }
        );
    await set('geotraces_parameter', 'NO3');
    await expect.poll(() => parametersShown(page)).toEqual(['NO3', 'NO3', 'NO3']);
    // 300 m: a third of the way from 10 m (0.1) to 1000 m (10)
    const z = ((Math.floor(0.3 * 512) + 0.5) / 512) * 1000;
    const no3 = 0.1 + ((z - 10) / 990) * 9.9;
    // Colour scale Auto: nitrate's own, logarithmic
    expect((await levelAt(page, ids['L1-01'], 300)).value).toBeCloseTo((Math.log10(no3) + 1) / 2, 4);
    await set('geotraces_scale', 'linear');
    expect((await levelAt(page, ids['L1-01'], 300)).value).toBeCloseTo((no3 - 0.1) / 9.9, 4);
    // A station without nitrate: no colour down its column
    expect(await levelAt(page, ids['L1-02'], 250)).toEqual({ value: 0, covered: 0 });
    // The first sample (10 m, the range's low end) holds up to the surface
    const surface = await levelAt(page, ids['L1-01'], 0);
    expect(surface.covered).toBe(1);
    expect(surface.value).toBeCloseTo(0, 6);

    await set('geotraces_scale', 'log');
    expect((await levelAt(page, ids['L1-01'], 300)).value).toBeCloseTo((Math.log10(no3) + 1) / 2, 4);
    await set('geotraces_render_mode', 'nearest');
    // Nearer to 10 m than to 1000 m: the 10 m sample (the range's low end)
    expect((await levelAt(page, ids['L1-01'], 300)).value).toBeCloseTo(0, 6);

    await set('geotraces_screen_size', 30);
    const r = await page.evaluate(() =>
        projectManager
            .getAllDatasets()
            .filter((d) => d.dataSpec === 'geotraces-station')
            .map((d) => [
                d.visualization.parameter,
                d.visualization.scale,
                d.visualization.renderMode,
                d.visualization.screenSize,
            ])
    );
    expect(r).toEqual([
        ['NO3', 'log', 'nearest', 30],
        ['NO3', 'log', 'nearest', 30],
        ['NO3', 'log', 'nearest', 30],
    ]);
    // The probe and the gradient labels read the parameter's range and unit
    const meta = await page.evaluate((id) => projectManager.getDataset(id).dataMetadata, ids['L2-01']);
    expect(meta).toMatchObject({ valueRange: { min: 0.1, max: 10 }, unit: 'µmol/kg' });
});

test('on the timeline a station fills from the surface down while it was sampled, grey before', async ({ page }) => {
    const ids = await addSection(page);
    await page.evaluate((id) => projectManager.setActiveDataset(id), ids['L1-02']);
    const r = await page.evaluate(
        ({ ids, dates }) => {
            const range = { ...APP.timelinePanel.timeRange };
            const at = {};
            for (const [name, t] of Object.entries(dates)) {
                APP.timelineAnimator.setProgress((t - range.min) / (range.max - range.min));
                at[name] = Object.fromEntries(
                    Object.entries(ids).map(([k, id]) => [
                        k,
                        +APP.layers.get(id).mesh.material.uniforms.revealed.value.toFixed(3),
                    ])
                );
            }
            return { range, at };
        },
        { ids, dates: { start: T0, halfDay: T0 + 12 * HOUR, secondCast: T0 + DAY + HOUR, end: END } }
    );
    // A station selected: the timeline spans the whole section
    expect(r.range).toEqual({ min: T0, max: END });
    expect(r.at.start).toEqual({ 'L1-01': 0, 'L1-02': 0, 'L2-01': 0 });
    expect(r.at.halfDay).toEqual({ 'L1-01': 1, 'L1-02': 0, 'L2-01': 0 });
    // One cast: it fills over its own 3 h (more than 1.5 % of the 245 h timeline)
    expect(r.at.secondCast['L1-02']).toBeCloseTo(1 / 3.675, 2);
    expect(r.at.end).toEqual({ 'L1-01': 1, 'L1-02': 1, 'L2-01': 1 });
});

test('hovering a column names the station, when it was sampled and the value at the depth pointed at', async ({
    page,
}) => {
    const ids = await addSection(page);
    const r = await page.evaluate(async (ids) => {
        const { WORLD_Y_PER_METER } = await import('./src/utils/CoordinateTransforms.js');
        const yPerM = WORLD_Y_PER_METER * APP.elevationExaggerationDepth;
        const at = (k, m) => APP.layers.get(ids[k]).hoverInfo({ point: { y: -m * yPerM } });
        APP.timelineAnimator.setProgress(1);
        const sampled = at('L1-01', 480);
        APP.timelineAnimator.setProgress(0);
        const before = at('L2-01', 100);
        return { sampled, before, targets: APP.layers.get(ids['L1-01']).hoverTargets().length };
    }, ids);
    expect(r.sampled).toBe(
        [
            '<b>Station 01 · L1</b>',
            'Leg 1 · L1 · A → B',
            '15 May 2013 12:00–14:00 UTC · 43.000°N 10.000°E',
            'Temperature: <b>15.00 °C</b> at 500 m',
            'Deepest sample 1,000 m',
        ].join('<br>')
    );
    expect(r.before).toContain('<i>Not sampled yet at the date shown</i>');
    expect(r.targets).toBe(1);
});

/** Each station as drawn: its source, eye, parameter, scale, interpolation, opacity, size. */
function readStations(page) {
    return page.evaluate(async () => {
        const out = {};
        for (const ds of projectManager.getAllDatasets()) {
            if (ds.dataSpec !== 'geotraces-station') continue;
            const layer = APP.layers.get(ds.id);
            if (!(await layer?.ready) || !layer.parameter) return null;
            out[ds.name] = {
                source: ds.dataSource,
                visible: ds.visualization.visible,
                shown: layer.mesh.visible,
                parameter: layer.parameter.id,
                scale: ds.visualization.scale,
                blend: ds.visualization.renderMode,
                opacity: layer.mesh.material.uniforms.opacity.value,
                size: ds.visualization.screenSize,
            };
        }
        return out;
    });
}

test('a project file brings the stations back by reference, with their eye and settings', async ({ page }) => {
    const ids = await addSection(page);
    await page.evaluate(async (ids) => {
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const bridge = createBridgeForDataset(APP, projectManager.getDataset(ids['L1-01']));
        bridge.applyValue('geotraces_parameter', 'NO3');
        bridge.applyValue('geotraces_scale', 'log');
        bridge.applyValue('geotraces_render_mode', 'nearest');
        bridge.applyValue('geotraces_screen_size', 40);
        bridge.applyValue('geotraces_opacity', 0.6);
        projectManager.getDataset(ids['L2-01']).setVisible(false);
    }, ids);
    await expect.poll(() => parametersShown(page)).toEqual(['NO3', 'NO3', 'NO3']);
    const before = await readStations(page);
    expect(before['Station 01 · L1']).toMatchObject({ visible: true, opacity: 0.6, parameter: 'NO3', size: 40 });
    expect(before['Station 01 · L2']).toMatchObject({ visible: false, shown: false, parameter: 'NO3', size: 40 });

    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('stations', { portable: false });
    });
    const file = fs.readFileSync(await (await download).path());
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(file))['manifest.json']));
    const entries = manifest.entries.filter((e) => e.type === 'geotraces-station');
    expect(entries.map((e) => [e.name, e.source.dataSource.station, e.assets])).toEqual([
        ['Station 01 · L1', 'L1-01', undefined],
        ['Station 02 · L1', 'L1-02', undefined],
        ['Station 01 · L2', 'L2-01', undefined],
    ]);

    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'stations.prism', mimeType: 'application/zip', buffer: file });
    await expect.poll(() => readStations(page), { timeout: 60000 }).toEqual(before);
});
