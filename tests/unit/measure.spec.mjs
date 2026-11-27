/**
 * The scale ruler's and the Measure tool's arithmetic (src/app/Measure.js, Kaveh 2026-11-27): great-circle distances on
 * the app's sphere, their labels, the ruler's 1-2-5 lengths and their width (never under 0.4 of its widest: room for
 * its labels), its three labels as map scale bars write them ("0  500  1,000 km"), the great circle's places.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__measure-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('great-circle distances and their labels', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/app/Measure.js');
        const paris = { lon: 2.3522, lat: 48.8566 };
        const london = { lon: -0.1276, lat: 51.5072 };
        return {
            parisLondon: m.greatCircleMetres(paris, london),
            same: m.greatCircleMetres(paris, paris),
            quarter: m.greatCircleMetres({ lon: 0, lat: 0 }, { lon: 90, lat: 0 }),
            across180: m.greatCircleMetres({ lon: 179.5, lat: 0 }, { lon: -179.5, lat: 0 }),
            labels: [850, 3420, 42100, 1234567, 0.4].map(m.formatDistance),
        };
    });
    // Paris to London on the 6,371 km sphere
    expect(r.parisLondon / 1000).toBeCloseTo(343.6, 0);
    expect(r.same).toBe(0);
    expect(r.quarter).toBeCloseTo((Math.PI / 2) * 6371000, 3);
    // Across 180°: one degree, not 359
    expect(r.across180 / 1000).toBeCloseTo(111.19, 1);
    expect(r.labels).toEqual(['850 m', '3.42 km', '42.1 km', '1,235 km', '0 m']);
});

test('the ruler: the longest 1, 2 or 5 times a power of ten that fits its widest, never under 0.4 of it; its labels 0, half and whole, the unit once after the last', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/app/Measure.js');
        const widths = [];
        for (let e = 0; e < 7; e += 0.0137) {
            const f = m.rulerFor(10 ** e);
            widths.push(f.width / m.RULER_MAX_PX);
        }
        return {
            max: m.RULER_MAX_PX,
            km: m.rulerFor(1234),
            five: m.rulerFor(6000),
            his: m.rulerFor(1500000),
            metres: m.rulerFor(600),
            exact: m.rulerFor(2000),
            none: [m.rulerFor(0), m.rulerFor(NaN), m.rulerFor(Infinity)],
            least: Math.min(...widths),
            most: Math.max(...widths),
        };
    });
    expect(r.km).toMatchObject({ total: 1000, labels: ['0', '0.5', '1 km'] });
    expect(r.km.width).toBeCloseTo((r.max * 1000) / 1234, 6);
    expect(r.five).toMatchObject({ total: 5000, labels: ['0', '2.5', '5 km'] });
    // His example: "|0-----500km-----1000km|"
    expect(r.his).toMatchObject({ total: 1000000, labels: ['0', '500', '1,000 km'] });
    expect(r.metres).toMatchObject({ total: 500, labels: ['0', '250', '500 m'] });
    expect(r.exact.width).toBeCloseTo(r.max, 6);
    expect(r.none).toEqual([null, null, null]);
    expect(r.least).toBeGreaterThanOrEqual(0.4 - 1e-9);
    expect(r.most).toBeLessThanOrEqual(1 + 1e-9);
});

test('the great circle: its two ends as given, a place each quarter degree of arc (at most 128 segments), on the circle between them', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const m = await import('../../src/app/Measure.js');
        const a = { lon: 0, lat: 0 };
        const b = { lon: 10, lat: 0 };
        const path = m.greatCirclePath(a, b);
        const long = m.greatCirclePath({ lon: -170, lat: 10 }, { lon: 170, lat: 60 });
        const far = m.greatCirclePath({ lon: 0, lat: 0 }, { lon: 120, lat: 0 });
        // Each step's arc, and the path's whole as the ends' distance
        const steps = path.slice(1).map((p, i) => m.greatCircleMetres(path[i], p));
        const sum = long.slice(1).reduce((s, p, i) => s + m.greatCircleMetres(long[i], p), 0);
        return {
            ends: [path[0], path[path.length - 1]],
            count: path.length,
            steps: [Math.min(...steps), Math.max(...steps)],
            equator: path.every((p) => Math.abs(p.lat) < 1e-9),
            longSum: sum,
            longDirect: m.greatCircleMetres(long[0], long[long.length - 1]),
            farCount: far.length,
            point: m.greatCirclePath(a, a).length,
        };
    });
    expect(r.ends).toEqual([
        { lon: 0, lat: 0 },
        { lon: 10, lat: 0 },
    ]);
    expect(r.count).toBe(41);
    // Equal steps of a quarter degree
    expect(r.steps[0] / 1000).toBeCloseTo((0.25 * Math.PI * 6371) / 180, 3);
    expect(r.steps[1] - r.steps[0]).toBeLessThan(1e-3);
    expect(r.equator).toBe(true);
    // Across 180°, on the circle: its steps add up to the ends' distance
    expect(Math.abs(r.longSum - r.longDirect)).toBeLessThan(1);
    expect(r.farCount).toBe(129);
    expect(r.point).toBe(2);
});
