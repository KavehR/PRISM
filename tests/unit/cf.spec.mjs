/**
 * H17a: CF conventions read in one place (src/data/cf.js) — which variable
 * is which axis (attributes first, names last), vertical axes as signed
 * metres by their own direction and units, time units.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const CF = '../../src/data/cf.js';

test.describe('cf.js', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('attributes say which axis a variable is; names only when none does', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { resolveAxis } = await import(url);
            return {
                coadsX: resolveAxis('COADSX', { units: 'degrees_east' }),
                coadsY: resolveAxis('COADSY', { units: 'degrees_N' }),
                coadsTime: resolveAxis('TIME', { units: 'hour since 0000-01-01 00:00:00' }),
                byStandardName: resolveAxis('weird', { standard_name: 'latitude' }),
                byAxisType: resolveAxis('weird', { _CoordinateAxisType: 'Time' }),
                byAxis: resolveAxis('xyz', { axis: 'T' }),
                millibar: resolveAxis('level', { units: 'millibar' }),
                deptht: resolveAxis('deptht', { positive: 'down', units: 'm' }),
                altitude: resolveAxis('altitude', { _CoordinateAxisType: 'Height', positive: 'up' }),
                projectedY: resolveAxis('lat', { standard_name: 'projection_y_coordinate', units: 'm' }),
                xInKm: resolveAxis('x', { units: 'km' }),
                yAxisInMetres: resolveAxis('y', { axis: 'Y', units: 'm' }),
                reftime: resolveAxis('reftime', {
                    standard_name: 'forecast_reference_time',
                    units: 'hours since 2020-01-01',
                }),
                runtime: resolveAxis('run', { _CoordinateAxisType: 'RunTime', units: 'hours since 2020-01-01' }),
                data: resolveAxis('sst', { units: 'degC' }),
                nameLat: resolveAxis('latitude'),
                nameX: resolveAxis('x', {}),
                nameLev: resolveAxis('lev'),
                nameT: resolveAxis('t'),
                unknown: resolveAxis('station'),
            };
        }, CF);
        expect(r).toEqual({
            coadsX: 'lon',
            coadsY: 'lat',
            coadsTime: 'time',
            byStandardName: 'lat',
            byAxisType: 'time',
            byAxis: 'time',
            millibar: 'depth',
            deptht: 'depth',
            altitude: 'depth',
            projectedY: null,
            xInKm: null,
            yAxisInMetres: null,
            reftime: null,
            runtime: null,
            data: null,
            nameLat: 'lat',
            nameX: 'lon',
            nameLev: 'depth',
            nameT: 'time',
            unknown: null,
        });
    });

    test('a dataset has the axes of its coordinate variables; bounds are no axis', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { resolveAxes } = await import(url);
            // ERDDAP etopo: its data variable 'altitude' looks like an axis
            const etopo = {
                latitude: { units: 'degrees_north' },
                longitude: { units: 'degrees_east' },
                altitude: { standard_name: 'altitude', positive: 'up', units: 'm' },
            };
            return {
                etopo: resolveAxes(etopo, ['latitude', 'longitude']),
                withBounds: resolveAxes({
                    time_bnds: { units: 'days since 1800-01-01' },
                    time: { units: 'days since 1800-01-01', bounds: 'time_bnds' },
                }),
            };
        }, CF);
        expect(r.etopo).toEqual({ lat: 'latitude', lon: 'longitude' });
        expect(r.withBounds).toEqual({ time: 'time' });
    });

    test('a vertical axis reads as signed metres by its own direction and units', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { verticalAxis, altitudeMetres } = await import(url);
            const depth = verticalAxis({ positive: 'down', units: 'm' });
            const heightKm = verticalAxis({ positive: 'up', units: 'km' });
            const pressure = verticalAxis({ units: 'hPa' });
            return {
                depth,
                heightKm,
                pressure,
                levelNumbers: verticalAxis({ units: 'level' }).metres,
                namedAltitude: verticalAxis({}, 'altitude').down,
                namedDepth: verticalAxis({}, 'depth'),
                height: verticalAxis({ standard_name: 'height', units: 'm' }).down,
                alt: [altitudeMetres(5, depth), altitudeMetres(2, heightKm), altitudeMetres(1000, pressure)],
            };
        }, CF);
        expect(r.depth).toEqual({ down: true, metres: 1, pressure: false, units: 'm' });
        expect(r.heightKm).toEqual({ down: false, metres: 1000, pressure: false, units: 'km' });
        expect(r.pressure).toMatchObject({ metres: null, pressure: true });
        expect(r.levelNumbers).toBeNull();
        expect(r.namedAltitude).toBe(false);
        expect(r.namedDepth).toEqual({ down: true, metres: 1, pressure: false, units: '' });
        expect(r.height).toBe(false);
        expect(r.alt[0]).toBe(-5);
        expect(r.alt[1]).toBe(2000);
        expect(r.alt[2]).toBeNaN();
    });

    test('time units: "<unit> since <epoch>", UTC unless the epoch says', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { timeUnits, timeToIso } = await import(url);
            const months = timeUnits('months since 1955-01-01 00:00:00');
            return {
                days1800: timeUnits('days since 1800-01-01 00:00:0.0'),
                hours1980: timeUnits('hours since 1980-01-01T00:00:00Z'),
                seconds1970: timeUnits('seconds since 1970-01-01'),
                ms: timeUnits('milliseconds since 1970-01-01').unitMs,
                year0: new Date(timeUnits('hour since 0000-01-01 00:00:00').epochMs).getUTCFullYear(),
                utcLabel: timeUnits('days since 1950-01-01 00:00:00 UTC').epochMs,
                offset: timeUnits('seconds since 1970-01-01T00:00:00+01:00').epochMs,
                monthDays: months.unitMs / 86400000,
                woa: timeToIso(6, months),
                invalid: timeUnits('not a time string'),
                unknownUnit: timeUnits('fortnights since 2000-01-01'),
            };
        }, CF);
        expect(r.days1800.unitMs).toBe(86400000);
        expect(new Date(r.days1800.epochMs).toISOString()).toBe('1800-01-01T00:00:00.000Z');
        expect(r.hours1980).toEqual({ epochMs: Date.UTC(1980, 0, 1), unitMs: 3600000 });
        expect(r.seconds1970).toEqual({ epochMs: 0, unitMs: 1000 });
        expect(r.ms).toBe(1);
        expect(r.year0).toBe(0);
        expect(r.utcLabel).toBe(Date.UTC(1950, 0, 1));
        expect(r.offset).toBe(-3600000);
        expect(r.monthDays).toBeCloseTo(30.436849898, 6);
        expect(r.woa.startsWith('1955-07-02')).toBe(true);
        expect(r.invalid).toBeNull();
        expect(r.unknownUnit).toBeNull();
    });

    test('axis extents: sorted ranges, times as ISO by their units', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { axisExtents } = await import(url);
            const vars = {
                latitude: { range: [89.5, -89.5] },
                time: { range: [0, 86400], units: 'seconds since 1970-01-01' },
                t2: { range: [0, 1] },
            };
            return {
                withTime: axisExtents({ lat: 'latitude', time: 'time' }, (n) => vars[n]),
                timeWithoutUnits: axisExtents({ time: 't2' }, (n) => vars[n]),
            };
        }, CF);
        expect(r.withTime).toEqual({
            lat: { min: -89.5, max: 89.5 },
            time: { min: '1970-01-01T00:00:00.000Z', max: '1970-01-02T00:00:00.000Z' },
        });
        expect(r.timeWithoutUnits).toEqual({});
    });

    test('packing from attributes: scale, offset, fill, missing values, valid range', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { cfPacking } = await import(url);
            return {
                none: cfPacking(),
                packed: cfPacking({ scale_factor: 0.01, add_offset: 20, _FillValue: -32767, missing_value: [-1, -2] }),
                validRange: cfPacking({ valid_range: [-500, 5000], missing_value: 7 }),
                validMinMax: cfPacking({ valid_min: 0 }),
                notNumbers: cfPacking({ scale_factor: 'x', _FillValue: [1, 2] }),
            };
        }, CF);
        expect(r.none).toEqual({ scale: 1, offset: 0, fill: null });
        expect(r.packed).toEqual({ scale: 0.01, offset: 20, fill: -32767, missing: [-1, -2] });
        expect(r.validRange).toEqual({ scale: 1, offset: 0, fill: null, missing: [7], valid: [-500, 5000] });
        expect(r.validMinMax).toEqual({ scale: 1, offset: 0, fill: null, valid: [0, null] });
        expect(r.notNumbers).toEqual({ scale: 1, offset: 0, fill: null });
    });
});
