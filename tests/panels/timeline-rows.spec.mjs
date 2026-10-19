/**
 * The timeline's rows in the app (src/app/Timeline.js, step 5 piece 4a): the
 * selected dataset's type shows its rows under the timeline's header and
 * hides the others' — a vector field its display, tracks their Arrows &
 * Trails, earthquakes their Shockwaves — and each row acts on that dataset;
 * the Shockwaves row's state goes into the project file. A spin-off's
 * manifest makes the timeline hidden, docked at the bottom, playing the
 * manifest's duration.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { TRACK_DATASETS } from '../helpers/track-fixtures.mjs';

test.setTimeout(180000);

const ROWS = [
    's111-trail-slider',
    's111-particle-toggle',
    's111-smoke-toggle',
    's111-physics-toggles',
    'tracking-arrow-toggle',
    'quake-shockwave-toggle',
];

const bundleEntry = (key, name) =>
    JSON.parse(fs.readFileSync(new URL(`../../data/bundles/${key}.json`, import.meta.url))).entries.find(
        (e) => e.name === name
    );

/** A spin-off's boot: the coastline overview as its own entry, playing 30 s */
const SPINOFF_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Probe spin-off',
            entries: [{ ...bundleEntry('coastlines', 'Coastlines'), id: 'probe-coast' }],
            select: 'probe-coast',
            spinoff: { timeline: { duration: 30 } },
        },
    },
};

const boot = async (page, selected) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        (id) =>
            typeof APP !== 'undefined' &&
            !!APP.datasetEventRouter &&
            (!id || projectManager.activeDatasetId === id) &&
            !document.querySelector('.prism-splash'),
        selected,
        { timeout: 120000 }
    );
};

/** The rows shown, by id */
const shown = (page) =>
    page.evaluate((ids) => ids.filter((id) => document.getElementById(id)?.style.display === 'flex'), ROWS);

test('a vector field shows its display rows and tracks their Arrows & Trails, each acting on its dataset', async ({
    page,
}) => {
    await boot(page, null);

    // A vector field: its display rows
    const field = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const { s111Dataset } = await import('./src/modules/iho/s111.js');
        const name = 's111_111FR00_20250601_20250604_A1_dcf2';
        const grids = [
            {
                name,
                meta: {
                    grid: { nLon: 2, nLat: 2 },
                    time: { steps: 2, first: '20250601T000000Z', last: '20250601T010000Z', intervalSeconds: 3600 },
                    bounds: { west: -4, east: -3, south: 48, north: 49 },
                    speed: { max: 1 },
                    noDataValue: -9999,
                },
                speed: new Float32Array(8).fill(0.5),
                direction: new Float32Array(8).fill(90),
            },
        ];
        const ds = new Dataset(
            s111Dataset(grids, {
                name: 'Probe currents',
                dataSource: { type: 'file', format: 's111', files: [name] },
                localData: { grids },
                visible: true,
            })
        );
        const layer = APP.layers.create(ds);
        await layer.ready;
        projectManager.addDataset(ds);
        projectManager.setActiveDataset(ds.id);
        return ds.id;
    });
    expect(await shown(page)).toEqual(ROWS.slice(0, 4));
    const display = await page.evaluate((id) => {
        const slide = (sel, value) => {
            const el = document.querySelector(sel);
            el.value = value;
            el.dispatchEvent(new Event('input'));
        };
        slide('#s111-trail-slider .arrow-size-slider', 25);
        // Particles on, then off before a frame draws (the flow is too slow to run under SwiftShader)
        const particles = document.querySelector('#s111-particle-toggle .particle-cb');
        particles.click();
        const flowOn = APP.layers.get(id).display.flow;
        particles.click();
        // Show Vectors off: the Arrow Size row follows the vectors
        document.querySelector('#s111-physics-toggles .arrows-cb').click();
        const d = APP.layers.get(id).display;
        return { arrowScale: d.arrowScale, flowOn, flow: d.flow, arrows: d.arrows };
    }, field);
    expect(display).toEqual({ arrowScale: 2.5, flowOn: 'particles', flow: 'none', arrows: false });
    expect(await shown(page)).toEqual(ROWS.slice(1, 4));

    // Tracks: their Arrows & Trails, the vector field's rows hidden
    const tracks = await page.evaluate(async (options) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const ds = new Dataset(structuredClone(options));
        const layer = APP.layers.create(ds);
        await layer.ready;
        projectManager.addDataset(ds);
        projectManager.setActiveDataset(ds.id);
        return ds.id;
    }, TRACK_DATASETS.tracks.b);
    expect(await shown(page)).toEqual(['tracking-arrow-toggle']);
    const arrows = await page.evaluate((id) => {
        document.querySelector('#tracking-arrow-toggle .arrow-cb').click();
        return {
            arrowMode: APP.layers.get(id).renderer.getArrowSettings().arrowMode,
            sliders: document.querySelector('#tracking-arrow-toggle .arrow-sliders').style.display,
        };
    }, tracks);
    expect(arrows).toEqual({ arrowMode: true, sliders: 'flex' });

    // The vector field again: its rows show its own settings
    const again = await page.evaluate((id) => {
        projectManager.setActiveDataset(id);
        return {
            arrowSize: document.querySelector('#s111-trail-slider .arrow-size-val').textContent,
            vectors: document.querySelector('#s111-physics-toggles .arrows-cb').checked,
        };
    }, field);
    expect(again).toEqual({ arrowSize: '2.5x', vectors: false });
    expect(await shown(page)).toEqual(ROWS.slice(1, 4));
});

test('earthquakes show their Shockwaves row; its state goes into the project file', async ({ page }) => {
    await boot(page, null);
    await page.evaluate(async () => {
        const { Dataset, DataSpec } = await import('./src/project/Dataset.js');
        const ds = new Dataset({
            name: 'Probe quakes',
            dataSpec: DataSpec.GEO_TECTONIC,
            dataMetadata: { geoTectonicLayer: 'USGS_Global_Earthquakes', colorQuantified: true },
        });
        ds._geoJsonFeatures = [
            {
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [20, 40, 10] },
                properties: { mag: 6, time: 0 },
            },
        ];
        const layer = APP.layers.create(ds);
        await layer.ready;
        projectManager.addDataset(ds);
        projectManager.setActiveDataset(ds.id);
    });
    expect(await shown(page)).toEqual(['quake-shockwave-toggle']);
    const quakes = await page.evaluate(async () => {
        const { shockwaveSettingsOf } = await import('./src/modules/seismology/index.js');
        document.querySelector('#quake-shockwave-toggle .shockwave-cb').click();
        document.querySelector('#quake-shockwave-toggle input[name="quake-mode"][value="1"]').click();
        return {
            enabled: shockwaveSettingsOf(APP).enabled,
            saved: projectManager.serialize().extensions?.timelineState,
        };
    });
    expect(quakes).toEqual({
        enabled: false,
        saved: { shockwavesEnabled: false, shockwaveMode: 1, rippleRadius: 50 },
    });
});

test("a spin-off's manifest: the timeline made hidden, docked at the bottom, playing its duration", async ({
    page,
}) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: SPINOFF_BOOT }));
    await boot(page, 'probe-coast');
    const r = await page.evaluate(() => ({
        shown: APP.timelinePanel.visible,
        edge: APP.dockManager.panels.get('timeline-panel')?.edge ?? null,
        durations: [APP.timelinePanel.duration, APP.timelineAnimator.duration],
    }));
    expect(r).toEqual({ shown: false, edge: 'bottom', durations: [30, 30] });
});
