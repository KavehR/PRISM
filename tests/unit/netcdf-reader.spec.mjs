/**
 * NetCDF files read as the netCDF library wrote them (tests/fixtures/netcdf,
 * tools/netcdf_fixtures.py), through netcdf.js: the same tests on the
 * NetCDF-3 files (classic, 64-bit offset, 64-bit data; NetCDF3Reader) and
 * their NetCDF-4 twins (nc4/; NetCDF4Reader, h5wasm in a worker) — the
 * header, whole variables, windows at steps, one record variable (records
 * unpadded in NetCDF-3), unsigned bytes, 64-bit values, errors. Then
 * NetCDF-3 only: windows reading only their own bytes, streaming files, a
 * cut header; and netcdf.js telling NetCDF-3 from HDF5 by the first bytes.
 * NetCDF-4 only: netcdf4-reader.spec.mjs.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const READER = '../../src/data/decoders/NetCDF3Reader.js';
const NETCDF = '../../src/data/decoders/netcdf.js';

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

// What tools/netcdf_fixtures.py writes in grid_classic.nc
const temp = (t, z, y, x) => (t === 1 && z === 2 && y === 3 && x === 4 ? -999 : t * 1000 + z * 100 + y * 10 + x);
const sst = (t, y, x) => (t === 2 && y === 0 && x === 0 ? -32767 : t * 100 + y * 10 + x);

/** The two formats: where their files are, what each reader calls them */
const KINDS = [
    {
        name: 'NetCDF-3',
        dir: '',
        recordDimension: 'time',
        format: { grid_classic: 'classic', grid_offset64: '64-bit offset', grid_cdf5: '64-bit data' },
    },
    {
        name: 'NetCDF-4',
        dir: 'nc4/',
        recordDimension: null,
        format: { grid_classic: 'netCDF-4', grid_offset64: 'netCDF-4', grid_cdf5: 'netCDF-4' },
    },
];

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    // fixture(name): a test file of tests/fixtures/netcdf as a Blob
    await page.evaluate(() => {
        window.fixture = async (name) => (await fetch(`../fixtures/netcdf/${name}`)).blob();
    });
});

for (const kind of KINDS) {
    test.describe(`${kind.name} files`, () => {
        test('the header: format, dimensions (the unlimited one sized by its values), variables, attributes', async ({
            page,
        }) => {
            const r = await page.evaluate(
                async ({ url, dir }) => {
                    const { openNetCDF } = await import(url);
                    const nc = await openNetCDF(await fixture(`${dir}grid_classic.nc`));
                    return {
                        format: nc.format,
                        dimensions: nc.dimensions,
                        recordDimension: nc.recordDimension ?? null,
                        variables: nc.variables.map(
                            (v) => `${v.name}:${v.type}(${v.dims.join(',')})=${v.shape.join('x')}`
                        ),
                        global: nc.attributes,
                        temp: nc.variable('temp').attributes,
                        sst: nc.variable('sst').attributes,
                    };
                },
                { url: NETCDF, dir: kind.dir }
            );
            expect(r.format).toBe(kind.format.grid_classic);
            expect(r.dimensions).toEqual([
                { name: 'time', size: 3, unlimited: true },
                { name: 'depth', size: 4, unlimited: false },
                { name: 'lat', size: 5, unlimited: false },
                { name: 'lon', size: 7, unlimited: false },
            ]);
            expect(r.recordDimension).toBe(kind.recordDimension);
            expect(r.variables).toEqual([
                'time:double(time)=3',
                'depth:float(depth)=4',
                'lat:float(lat)=5',
                'lon:float(lon)=7',
                'temp:float(time,depth,lat,lon)=3x4x5x7',
                'sst:short(time,lat,lon)=3x5x7',
                'mask:byte(lat,lon)=5x7',
            ]);
            expect(r.global).toEqual({ title: 'PRISM NetCDF-3 test grid', Conventions: 'CF-1.8', version: 3 });
            expect(r.temp).toEqual({
                _FillValue: -999,
                units: 'degC',
                long_name: 'Sea water temperature',
                valid_range: [-500, 5000],
            });
            expect(r.sst).toMatchObject({ _FillValue: -32767, add_offset: 20, units: 'degC' });
            expect(r.sst.scale_factor).toBeCloseTo(0.01, 6);
        });

        test('whole variables read as written: floats with a fill, shorts, bytes, doubles', async ({ page }) => {
            const r = await page.evaluate(
                async ({ url, dir }) => {
                    const { openNetCDF } = await import(url);
                    const nc = await openNetCDF(await fixture(`${dir}grid_classic.nc`));
                    const all = async (name, Out) => Array.from(await nc.read(name, {}, Out));
                    return {
                        time: await all('time', Float64Array),
                        depth: await all('depth'),
                        lat: await all('lat'),
                        lon: await all('lon'),
                        temp: await all('temp'),
                        sst: await all('sst'),
                        mask: await all('mask'),
                    };
                },
                { url: NETCDF, dir: kind.dir }
            );
            expect(r.time).toEqual([0, 1.5, 31]);
            expect(r.depth).toEqual([0, 10, 50, 200]);
            expect(r.lat).toEqual([30, 31, 32, 33, 34]);
            expect(r.lon).toEqual([-6, -5, -4, -3, -2, -1, 0]);
            expect(r.temp).toEqual(cells([range(3), range(4), range(5), range(7)], temp));
            expect(r.sst).toEqual(cells([range(3), range(5), range(7)], sst));
            expect(r.mask).toEqual(cells([range(5), range(7)], (y, x) => (y * 7 + x) % 3));
        });

        test('a window at steps: its values in C order; a start alone reads the rest', async ({ page }) => {
            const r = await page.evaluate(
                async ({ url, dir }) => {
                    const { openNetCDF } = await import(url);
                    const nc = await openNetCDF(await fixture(`${dir}grid_classic.nc`));
                    const read = async (name, window) => Array.from(await nc.read(name, window));
                    return {
                        stepped: await read('temp', { start: [1, 1, 1, 2], count: [2, 2, 3, 2], step: [1, 2, 1, 3] }),
                        rows: await read('sst', { start: [0, 4, 0], count: [3, 1, 7] }),
                        rest: await read('temp', { start: [2, 3, 4, 0] }),
                        column: await read('mask', { start: [0, 6], count: [5, 1] }),
                        none: await read('temp', { count: [0, 4, 5, 7] }),
                    };
                },
                { url: NETCDF, dir: kind.dir }
            );
            // Per dimension: range(count, start, step) of the window
            expect(r.stepped).toEqual(cells([range(2, 1), range(2, 1, 2), range(3, 1), range(2, 2, 3)], temp));
            expect(r.rows).toEqual(cells([range(3), [4], range(7)], sst));
            expect(r.rest).toEqual(cells([[2], [3], [4], range(7)], temp));
            expect(r.column).toEqual(cells([range(5), [6]], (y, x) => (y * 7 + x) % 3));
            expect(r.none).toEqual([]);
        });

        test('one record variable of shorts; _Unsigned bytes read unsigned', async ({ page }) => {
            const r = await page.evaluate(
                async ({ url, dir }) => {
                    const { openNetCDF } = await import(url);
                    const nc = await openNetCDF(await fixture(`${dir}onerec_short.nc`));
                    return {
                        types: nc.variables.map((v) => `${v.name}:${v.type}`),
                        x: Array.from(await nc.read('x')),
                        flags: Array.from(await nc.read('flags')),
                        v: Array.from(await nc.read('v')),
                    };
                },
                { url: NETCDF, dir: kind.dir }
            );
            expect(r.types).toEqual(['x:int', 'flags:ubyte', 'v:short']);
            expect(r.x).toEqual([0, 1, 2]);
            expect(r.flags).toEqual([255, 254, 5]);
            expect(r.v).toEqual(cells([range(4), range(3)], (t, x) => t * 10 + x));
        });

        test('64-bit offset (CDF-2) and 64-bit data (CDF-5) contents: doubles, 64-bit and unsigned values', async ({
            page,
        }) => {
            const r = await page.evaluate(
                async ({ url, dir }) => {
                    const { openNetCDF } = await import(url);
                    const all = async (nc, name) => Array.from(await nc.read(name, {}, Float64Array));
                    const offset64 = await openNetCDF(await fixture(`${dir}grid_offset64.nc`));
                    const cdf5 = await openNetCDF(await fixture(`${dir}grid_cdf5.nc`));
                    return {
                        offset64: {
                            format: offset64.format,
                            lat: await all(offset64, 'lat'),
                            lon: await all(offset64, 'lon'),
                            elevation: await all(offset64, 'elevation'),
                        },
                        cdf5: {
                            format: cdf5.format,
                            big: cdf5.attributes.big,
                            types: cdf5.variables.map((v) => `${v.name}:${v.type}`),
                            time: await all(cdf5, 'time'),
                            level: await all(cdf5, 'level'),
                            counts: await all(cdf5, 'counts'),
                        },
                    };
                },
                { url: NETCDF, dir: kind.dir }
            );
            expect(r.offset64).toEqual({
                format: kind.format.grid_offset64,
                lat: [44, 43, 42, 41],
                lon: [350, 352, 354, 356, 358],
                elevation: cells([range(4), range(5)], (y, x) => 0 - (y * 100 + x)),
            });
            expect(r.cdf5).toEqual({
                format: kind.format.grid_cdf5,
                big: 5_000_000_000,
                types: ['time:int64', 'level:ushort', 'counts:uint'],
                time: [1_600_000_000, 1_600_003_600],
                level: [60000, 1, 2],
                counts: cells([range(2), range(3), range(2)], (t, y, x) => 4_000_000_000 + t * 100 + y * 10 + x),
            });
        });

        test('errors: an unknown variable, a window outside', async ({ page }) => {
            const r = await page.evaluate(
                async ({ url, dir }) => {
                    const { openNetCDF } = await import(url);
                    const nc = await openNetCDF(await fixture(`${dir}grid_classic.nc`));
                    const error = (p) => p.then(() => null).catch((e) => `${e.name}: ${e.message}`);
                    return {
                        unknown: await error(nc.read('salinity')),
                        outside: await error(
                            nc.read('temp', { start: [0, 0, 0, 5], count: [1, 1, 1, 2], step: [1, 1, 1, 2] })
                        ),
                    };
                },
                { url: NETCDF, dir: kind.dir }
            );
            expect(r.unknown).toBe('Error: No variable "salinity"');
            expect(r.outside).toBe('RangeError: Window outside temp along lon');
        });
    });
}

test.describe('NetCDF3Reader', () => {
    test('a window reads only its own bytes; values a record apart are read one by one', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF3Reader } = await import(url);
            let bytes = 0;
            const counted = (blob) => ({
                size: blob.size,
                slice: (a, b) => {
                    bytes += Math.min(b, blob.size) - a;
                    return blob.slice(a, b);
                },
            });
            const nc = await NetCDF3Reader.open(counted(await fixture('grid_classic.nc')));
            const big = await NetCDF3Reader.open(counted(await fixture('bigrecord.nc')));
            const readBytes = async (file, name, window) => {
                bytes = 0;
                const values = Array.from(await file.read(name, window, Float64Array));
                return { values: values.length > 2 ? values.length : values, bytes };
            };
            return {
                one: await readBytes(nc, 'temp', { start: [2, 3, 4, 6], count: [1, 1, 1, 1] }),
                record: await readBytes(nc, 'temp', { start: [1, 0, 0, 0], count: [1, 4, 5, 7] }),
                row: await readBytes(nc, 'sst', { start: [1, 2, 0], count: [1, 1, 7] }),
                times: await readBytes(big, 'time'),
                last: await readBytes(big, 'big', { start: [1, 69999], count: [1, 1] }),
            };
        }, READER);
        expect(r).toEqual({
            one: { values: [2346], bytes: 4 }, // 1 float
            record: { values: 140, bytes: 560 }, // one record of temp: 4 × 5 × 7 floats, contiguous
            row: { values: 7, bytes: 14 }, // 7 shorts
            times: { values: [5, 7], bytes: 16 }, // 2 doubles a record (over 64 KiB) apart, read apart
            last: { values: [9], bytes: 1 },
        });
    });

    test('a streaming file (numrecs unknown) counts its records from its size', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF3Reader } = await import(url);
            const nc = await NetCDF3Reader.open(await fixture('streaming.nc'));
            return { records: nc.numRecords, temp: Array.from(await nc.read('temp')) };
        }, READER);
        expect(r.records).toBe(3);
        expect(r.temp).toEqual(cells([range(3), range(4), range(5), range(7)], temp));
    });

    test('a cut header; fill values per type', async ({ page }) => {
        const r = await page.evaluate(async (url) => {
            const { NetCDF3Reader, defaultFill } = await import(url);
            const blob = await fixture('grid_classic.nc');
            const error = (p) => p.then(() => null).catch((e) => `${e.name}: ${e.message}`);
            return {
                cut: await error(NetCDF3Reader.open(blob.slice(0, 100))),
                fills: ['float', 'short', 'int', 'byte', 'char'].map(defaultFill),
            };
        }, READER);
        expect(r.cut).toBe('Error: Not a NetCDF-3 file: its header is cut short');
        expect(r.fills).toEqual([9.969209968386869e36, -32767, -2147483647, null, null]);
    });
});

test('netcdf.js: NetCDF-3 and HDF5 told by their first bytes; an HDF5 signature over no file refused', async ({
    page,
}) => {
    const r = await page.evaluate(async (url) => {
        const { netcdfFormat, openNetCDF } = await import(url);
        const classic = await fixture('grid_classic.nc');
        const nc4 = await fixture('nc4/grid_classic.nc');
        const signature = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]);
        const hdf5 = new Blob([signature, new Uint8Array(64)]);
        const userBlock = new Blob([new Uint8Array(512), signature]);
        const surfer = new Blob(['DSAA\n7 5\n-6 0\n30 34\n0 1\n']);
        const error = (p) => p.then(() => null).catch((e) => e.message);
        return {
            formats: await Promise.all([classic, nc4, hdf5, userBlock, surfer].map((b) => netcdfFormat(b))),
            opened: [(await openNetCDF(classic)).format, (await openNetCDF(nc4)).format],
            hdf5: await error(openNetCDF(hdf5)),
            surfer: await error(openNetCDF(surfer)),
        };
    }, NETCDF);
    expect(r.formats).toEqual(['netcdf3', 'hdf5', 'hdf5', 'hdf5', null]);
    expect(r.opened).toEqual(['classic', 'netCDF-4']);
    expect(r.hdf5).toMatch(/^Not a readable NetCDF-4 file \(.+\)$/);
    expect(r.surfer).toBe('Not a NetCDF file');
});
