/**
 * A dataset saved by where its data is (a bundle entry) gets the rest from
 * the data (H02): a MEDSEA series its extent, levels, range, unit and times;
 * converted currents their 95th percentile speed scale; S-104 files their
 * time span and IHO areas; S-111 files their forecast periods; a station
 * file its name and metadata; a REST catalogue its event count.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const json = (path) => JSON.parse(fs.readFileSync(path, 'utf-8'));
const IHO = 'data/IHO/converted/';
const S104 = ['s104_104FR00_20251201-20251205_2GGIO000_Pred', 's104_104FR00_20251205-20251209_2GGIO000_Pred'];
const S111 = ['s111_111FR00_20250601_20250604_3GHINB00_dcf2', 's111_111FR00_20250605_20250608_3GHINB00_dcf2'];
const USGS = 'https://earthquake.usgs.gov/fdsnws/event/1/query';

/** Bare entries: where each dataset's data is, nothing it holds. */
const ENTRIES = {
    medsea: {
        type: 'volume',
        name: 'MEDSEA test',
        source: {
            dataSource: {
                type: 'tiled-binary',
                path: 'data/MEDSEA/converted_daily',
                format: 'medsea-converted',
                metadata: 'medsea_temperature.json',
            },
        },
        state: { visible: false },
    },
    currents: {
        type: 'vector-field',
        name: 'Currents test',
        source: {
            dataSource: {
                type: 'grid-files',
                format: 'currents',
                files: ['data/MEDSEA/converted_daily_cur_3mo/medsea_currents.json'],
            },
        },
        state: { visible: false },
    },
    s104: {
        type: '2d-field',
        name: 'S-104 test',
        source: { dataSource: { type: 'grid-files', format: 's104', files: S104.map((f) => IHO + f + '.json') } },
        state: { visible: false },
    },
    s111: {
        type: 'vector-field',
        name: 'S-111 test',
        source: { dataSource: { type: 'grid-files', format: 's111', files: S111.map((f) => IHO + f + '.json') } },
        state: { visible: false },
    },
    station: {
        type: 'ts-water-column',
        source: {
            dataSource: { type: 'ts-station', jsonFile: 'la_spezia_wc.json', basePath: 'data/TS/converted/' },
        },
        state: { visible: false },
    },
    quakes: {
        type: 'vector-features',
        name: 'Quakes test',
        source: {
            dataSource: { type: 'remote' },
            dataMetadata: {
                colorQuantified: true,
                geoTectonicLayer: 'Quakes test',
                remoteQuery: {
                    type: 'rest-api',
                    baseUrl: USGS,
                    requests: [
                        { label: 'Shallow', params: { minmagnitude: '5' } },
                        { label: 'Deep', params: { mindepth: '70' } },
                    ],
                    mergeStrategy: 'dedupe-by-id',
                },
            },
        },
        state: { visible: false },
    },
};

/** Three quakes, one in both requests. */
function quake(id, t) {
    return {
        type: 'Feature',
        id,
        properties: { mag: 5.5, time: t },
        geometry: { type: 'Point', coordinates: [20 + t / 1e12, 38, 10] },
    };
}

test('a dataset saved by where its data is takes the rest from the data', async ({ page }) => {
    await page.route(`${USGS}*`, (route) => {
        const deep = route.request().url().includes('mindepth');
        const features = deep ? [quake('b', 2e12), quake('c', 3e12)] : [quake('a', 1e12), quake('b', 2e12)];
        route.fulfill({ contentType: 'application/json', body: JSON.stringify({ features }) });
    });
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });

    const got = await page.evaluate(async (entries) => {
        const { restoreEntry } = await import('./src/project/DatasetEntries.js');
        const host = { projectManager, layers: APP.layers, bridgeFor: () => ({ applyValue() {} }) };
        const out = {};
        for (const [key, entry] of Object.entries(entries)) {
            const ds = restoreEntry(entry, host);
            const layer = APP.layers.get(ds.id);
            const ready = await layer.ready;
            out[key] = {
                ready,
                timed: typeof layer.setProgress === 'function',
                name: ds.name,
                md: JSON.parse(JSON.stringify(ds.dataMetadata)),
                s111: JSON.parse(JSON.stringify(ds.s111Metadata)),
                field: JSON.parse(JSON.stringify(ds.fieldMetadata)),
                ts: { station: ds.tsMetadata.station?.name, periods: ds.tsMetadata.periodCount },
            };
        }
        return out;
    }, ENTRIES);

    // MEDSEA: its description file
    const med = json('data/MEDSEA/converted_daily/medsea_temperature.json');
    const gb = med.geoBounds;
    expect(got.medsea.ready).toBe(true);
    expect(got.medsea.timed).toBe(true);
    expect(got.medsea.md).toMatchObject({
        dimensions: { x: med.grid.nx, y: med.grid.ny, z: med.grid.nz },
        bounds: { lon: [gb.lonMin, gb.lonMax], lat: [gb.latMin, gb.latMax], depth: [100, -Math.round(gb.depthMax)] },
        depthLevels: med.depthLevels,
        valueRange: med.valueRange,
        unit: 'degC',
        timeRange: { min: med.frames[0].timeMs, max: med.frames[med.frames.length - 1].timeMs },
        description: 'CMEMS MEDSEA_MULTIYEAR_PHY_006_004 Sea Water Potential Temperature (2024-01-01 to 2025-12-31)',
    });

    // Converted currents: coloured up to their 95th percentile speed
    const cur = json('data/MEDSEA/converted_daily_cur_3mo/medsea_currents.json');
    expect(got.currents.ready).toBe(true);
    expect(got.currents.s111.speedScale).toBe(+cur.speed.p95.toFixed(2));
    expect(got.currents.md.description).toBe(
        `${cur.grid.nDepth} depths, ${cur.time.steps} frames, ${cur.grid.nLon}×${cur.grid.nLat} grid`
    );

    // S-104: the files' time span, areas and periods from their names
    const metas = S104.map((f) => json(IHO + f + '.json'));
    const utc = (t) => Date.parse(t.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));
    expect(got.s104.ready).toBe(true);
    expect(got.s104.timed).toBe(true);
    expect(got.s104.field.timeRange).toEqual({
        min: Math.min(...metas.map((m) => utc(m.time.first))),
        max: Math.max(...metas.map((m) => utc(m.time.last))),
    });
    expect(got.s104.field.tiles.map((t) => [t.name, t.group])).toEqual([
        ['2GGIO000', 'Dec 1-5'],
        ['2GGIO000', 'Dec 5-9'],
    ]);

    // S-111: forecast periods from the files' own times, producer from the IHO file names
    expect(got.s111.ready).toBe(true);
    const periods = got.s111.s111.hierarchy?.s111?.periods || {};
    expect(Object.fromEntries(Object.entries(periods).map(([k, p]) => [k, p.layers.map((l) => l.name)]))).toEqual({
        '2025-06-01_2025-06-04': [S111[0]],
        '2025-06-05_2025-06-08': [S111[1]],
    });
    expect(got.s111.s111).toMatchObject({ year: '2025', org: 'SHOM', layerCount: 2 });

    // A station named by its file alone
    const st = json('data/TS/converted/la_spezia_wc.json');
    expect(got.station.ready).toBe(true);
    expect(got.station.name).toBe(st.station.name);
    expect(got.station.md).toMatchObject({ group: st.group, country: st.country, unit: st.temperature.unit });
    expect(got.station.ts).toEqual({ station: st.station.name, periods: st.periods.length });

    // A REST catalogue: its event count and requests
    expect(got.quakes.ready).toBe(true);
    expect(got.quakes.md.description).toBe('3 events: Shallow + Deep');
});
