/**
 * NetCDF-4 files read by h5wasm in a worker (NetCDF4Reader.js,
 * src/workers/netcdf4Worker.js) on the files of tests/fixtures/netcdf/nc4
 * (tools/netcdf_fixtures.py): what NetCDF-4 adds to NetCDF-3 — groups,
 * dimensions without values, big-endian and 64-bit values, scalars,
 * strings — every codec PRISM carries (SZ3, which it does not, refused by
 * name), a window at a step reading only the chunks it needs, HDF5 without
 * netCDF dimensions, the worker started again after it stops. What both
 * formats share: netcdf-reader.spec.mjs.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const READER = '../../src/data/decoders/NetCDF4Reader.js';

const range = (n, start = 0, step = 1) => Array.from({ length: n }, (_, k) => start + k * step);

/** f over every index tuple of the ranges, in C order */
function cells(ranges, f) {
    const out = [];
    const walk = (dim, idx) => {
        if (dim === ranges.length) return out.push(f(...idx));
        for (const i of ranges[dim]) walk(dim + 1, [...idx, i]);
    };
    walk(0, []);
    return out;
}

test.describe('NetCDF4Reader', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
        // fixture(name): a test file of tests/fixtures/netcdf/nc4 as a Blob
        await page.evaluate(() => {
            window.fixture = async (name) => (await fetch(`../fixtures/netcdf/nc4/${name}`)).blob();
        });
    });

    test('the header as netCDF sees it: groups, dimensions without values, its own attributes hidden', async ({
        page,
    }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF4Reader } = await import(url);
            const nc = await NetCDF4Reader.open(await fixture('features.nc'));
            return {
                format: nc.format,
                attributes: nc.attributes,
                dimensions: nc.dimensions,
                variables: nc.variables.map((v) => `${v.name}:${v.type}(${v.dims.join(',')})=${v.shape.join('x')}`),
                lat: nc.variable('lat').attributes,
                wind: nc.variable('forecast/wind').attributes,
            };
        }, READER);
        expect(r.format).toBe('netCDF-4');
        expect(r.attributes).toEqual({
            title: 'PRISM NetCDF-4 features',
            keywords: ['ocean', 'test'],
            comment: '',
            big: 5_000_000_000,
        });
        expect(r.dimensions).toEqual([
            { name: 'time', size: 2, unlimited: true },
            { name: 'lat', size: 3, unlimited: false },
            { name: 'lon', size: 4, unlimited: false },
            { name: 'nv', size: 2, unlimited: false },
            { name: 'band', size: 2, unlimited: false },
            { name: 'forecast/step', size: 2, unlimited: false },
        ]);
        // A group's variables after the root's; band named as its dimension, not its coordinate
        expect(r.variables).toEqual([
            'time:double(time)=2',
            'lat:float(lat)=3',
            'lon:float(lon)=4',
            'lat_bnds:float(lat,nv)=3x2',
            'be:double(lat,lon)=3x4',
            'count:int64(time,lat,lon)=2x3x4',
            'crs:int()=',
            'label:string(nv)=2',
            'band:float(lat,band)=3x2',
            'forecast/wind:float(forecast/step,lat,lon)=2x3x4',
        ]);
        // No CLASS, NAME, DIMENSION_LIST, REFERENCE_LIST, _Netcdf4Dimid, _Netcdf4Coordinates
        expect(r.lat).toEqual({ units: 'degrees_north', bounds: 'lat_bnds' });
        expect(r.wind).toEqual({ units: 'm s-1', long_name: 'Wind speed' });
    });

    test('values: big-endian doubles, int64 as numbers, a scalar, a group variable; strings hold no numbers', async ({
        page,
    }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF4Reader } = await import(url);
            const nc = await NetCDF4Reader.open(await fixture('features.nc'));
            const all = async (name, Out) => Array.from(await nc.read(name, {}, Out));
            return {
                be: await all('be', Float64Array),
                count: await all('count', Float64Array),
                crs: await all('crs'),
                band: await all('band'),
                bounds: await all('lat_bnds'),
                wind: Array.from(
                    await nc.read('forecast/wind', { start: [1, 0, 1], count: [1, 3, 2], step: [1, 1, 2] })
                ),
                label: await nc.read('label').then(
                    () => null,
                    (e) => e.message
                ),
            };
        }, READER);
        expect(r.be).toEqual(cells([range(3), range(4)], (y, x) => y * 10 + x + 0.5));
        expect(r.count).toEqual(
            cells([range(2), range(3), range(4)], (t, y, x) => 4_000_000_000 + t * 100 + y * 10 + x)
        );
        expect(r.crs).toEqual([7]);
        expect(r.band).toEqual(cells([range(3), range(2)], (y, b) => y * 10 + b));
        expect(r.bounds).toEqual([9.5, 10.5, 10.5, 11.5, 11.5, 12.5]);
        expect(r.wind).toEqual(cells([[1], range(3), [1, 3]], (s, y, x) => s * 100 + y * 10 + x));
        expect(r.label).toBe('label does not hold numbers');
    });

    test('every codec PRISM carries decodes; SZ3, which it does not, is refused by name', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF4Reader } = await import(url);
            const nc = await NetCDF4Reader.open(await fixture('codecs.nc'));
            // Each z_<codec> holds y*100 + x on 20 × 30
            const read = {};
            for (const v of nc.variables.filter((v) => v.name.startsWith('z_'))) {
                read[v.name] =
                    v.unreadable ??
                    Array.from(await nc.read(v.name)).every(
                        (value, i) => value === Math.floor(i / 30) * 100 + (i % 30)
                    );
            }
            const sz3 = await nc.read('z_sz3').then(
                () => null,
                (e) => e.message
            );
            return { read, sz3 };
        }, READER);
        expect(r.read).toEqual({
            z_gzip: true,
            z_lzf: true,
            z_zstd: true,
            z_bzip2: true,
            z_blosc: true,
            z_blosc2: true,
            z_lz4: true,
            z_bitshuffle: true,
            z_zfp: true,
            z_sz3: 'compressed with SZ3 (HDF5 filter 32024): not read',
        });
        expect(r.sz3).toBe('z_sz3: compressed with SZ3 (HDF5 filter 32024): not read');
    });

    test('a window at a step reads only the chunks holding its values', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF4Reader } = await import(url);
            const nc = await NetCDF4Reader.open(await fixture('chunks.nc'));
            const read = async (window) => {
                const before = nc.bytesRead;
                const values = Array.from(await nc.read('grid', window));
                return { values, bytes: nc.bytesRead - before };
            };
            // Rows 0 and 50, columns 0 and 100: 4 of the 50 chunks (20 × 20)
            const stepped = await read({ start: [0, 0], count: [2, 2], step: [50, 100] });
            const all = await read({});
            return { stepped, all: { bytes: all.bytes, picked: [0, 100, 10000, 10100].map((i) => all.values[i]) } };
        }, READER);
        expect(r.stepped.values).toEqual(r.all.picked);
        expect(r.stepped.bytes).toBeGreaterThan(0);
        expect(r.stepped.bytes * 4).toBeLessThan(r.all.bytes);
    });

    test('HDF5 without netCDF dimensions: format HDF5, a nameless dimension per axis', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF4Reader } = await import(url);
            const nc = await NetCDF4Reader.open(await fixture('plain.h5'));
            return {
                format: nc.format,
                attributes: nc.attributes,
                dimensions: nc.dimensions,
                variables: nc.variables.map((v) => `${v.name}:${v.type}(${v.dims.join(',')})`),
                grid: Array.from(await nc.read('grid')),
                square: Array.from(await nc.read('square')),
            };
        }, READER);
        expect(r).toEqual({
            format: 'HDF5',
            attributes: { title: 'plain HDF5' },
            dimensions: [
                { name: 'phony_dim_0', size: 3, unlimited: false },
                { name: 'phony_dim_1', size: 4, unlimited: false },
                { name: 'phony_dim_2', size: 2, unlimited: false },
                { name: 'phony_dim_3', size: 2, unlimited: false },
            ],
            variables: ['grid:float(phony_dim_0,phony_dim_1)', 'square:short(phony_dim_2,phony_dim_3)'],
            grid: cells([range(3), range(4)], (y, x) => y * 10 + x),
            square: [0, 1, 2, 3],
        });
    });

    test('the worker stopped (as after a minute without work): the next read starts another', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF4Reader, stopNetCDF4Worker } = await import(url);
            const nc = await NetCDF4Reader.open(await fixture('grid_classic.nc'));
            const first = Array.from(await nc.read('mask'));
            stopNetCDF4Worker();
            const again = Array.from(await nc.read('mask'));
            return { first, again };
        }, READER);
        expect(r.first).toEqual(cells([range(5), range(7)], (y, x) => (y * 7 + x) % 3));
        expect(r.again).toEqual(r.first);
    });
});
