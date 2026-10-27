/**
 * Particle trajectories as OceanParcels writes them (tests/fixtures/zarr/
 * trajectories.zarr, tools/zarr_fixtures.py) read by TrajectoryLoader:
 * positions, signed altitudes from depths down, each particle's release
 * time and the output interval, its last record and the step it died, the
 * values it carries; its release table; what is not trajectories refused.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const LOADER = '../../src/data/loaders/TrajectoryLoader.js';
const READER = '../../src/data/decoders/ZarrReader.js';

const range = (n, start = 0) => Array.from({ length: n }, (_, k) => start + k);
const RELEASE = Date.UTC(2020, 6, 15); // 15 July 2020, 00:00 UTC
const HOUR = 3600000;

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

test('a run: positions, altitudes, release times, last records, deaths and carried values', async ({ page }) => {
    const r = await page.evaluate(
        async ({ LOADER, READER }) => {
            const { readTrajectories } = await import(LOADER);
            const { httpZarrStore } = await import(READER);
            const run = await readTrajectories(httpZarrStore('../fixtures/zarr/trajectories.zarr'), {
                fields: ['survival_prob', 'temperature', 'not_there'],
                format: 2,
            });
            const row = (values, p) => Array.from(values.subarray(p * run.steps, (p + 1) * run.steps));
            return {
                count: run.count,
                steps: run.steps,
                start: Array.from(run.start),
                stepMs: run.stepMs,
                last: Array.from(run.last),
                death: Array.from(run.death),
                lon2: row(run.lon, 2),
                lat1: row(run.lat, 1),
                altitude0: row(run.altitude, 0),
                survival1: row(run.fields.survival_prob, 1),
                fields: Object.keys(run.fields).sort(),
                timeRange: run.timeRange,
                parcels: run.attributes.parcels_version,
                noDeaths: Array.from(
                    (await readTrajectories(httpZarrStore('../fixtures/zarr/trajectories.zarr'), { deadWhen: null }))
                        .death
                ),
            };
        },
        { LOADER, READER }
    );
    expect(r.count).toBe(4);
    expect(r.steps).toBe(10);
    expect(r.start).toEqual([RELEASE, RELEASE, RELEASE, RELEASE]);
    expect(r.stepMs).toBe(HOUR);
    // No record from step 8 (particle 3: from step 6)
    expect(r.last).toEqual([7, 7, 7, 5]);
    // Particle 1 dead from step 4 (alive = 0)
    expect(r.death).toEqual([-1, 4, -1, -1]);
    expect(r.noDeaths).toEqual([-1, -1, -1, -1]);
    const f32 = (v) => Math.fround(v);
    expect(r.lon2).toEqual([...range(8).map((k) => f32(12 + k * 0.1)), NaN, NaN]);
    expect(r.lat1).toEqual([...range(8).map((k) => f32(40.5 + k * 0.05)), NaN, NaN]);
    // Depths down (m) as signed altitudes
    expect(r.altitude0).toEqual([...range(8).map((k) => -(1 + 2 * k)), NaN, NaN]);
    expect(r.survival1).toEqual([...range(8).map((k) => f32(1 - k * 0.2)), NaN, NaN]);
    // What the store lacks is not read
    expect(r.fields).toEqual(['survival_prob', 'temperature']);
    expect(r.timeRange).toEqual({ min: RELEASE, max: RELEASE + 7 * HOUR });
    expect(r.parcels).toBe('3.1.4');
});

test('the release table: a row per particle, by column', async ({ page }) => {
    const rows = await page.evaluate(async (LOADER) => {
        const { readReleaseTable } = await import(LOADER);
        return readReleaseTable(await (await fetch('../fixtures/zarr/release_points.csv')).text());
    }, LOADER);
    expect(rows.map((row) => row.zone_name)).toEqual(['zone_a', 'zone_a', 'zone_b', 'zone_b']);
    expect(rows[3]).toEqual({
        point_id: '4',
        latitude: '41.5',
        longitude: '13',
        depth: '1.02',
        zone_name: 'zone_b',
        mode: 'forward',
    });
});

test('a store without trajectories is refused', async ({ page }) => {
    const message = await page.evaluate(
        async ({ LOADER, READER }) => {
            const { readTrajectories } = await import(LOADER);
            const { httpZarrStore } = await import(READER);
            return readTrajectories(httpZarrStore('../fixtures/zarr/grid_v2.zarr'), { format: 2 }).then(
                () => 'read',
                (err) => err.message
            );
        },
        { LOADER, READER }
    );
    expect(message).toBe('Not particle trajectories: no lon, lat and time over trajectory × obs');
});
