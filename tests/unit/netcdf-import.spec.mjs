/**
 * NetCDF import (src/data/import/netcdfImport.js) on the files of
 * tests/fixtures/netcdf: a row per data variable — a volume with depth
 * levels in metres, else a 2-D field — read at the step a frame budget
 * allows; a global grid on 0–360° turned to −180..180; a window across
 * 180°, pressure levels and grids without latitude/longitude refused with
 * their reason; datasets placed by cell edges, levels top first, values
 * unpacked (NaN where filled), a volume's as texels over its range.
 * Subset… (subsetRow, NetcdfSubsetDialog): an area, levels and times read
 * the nodes nearest their edges, at a step that follows the budget; an area
 * across Greenwich on 0–360 read in two pieces.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT = '../../src/data/import/netcdfImport.js';
const DIALOG = '../../src/ui/components/NetcdfSubsetDialog.js';
const TEXEL_MIN = 0.001;
const DAY = 86400000;

// The NetCDF-3 files and their NetCDF-4 twins (nc4/) import alike
for (const { format, dir } of [
    { format: 'NetCDF-3', dir: '' },
    { format: 'NetCDF-4', dir: 'nc4/' },
]) {
    test.describe(`NetCDF import: ${format} files`, () => {
        test.beforeEach(async ({ page }) => {
            await page.goto(`${APP_BASE}/tests/unit/harness.html`);
            // fixture(name): a test file of tests/fixtures/netcdf (of nc4/ for NetCDF-4) as a Blob
            await page.evaluate((dir) => {
                window.fixture = async (name) => (await fetch(`../fixtures/netcdf/${dir}${name}`)).blob();
            }, dir);
        });

        test('a row per data variable: a volume, a packed and a plain 2-D field; no coordinate rows', async ({
            page,
        }) => {
            const rows = await page.evaluate(async (url) => {
                const { netcdfRows } = await import(url);
                const { rows } = await netcdfRows(await fixture('grid_classic.nc'));
                return rows.map((r) => [r.variable, r.kind, r.description]);
            }, IMPORT);
            expect(rows).toEqual([
                ['temp', 'volume', 'Sea water temperature (degC) · 7 × 5 × 4 levels · 3 times · ≈ 2 KB'],
                ['sst', 'field', 'sst (degC) · 7 × 5 · 3 times · ≈ 1 KB'],
                ['mask', 'field', 'mask · 7 × 5 · ≈ 1 KB'],
            ]);
        });

        test('a frame over the budget is read at a step: every Nth value along latitude and longitude', async ({
            page,
        }) => {
            const r = await page.evaluate(async (url) => {
                const { netcdfRows, netcdfDataset } = await import(url);
                // 4 levels × 4 B: 7 × 5 cells need 560 B; 1 value in 3 → 3 × 2 cells, 96 B
                const { nc, rows } = await netcdfRows(await fixture('grid_classic.nc'), 100);
                const temp = rows[0];
                const ds = await netcdfDataset(nc, temp, 'grid_classic.nc');
                return {
                    description: temp.description,
                    dimensions: ds.dataMetadata.dimensions,
                    bounds: ds.dataMetadata.bounds,
                    step: ds.dataSource.step,
                };
            }, IMPORT);
            expect(r.description).toBe(
                'Sea water temperature (degC) · 3 × 2 × 4 levels · 3 times · 1 value in 3 · ≈ 1 KB'
            );
            expect(r.dimensions).toEqual({ x: 3, y: 2, z: 4 });
            // Longitudes -6, -3, 0 and latitudes 30, 33: cells 3° wide
            expect(r.bounds).toEqual({ lon: [-7.5, 1.5], lat: [28.5, 34.5], depth: [0, -200] });
            expect(r.step).toBe(3);
        });

        test('axes: a global grid on 0–360 placed; across 180°, pressure levels, no lat/lon refused', async ({
            page,
        }) => {
            const rows = await page.evaluate(async (url) => {
                const { netcdfRows } = await import(url);
                const { rows } = await netcdfRows(await fixture('axes_cases.nc'));
                return rows.map((r) => [r.variable, r.kind, r.kind ? r.description : r.reason]);
            }, IMPORT);
            expect(rows).toEqual([
                ['glob', 'field', 'glob · 4 × 2 · ≈ 1 KB'],
                ['pacific', null, 'crosses 180° (the date line): not placed in one piece yet'],
                ['upper', null, 'levels are pressure (hPa), not metres'],
                ['table', null, 'no latitude/longitude axes'],
                ['stamped', 'field', 'stamped · 4 × 2 · time without units: its first step · ≈ 1 KB'],
            ]);
        });

        test('a volume: cell-edge bounds, levels top first in metres, texels over its range, frames in time', async ({
            page,
        }) => {
            const r = await page.evaluate(async (url) => {
                const { netcdfRows, netcdfDataset } = await import(url);
                const { nc, rows } = await netcdfRows(await fixture('grid_classic.nc'));
                const ds = await netcdfDataset(nc, rows[0], 'grid_classic.nc');
                const frames = ds.localData.frames;
                return {
                    name: ds.name,
                    dataSpec: ds.dataSpec,
                    dataSource: ds.dataSource,
                    meta: ds.dataMetadata,
                    thresholdMin: ds.visualization.thresholdMin,
                    times: frames.map((f) => f.timeMs),
                    sizes: frames.map((f) => f.data.length),
                    // Texel order: levels top first, rows north first, columns west first
                    northWestTop: frames[0].data[0],
                    filled: frames[1].data[2 * 35 + 1 * 7 + 4],
                    southEastBottom: frames[2].data[3 * 35 + 4 * 7 + 6],
                };
            }, IMPORT);
            expect(r.name).toBe('grid_classic — Sea water temperature');
            expect(r.dataSpec).toBe('volume');
            expect(r.dataSource).toEqual({
                type: 'file',
                format: 'netcdf',
                path: 'grid_classic.nc',
                variable: 'temp',
                step: 1,
            });
            expect(r.meta).toMatchObject({
                dimensions: { x: 7, y: 5, z: 4 },
                bounds: { lon: [-6.5, 0.5], lat: [29.5, 34.5], depth: [0, -200] },
                depthLevels: [0, 10, 50, 200],
                // The fill cell (-999) is no value
                actualRange: { min: 0, max: 2346 },
                valueRange: { min: 0, max: 2346 },
                unit: 'degC',
                group: 'Imported NetCDF',
                groupIcon: 'globe',
            });
            const t0 = Date.UTC(2020, 0, 1);
            expect(r.meta.timeRange).toEqual({ min: t0, max: t0 + 31 * DAY });
            expect(r.times).toEqual([t0, t0 + 1.5 * DAY, t0 + 31 * DAY]);
            expect(r.sizes).toEqual([140, 140, 140]);
            expect(r.thresholdMin).toBe(TEXEL_MIN);
            const texel = (v) => TEXEL_MIN + ((1 - TEXEL_MIN) * v) / 2346;
            // Level 0, latitude 34 (row 4 in the file), longitude -6: 0 + 0 + 40 + 0
            expect(r.northWestTop).toBeCloseTo(texel(40), 6);
            // Frame 1, level 2, latitude 33, longitude -2: the fill cell
            expect(r.filled).toBe(0);
            // Frame 2, level 3, latitude 30, longitude 0: 2000 + 300 + 0 + 6
            expect(r.southEastBottom).toBeCloseTo(texel(2306), 6);
        });

        test('2-D fields: unpacked values (NaN where filled), rows south first, east of 180° moved west', async ({
            page,
        }) => {
            const r = await page.evaluate(async (url) => {
                const { netcdfRows, netcdfDataset } = await import(url);
                const field = async (file, variable) => {
                    const { nc, rows } = await netcdfRows(await fixture(file));
                    const ds = await netcdfDataset(
                        nc,
                        rows.find((row) => row.variable === variable),
                        file
                    );
                    const tile = ds.localData.tiles[0];
                    return {
                        dataSpec: ds.dataSpec,
                        bounds: ds.dataMetadata.bounds,
                        relief: ds.fieldMetadata.relief,
                        timeRange: ds.fieldMetadata.timeRange,
                        meta: tile.meta,
                        data: Array.from(tile.data, (v) => (Number.isNaN(v) ? null : Math.round(v * 1000) / 1000)),
                    };
                };
                return {
                    sst: await field('grid_classic.nc', 'sst'),
                    elevation: await field('grid_offset64.nc', 'elevation'),
                    glob: await field('axes_cases.nc', 'glob'),
                };
            }, IMPORT);

            // sst: raw t*100 + y*10 + x as × 0.01 + 20; the fill at t=2, y=0, x=0; latitudes already south first
            const t0 = Date.UTC(2020, 0, 1);
            expect(r.sst).toMatchObject({
                dataSpec: '2d-field',
                bounds: { lon: [-6.5, 0.5], lat: [29.5, 34.5] },
                relief: 'flat',
                timeRange: { min: t0, max: t0 + 31 * DAY },
                meta: { grid: { nLon: 7, nLat: 5 }, time: { steps: 3, times: [t0, t0 + 1.5 * DAY, t0 + 31 * DAY] } },
            });
            const sst = (t, y, x) => r.sst.data[t * 35 + y * 7 + x];
            expect([sst(0, 0, 0), sst(1, 2, 3), sst(2, 4, 6)]).toEqual([20, 21.23, 22.46]);
            expect(sst(2, 0, 0)).toBeNull();

            // elevation: latitudes 44..41 (north first in the file), longitudes 350..358
            expect(r.elevation).toMatchObject({
                bounds: { lon: [-11, -1], lat: [40.5, 44.5] },
                relief: 'height',
                timeRange: null,
                meta: { grid: { nLon: 5, nLat: 4 }, bounds: { west: -11, east: -1, south: 40.5, north: 44.5 } },
            });
            expect(r.elevation.data.slice(0, 5)).toEqual([-300, -301, -302, -303, -304]);
            expect(r.elevation.data.slice(15)).toEqual([0, -1, -2, -3, -4]);

            // glob: longitudes 45, 135, 225, 315 → -135, -45, 45, 135 (columns 2, 3, 0, 1)
            expect(r.glob.bounds).toEqual({ lon: [-180, 180], lat: [-90, 90] });
            expect(r.glob.data).toEqual([2, 3, 0, 1, 12, 13, 10, 11]);
        });

        test('Subset…: an area, levels and times read the nodes nearest their edges; none: the whole grid', async ({
            page,
        }) => {
            const r = await page.evaluate(async (url) => {
                const { netcdfRows, netcdfDataset, subsetRow } = await import(url);
                const { nc, rows } = await netcdfRows(await fixture('grid_classic.nc'));
                const temp = rows[0];
                const t0 = Date.UTC(2020, 0, 1);
                const sub = subsetRow(temp, {
                    // Nearest nodes: longitudes -4 and -2, latitudes 31 and 32
                    area: { west: -4.2, east: -1.9, south: 30.6, north: 32.4 },
                    levels: [10, 50],
                    times: [t0 + 1.5 * 86400000, t0 + 31 * 86400000],
                });
                const ds = await netcdfDataset(nc, sub, 'grid_classic.nc');
                const frames = ds.localData.frames;
                return {
                    whole: [subsetRow(temp).description, subsetRow(sub, {}).description, temp.description],
                    single: subsetRow(temp, { levels: [50, 50], times: [t0, t0] }).description,
                    description: sub.description,
                    choice: sub.choice,
                    meta: ds.dataMetadata,
                    times: frames.map((f) => f.timeMs),
                    sizes: frames.map((f) => f.data.length),
                    northWestTop: frames[0].data[0],
                    southEastBottom: frames[1].data[1 * 6 + 1 * 3 + 2],
                };
            }, IMPORT);
            const t0 = Date.UTC(2020, 0, 1);
            const whole = 'Sea water temperature (degC) · 7 × 5 × 4 levels · 3 times · ≈ 2 KB';
            expect(r.whole).toEqual([whole, whole, whole]);
            expect(r.single).toBe(
                'Sea water temperature (degC) · 7 × 5 × 1 level · 50 m · 1 time · 2020-01-01 00:00 · ≈ 1 KB'
            );
            expect(r.description).toBe(
                'Sea water temperature (degC) · 3 × 2 × 2 levels · 31°N–32°N 4°W–2°W · 10–50 m · 2 times · ' +
                    '2020-01-02 12:00 → 2020-02-01 00:00 · ≈ 1 KB'
            );
            expect(r.choice).toEqual({
                area: { west: -4, east: -2, south: 31, north: 32 },
                levels: [10, 50],
                times: [t0 + 1.5 * DAY, t0 + 31 * DAY],
                step: null,
            });
            expect(r.meta).toMatchObject({
                dimensions: { x: 3, y: 2, z: 2 },
                bounds: { lon: [-4.5, -1.5], lat: [30.5, 32.5], depth: [-10, -50] },
                depthLevels: [10, 50],
                actualRange: { min: 1112, max: 2224 },
                timeRange: { min: t0 + 1.5 * DAY, max: t0 + 31 * DAY },
            });
            expect(r.times).toEqual([t0 + 1.5 * DAY, t0 + 31 * DAY]);
            expect(r.sizes).toEqual([12, 12]);
            const texel = (v) => TEXEL_MIN + ((1 - TEXEL_MIN) * (v - 1112)) / (2224 - 1112);
            // Time 1, level 10 m, latitude 32, longitude -4: 1000 + 100 + 20 + 2
            expect(r.northWestTop).toBeCloseTo(texel(1122), 6);
            // Time 2, level 50 m, latitude 31, longitude -2: 2000 + 200 + 10 + 4
            expect(r.southEastBottom).toBeCloseTo(texel(2214), 6);
        });

        test('Subset…: the step follows the budget, the finest that fits unless a coarser one is picked', async ({
            page,
        }) => {
            const steps = await page.evaluate(async (url) => {
                const { netcdfRows, subsetRow } = await import(url);
                // 4 levels × 4 B within 100 B: the whole 7 × 5 grid at 1 value in 3
                const { rows } = await netcdfRows(await fixture('grid_classic.nc'), 100);
                const temp = rows[0];
                // 3 × 2 nodes × 4 levels × 4 B = 96 B: every value
                const small = { area: { west: -6, east: -4, south: 30, north: 31 } };
                const step = (choice) => [subsetRow(temp, choice).step, subsetRow(temp, choice).finest];
                return {
                    whole: step({}),
                    small: step(small),
                    smallAt2: step({ ...small, step: 2 }),
                    wholeAt1: step({ step: 1 }),
                    wholeAt4: step({ step: 4 }),
                };
            }, IMPORT);
            expect(steps).toEqual({
                whole: [3, 3],
                small: [1, 1],
                smallAt2: [2, 1],
                wholeAt1: [3, 3],
                wholeAt4: [4, 3],
            });
        });

        test('Subset…: an area across Greenwich on a 0–360 grid is read in its two pieces', async ({ page }) => {
            const r = await page.evaluate(async (url) => {
                const { netcdfRows, netcdfDataset, subsetRow } = await import(url);
                const { nc, rows } = await netcdfRows(await fixture('axes_cases.nc'));
                const glob = rows.find((row) => row.variable === 'glob');
                const sub = subsetRow(glob, { area: { west: -50, east: 50 } });
                const ds = await netcdfDataset(nc, sub, 'axes_cases.nc');
                return {
                    description: sub.description,
                    runs: sub.plan.runs,
                    lons: sub.plan.lons,
                    bounds: ds.dataMetadata.bounds,
                    data: Array.from(ds.localData.tiles[0].data),
                };
            }, IMPORT);
            // Longitudes 315 and 45 (columns 3 and 0) as -45 and 45; values y*10 + x
            expect(r.description).toBe('glob · 2 × 2 · 45°S–45°N 45°W–45°E · ≈ 1 KB');
            expect(r.runs).toEqual([
                { start: 0, count: 1 },
                { start: 3, count: 1 },
            ]);
            expect(r.lons).toEqual([-45, 45]);
            expect(r.bounds).toEqual({ lon: [-90, 90], lat: [-90, 90] });
            expect(r.data).toEqual([3, 0, 13, 10]);
        });
    });
}

test.describe('NetCDF import: the Subset… dialog', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
        await page.evaluate(() => {
            window.fixture = async (name) => (await fetch(`../fixtures/netcdf/${name}`)).blob();
        });
    });

    test('fields at the nodes read, "Use the view", the step following the budget; Apply gives the choice', async ({
        page,
    }) => {
        const r = await page.evaluate(
            async ([url, dialogUrl]) => {
                const { netcdfRows, subsetRow } = await import(url);
                const { NetcdfSubsetDialog } = await import(dialogUrl);
                // Within 100 B a frame of the whole 7 × 5 × 4 grid reads 1 value in 3
                const { rows } = await netcdfRows(await fixture('grid_classic.nc'), 100);
                let view = { west: 10, east: 20, south: 10, north: 20 }; // outside the file
                const open = (row) => NetcdfSubsetDialog.show({ fileName: 'grid_classic.nc', row, view: () => view });
                const box = () => document.querySelector('.prism-dialog-content');
                const field = (name) => box().querySelector(`[name="${name}"]`);
                const button = (text) => [...box().querySelectorAll('button')].find((b) => b.textContent === text);
                const set = (name, value) => {
                    field(name).value = String(value);
                    field(name).dispatchEvent(new Event('change'));
                };
                const state = () => ({
                    area: ['south', 'north', 'west', 'east'].map((name) => field(name).value),
                    levels: ['top', 'bottom'].map((name) => field(name).selectedOptions[0].textContent),
                    times: ['from', 'to'].map((name) => field(name).value),
                    step: [field('step').value, field('step').nextElementSibling.textContent],
                    size: [...box().querySelector('.prism-subset-size').children].map((line) => line.textContent),
                    note: button('Use the view').parentElement.lastElementChild.textContent,
                });

                const shown = open(rows[0]);
                const states = [state()];
                button('Use the view').click();
                states.push(state());
                view = { west: -4.4, east: -1.6, south: 30.8, north: 40 };
                button('Use the view').click();
                states.push(state());
                set('top', 1); // 10 m
                set('bottom', 2); // 50 m
                states.push(state());
                set('step', 2);
                set('from', 1);
                states.push(state());
                button('Apply').click();
                const choice = await shown;
                const closed = !document.querySelector('.prism-dialog-overlay');

                // Reopened on the subset: its fields; Reset: the whole grid; Escape: nothing chosen
                const again = open(subsetRow(rows[0], choice));
                const reopened = state();
                button('Reset').click();
                const reset = state();
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
                return { states, choice, closed, reopened, reset, escaped: await again };
            },
            [IMPORT, DIALOG]
        );
        const size = (grid, frame, all) => [grid, `a frame ${frame} of 1 KB · ≈ ${all} in all`];
        const whole = {
            area: ['30', '34', '-6', '0'],
            levels: ['0 m', '200 m'],
            times: ['0', '2'],
            step: ['3', 'finest that fits'],
            size: size('3 × 2 × 4 levels · 3 times', '1 KB', '1 KB'),
            note: '',
        };
        expect(r.states[0]).toEqual(whole);
        expect(r.states[1]).toEqual({ ...whole, note: 'the view lies outside the file' });
        // The view within the file, at its nearest nodes: 3 × 4 nodes × 4 levels need 1 value in 2
        expect(r.states[2]).toEqual({
            ...whole,
            area: ['31', '34', '-4', '-2'],
            step: ['2', 'finest that fits'],
            size: size('2 × 2 × 4 levels · 3 times', '1 KB', '1 KB'),
        });
        // 2 levels: every value fits, and the step follows
        expect(r.states[3]).toEqual({
            ...whole,
            area: ['31', '34', '-4', '-2'],
            levels: ['10 m', '50 m'],
            step: ['1', 'finest that fits'],
            size: size('3 × 4 × 2 levels · 3 times', '1 KB', '1 KB'),
        });
        // A coarser step picked stays
        expect(r.states[4]).toEqual({
            ...whole,
            area: ['31', '34', '-4', '-2'],
            levels: ['10 m', '50 m'],
            times: ['1', '2'],
            step: ['2', 'finest that fits: 1'],
            size: size('2 × 2 × 2 levels · 2 times', '1 KB', '1 KB'),
        });
        const t0 = Date.UTC(2020, 0, 1);
        expect(r.choice).toEqual({
            area: { west: -4, east: -2, south: 31, north: 34 },
            levels: [10, 50],
            times: [t0 + 1.5 * DAY, t0 + 31 * DAY],
            step: 2,
        });
        expect(r.closed).toBe(true);
        expect(r.reopened).toEqual(r.states[4]);
        expect(r.reset).toEqual(whole);
        expect(r.escaped).toBeNull();
    });
});

test.describe('NetCDF import: NetCDF-4 only', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
        await page.evaluate(() => {
            window.fixture = async (name) => (await fetch(`../fixtures/netcdf/nc4/${name}`)).blob();
        });
    });

    test('rows: a group variable by its path, int64 counts, a field per codec, SZ3 refused by name', async ({
        page,
    }) => {
        const r = await page.evaluate(async (url) => {
            const { netcdfRows, netcdfDataset } = await import(url);
            const describe = (rows) =>
                rows.map((row) => [row.variable, row.kind, row.kind ? row.description : row.reason]);
            const features = await netcdfRows(await fixture('features.nc'));
            const codecs = await netcdfRows(await fixture('codecs.nc'));
            const zstd = await netcdfDataset(
                codecs.nc,
                codecs.rows.find((row) => row.variable === 'z_zstd'),
                'codecs.nc'
            );
            const tile = zstd.localData.tiles[0];
            return {
                features: describe(features.rows),
                codecs: describe(codecs.rows),
                zstd: { bounds: zstd.dataMetadata.bounds, picked: [0, 29, 30, 599].map((i) => tile.data[i]) },
            };
        }, IMPORT);
        expect(r.features).toEqual([
            ['be', 'field', 'be · 4 × 3 · ≈ 1 KB'],
            ['count', 'field', 'count · 4 × 3 · 2 times · ≈ 1 KB'],
            ['band', null, 'no latitude/longitude axes'],
            ['forecast/wind', 'field', 'Wind speed (m s-1) · 4 × 3 · first of 2 forecast/step · ≈ 1 KB'],
        ]);
        const field = (codec) => [`z_${codec}`, 'field', `z_${codec} · 30 × 20 · ≈ 2 KB`];
        expect(r.codecs).toEqual([
            ...['gzip', 'lzf', 'zstd', 'bzip2', 'blosc', 'blosc2', 'lz4', 'bitshuffle', 'zfp'].map(field),
            ['z_sz3', null, 'compressed with SZ3 (HDF5 filter 32024): not read'],
        ]);
        // y*100 + x; latitudes 30..39.5 already south first, longitudes 0..14.5, cells 0.5° wide
        expect(r.zstd).toEqual({ bounds: { lon: [-0.25, 14.75], lat: [29.75, 39.75] }, picked: [0, 29, 100, 1929] });
    });
});
