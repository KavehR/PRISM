/**
 * Subset… of GeoTIFF rows (geotiffImport.js subsetGeotiff, GeotiffSubsetDialog;
 * Kaveh: a dialog of its own, [4/8]; lat/lon boxes + "Use the view", a list
 * of the file's copies + a step box, a choice the row's own): a degrees row
 * reads the nodes nearest the area's edges, from the copy picked or the
 * finest whose part there fits the budget, at a step never finer than the
 * finest that fits; a redrawn row reads only the source cells covering the
 * area and redraws them over it.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT = '../../src/data/import/geotiffImport.js';
const DIALOG = '../../src/ui/components/GeotiffSubsetDialog.js';

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    await page.evaluate(() => {
        window.rowsOf = async (name, budget) => {
            const { geotiffRows } = await import('../../src/data/import/geotiffImport.js');
            const file = new File([await (await fetch(`../fixtures/geotiff/${name}.tif`)).blob()], `${name}.tif`);
            return geotiffRows(file, budget);
        };
    });
});

test('a degrees row: the nodes nearest the area, the copy picked or the finest that fits, the step', async ({
    page,
}) => {
    const r = await page.evaluate(async (url) => {
        const { subsetGeotiff, geotiffDataset } = await import(url);
        const brief = (row) => [row.description, row.copy.index, row.step, row.finest];
        const lonlat = await window.rowsOf('lonlat');
        const sub = subsetGeotiff(lonlat.rows[0], { area: { west: 11.2, east: 13.8, south: 41.2, north: 43.8 } });
        const ds = await geotiffDataset(lonlat.reader, sub, 'lonlat.tif');
        const { meta, data } = ds.localData.tiles[0];
        // overviews.tif under 4 KB: the whole fits only as its 1:8 overview
        const { rows } = await window.rowsOf('overviews', 4096);
        return {
            area: [...brief(sub), sub.area, sub.choice],
            read: { grid: meta.grid, bounds: meta.bounds, values: Array.from(data, (v) => (v === v ? v : 'NaN')) },
            auto: [...brief(rows[0]), rows[0].choice],
            full: brief(subsetGeotiff(rows[0], { ...rows[0].choice, copy: 0 })),
            picked: brief(subsetGeotiff(rows[0], { copy: 1 })),
            coarser: brief(subsetGeotiff(rows[0], { copy: 1, step: 5 })),
            finer: brief(subsetGeotiff(rows[0], { copy: 1, step: 2 })),
            part: brief(subsetGeotiff(rows[0], { area: { west: 5, east: 10, south: 2, north: 6 } })),
        };
    }, IMPORT);
    // Read: the nodes found; kept: the area asked for
    expect(r.area).toEqual([
        'sst (degC) · 3 × 3 · 41.5°N–43.5°N 11.5°E–13.5°E · ≈ 1 KB',
        0,
        1,
        1,
        { west: 11.5, east: 13.5, south: 41.5, north: 43.5 },
        { area: { west: 11.2, east: 13.8, south: 41.2, north: 43.8 }, copy: null, step: null },
    ]);
    // Rows south first: file rows 3, 2, 1 at columns 1–3 (no data at row 2, column 3)
    expect(r.read).toEqual({
        grid: { nLon: 3, nLat: 3 },
        bounds: { west: 11, east: 14, south: 41, north: 44 },
        values: [31, 32, 33, 21, 22, 'NaN', 11, 12, 13],
    });
    expect(r.auto).toEqual([
        "band 1 · 32 × 16 · the file's overview 1:8 · ≈ 2 KB",
        3,
        1,
        1,
        { area: null, copy: null, step: null },
    ]);
    // The full data picked on the whole file: all of it (not the 1:8 overview's nodes), 1 value in 6
    expect(r.full).toEqual(['band 1 · 43 × 22 · 1 value in 6 · ≈ 4 KB', 0, 6, 6]);
    // The 1:2 overview picked: 128 × 64 values need 1 value in 3; a coarser step stays, a finer one does not
    expect(r.picked).toEqual(["band 1 · 43 × 22 · the file's overview 1:2 · 1 value in 3 · ≈ 4 KB", 1, 3, 3]);
    expect(r.coarser).toEqual(["band 1 · 26 × 13 · the file's overview 1:2 · 1 value in 5 · ≈ 1 KB", 1, 5, 3]);
    expect(r.finer).toEqual(r.picked);
    // A part of the file: the full data's 51 × 40 nodes there would not fit, the 1:2 overview's do
    expect(r.part).toEqual(["band 1 · 26 × 20 · 2.1°N–5.9°N 4.9°E–9.9°E · the file's overview 1:2 · ≈ 2 KB", 1, 1, 1]);
});

test('a redrawn row: only the source cells covering the area read, redrawn over it', async ({ page }) => {
    const r = await page.evaluate(async (url) => {
        const { subsetGeotiff, geotiffDataset } = await import(url);
        const { reader, rows } = await window.rowsOf('utm');
        const row = subsetGeotiff(rows[0], { area: { west: 9.1, east: 9.3, south: 44.05, north: 44.15 } });
        const ds = await geotiffDataset(reader, row, 'utm.tif');
        const { meta, data } = ds.localData.tiles[0];
        const { crs } = row.grid.system;
        const { x0, y0, dx, dy } = rows[0].plan.redraw.source; // the whole file's
        // Each node against the file's cell it falls in (away from cell edges); rows south first
        const { lats, lons } = row.plan;
        let wrong = 0;
        let checked = 0;
        lats.forEach((lat, j) => {
            lons.forEach((lon, i) => {
                const [x, y] = crs.fromLonLat(lon, lat);
                const [u, v] = [(x - x0) / dx, (y - y0) / dy];
                if (Math.min(u % 1, 1 - (u % 1), v % 1, 1 - (v % 1)) < 0.02) return;
                checked++;
                const value = data[(lats.length - 1 - j) * lons.length + i];
                if (value !== Math.floor(v) * 100 + Math.floor(u)) wrong++;
            });
        });
        return {
            description: row.description,
            window: row.plan.redraw.source.window,
            grid: meta.grid,
            bounds: meta.bounds,
            checked,
            wrong,
        };
    }, IMPORT);
    expect(r.description).toBe(
        'band 1 · 20 × 14 · redrawn from WGS 84 / UTM zone 32N · 44.05°N–44.15°N 9.1°E–9.3°E · ≈ 1 KB'
    );
    // Columns 6–25 and rows 10–23 of the file's 40 × 30
    expect(r.window).toEqual([6, 10, 26, 24]);
    expect(r.grid).toEqual({ nLon: 20, nLat: 14 });
    for (const [k, v] of Object.entries({ west: 9.1, east: 9.3, south: 44.05, north: 44.15 })) {
        expect(r.bounds[k], k).toBeCloseTo(v, 9);
    }
    expect(r.checked).toBeGreaterThan(200);
    expect(r.wrong).toBe(0);
});

test('the dialog: the area, "Use the view", the copies with their sizes, the step; Apply gives the choice', async ({
    page,
}) => {
    const r = await page.evaluate(
        async ([url, dialogUrl]) => {
            const { subsetGeotiff } = await import(url);
            const { GeotiffSubsetDialog } = await import(dialogUrl);
            const { rows } = await window.rowsOf('overviews', 4096);
            let view = { west: 40, east: 50, south: 30, north: 40 }; // outside the file
            const open = (row) => GeotiffSubsetDialog.show({ fileName: 'overviews.tif', row, view: () => view });
            const box = () => document.querySelector('.prism-dialog-content');
            const field = (name) => box().querySelector(`[name="${name}"]`);
            const button = (text) => [...box().querySelectorAll('button')].find((b) => b.textContent === text);
            const set = (name, value) => {
                field(name).value = String(value);
                field(name).dispatchEvent(new Event('change'));
            };
            const state = () => ({
                area: ['south', 'north', 'west', 'east'].map((name) => field(name).value),
                copies: [...field('copy').options].map((o) => o.textContent),
                copy: [
                    field('copy').selectedOptions[0].textContent.split(' · ')[0],
                    field('copy').nextElementSibling.textContent,
                ],
                step: [field('step').value, field('step').nextElementSibling.textContent],
                size: [...box().querySelector('.prism-subset-size').children].map((line) => line.textContent),
                note: button('Use the view').parentElement.lastElementChild.textContent,
            });

            const shown = open(rows[0]);
            const states = [state()];
            button('Use the view').click();
            states.push(state());
            view = { west: 5, east: 10, south: 2, north: 6 };
            button('Use the view').click();
            states.push(state());
            set('copy', 0); // the full data
            states.push(state());
            set('step', 4);
            states.push(state());
            button('Apply').click();
            const choice = await shown;
            const closed = !document.querySelector('.prism-dialog-overlay');
            const area = Object.fromEntries(Object.entries(choice.area).map(([k, v]) => [k, +v.toFixed(9)]));

            // Reopened on the subset: its fields; Reset: the whole file; Escape: nothing chosen
            const again = open(subsetGeotiff(rows[0], choice));
            const reopened = state();
            button('Reset').click();
            const reset = state();
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            return { states, choice: { ...choice, area }, closed, reopened, reset, escaped: await again };
        },
        [IMPORT, DIALOG]
    );
    const whole = {
        // The 1:8 overview's outer nodes, as read
        area: ['0.4', '12.4', '0.4', '25.2'],
        copies: [
            'full data · 256 × 128 · 128 KB',
            'overview 1:2 · 128 × 64 · 32 KB',
            'overview 1:4 · 64 × 32 · 8 KB',
            'overview 1:8 · 32 × 16 · 2 KB',
        ],
        copy: ['overview 1:8', 'finest that fits'],
        step: ['1', 'finest that fits'],
        size: ['32 × 16', 'a frame 2 KB of 4 KB'],
        note: '',
    };
    expect(r.states[0]).toEqual(whole);
    expect(r.states[1]).toEqual({ ...whole, note: 'the view lies outside the file' });
    // The view within the file: the 1:2 overview's nodes there fit
    const part = ['2.1', '5.9', '4.9', '9.9'];
    const partCopies = [
        'full data · 51 × 40 · 8 KB',
        'overview 1:2 · 26 × 20 · 2 KB',
        'overview 1:4 · 13 × 10 · 1 KB',
        'overview 1:8 · 7 × 6 · 1 KB',
    ];
    expect(r.states[2]).toEqual({
        ...whole,
        area: part,
        copies: partCopies,
        copy: ['overview 1:2', 'finest that fits'],
        size: ['26 × 20', 'a frame 2 KB of 4 KB'],
    });
    // The full data picked: its 51 × 40 nodes there need 1 value in 2
    expect(r.states[3]).toEqual({
        ...whole,
        area: ['2.05', '5.95', '4.95', '9.95'],
        copies: partCopies,
        copy: ['full data', 'finest that fits: overview 1:2'],
        step: ['2', 'finest that fits'],
        size: ['26 × 20', 'a frame 2 KB of 4 KB'],
    });
    // A coarser step picked stays
    expect(r.states[4]).toEqual({
        ...r.states[3],
        step: ['4', 'finest that fits: 2'],
        size: ['13 × 10', 'a frame 1 KB of 4 KB'],
    });
    // The area asked for (the view's), not the nodes found
    expect(r.choice).toEqual({ area: { west: 5, east: 10, south: 2, north: 6 }, copy: 0, step: 4 });
    expect(r.closed).toBe(true);
    expect(r.reopened).toEqual(r.states[4]);
    expect(r.reset).toEqual(whole);
    expect(r.escaped).toBeNull();
});
