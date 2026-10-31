/**
 * Zarr stores read as zarr-python wrote them (tests/fixtures/zarr,
 * tools/zarr_fixtures.py), through ZarrReader: format 2 (consolidated
 * metadata, xarray's dimension names; Blosc on short and long chunks, zlib,
 * gzip, no compressor, big-endian values, a fill value, a chunk the store
 * lacks; Zstd, alone and in Blosc) and format 3 (codecs bytes + blosc /
 * gzip / zstd, dimension names), over
 * HTTP and from a folder picked in Import Data (its metadata found without
 * .zmetadata); whole arrays and windows at steps; what it cannot read named
 * when read, the other arrays still listed.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const READER = '../../src/data/decoders/ZarrReader.js';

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

// What tools/zarr_fixtures.py writes: temp's NaN; in format 2, its chunk 1.1.2 missing (NaN)
const temp3 = (t, y, x) => (t === 1 && y === 2 && x === 3 ? NaN : t * 100 + y * 10 + x);
const temp2 = (t, y, x) => (t === 2 && y >= 2 && x === 6 && y <= 3 ? NaN : temp3(t, y, x));
const grid = (f) => cells([range(5), range(7)], f);
const salt = grid((y, x) => (y === 0 && x === 0 ? -999 : y * 21 + x * 3 + 3500));

test.beforeEach(async ({ page }) => {
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
});

test('format 2: arrays as variables, their dimensions and attributes; values whole and in windows', async ({
    page,
}) => {
    const r = await page.evaluate(async (READER) => {
        const { ZarrReader, httpZarrStore } = await import(READER);
        const zr = await ZarrReader.open(httpZarrStore('../fixtures/zarr/grid_v2.zarr'));
        const values = async (name, window, Out) => Array.from(await zr.read(name, window, Out));
        return {
            format: zr.format,
            title: zr.attributes.title,
            dimensions: zr.dimensions,
            temp: zr.variable('temp'),
            saltAttributes: zr.variable('salt').attributes,
            types: zr.variables.map((v) => [v.name, v.type]).sort(),
            whole: await values('temp'),
            window: await values('temp', { start: [0, 1, 2], count: [3, 2, 2], step: [1, 2, 3] }),
            salt: await values('salt'),
            be: await values('be', {}, Float64Array),
            gz: await values('gz'),
            big: await values('big', { start: [5], step: [1000] }),
            bigSum: (await values('big')).reduce((a, b) => a + b, 0),
            time: await values('time', {}, Float64Array),
        };
    }, READER);
    expect(r.format).toBe('zarr2');
    expect(r.title).toBe('PRISM Zarr test grid');
    expect([...r.dimensions].sort((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: 'lat', size: 5, unlimited: false },
        { name: 'lon', size: 7, unlimited: false },
        { name: 'n', size: 8192, unlimited: false },
        { name: 'time', size: 3, unlimited: false },
    ]);
    expect(r.temp).toEqual({
        name: 'temp',
        type: 'float',
        dims: ['time', 'lat', 'lon'],
        shape: [3, 5, 7],
        chunks: [2, 2, 3],
        attributes: { units: 'degC', long_name: 'temperature' },
    });
    // The fill value as CF's _FillValue (as xarray reads it)
    expect(r.saltAttributes).toEqual({ scale_factor: 0.01, units: 'PSU', _FillValue: -999 });
    expect(r.types).toEqual([
        ['be', 'double'],
        ['big', 'float'],
        ['gz', 'float'],
        ['lat', 'double'],
        ['lon', 'double'],
        ['salt', 'short'],
        ['temp', 'float'],
        ['time', 'double'],
    ]);
    // Edge chunks cut to the shape; values as stored (no scale_factor)
    expect(r.whole).toEqual(cells([range(3), range(5), range(7)], temp2));
    expect(r.window).toEqual(cells([range(3), range(2, 1, 2), range(2, 2, 3)], temp2));
    expect(r.salt).toEqual(salt);
    expect(r.be).toEqual(grid((y, x) => (y * 7 + x) / 4));
    expect(r.gz).toEqual(grid((y, x) => y * 7 + x - 17.5));
    // Count by default: the rest at that step
    expect(r.big).toEqual(range(9, 5, 1000).map((i) => (i % 97) / 4));
    expect(r.bigSum).toBe(range(8192).reduce((a, i) => a + (i % 97) / 4, 0));
    expect(r.time).toEqual([0, 1, 2]);
});

test('format 3: zarr.json, codecs bytes + blosc and gzip, dimension names', async ({ page }) => {
    const r = await page.evaluate(async (READER) => {
        const { ZarrReader, httpZarrStore } = await import(READER);
        const zr = await ZarrReader.open(httpZarrStore('../fixtures/zarr/grid_v3.zarr'), { format: 3 });
        return {
            format: zr.format,
            dims: zr.variables.map((v) => [v.name, v.dims]).sort(),
            temp: Array.from(await zr.read('temp')),
            salt: Array.from(await zr.read('salt')),
            saltFill: zr.variable('salt').attributes._FillValue,
        };
    }, READER);
    expect(r.format).toBe('zarr3');
    expect(r.dims).toEqual([
        ['salt', ['lat', 'lon']],
        ['temp', ['time', 'lat', 'lon']],
    ]);
    expect(r.temp).toEqual(cells([range(3), range(5), range(7)], temp3));
    expect(r.salt).toEqual(salt);
    expect(r.saltFill).toBe(-999);
});

test('Zstd, the default of zarr-python 3: a format 2 compressor, inside Blosc, a format 3 codec', async ({ page }) => {
    const r = await page.evaluate(async (READER) => {
        const { ZarrReader, httpZarrStore } = await import(READER);
        const v2 = await ZarrReader.open(httpZarrStore('../fixtures/zarr/zstd_v2.zarr'), { format: 2 });
        const v3 = await ZarrReader.open(httpZarrStore('../fixtures/zarr/zstd_v3.zarr'), { format: 3 });
        return {
            zs2: Array.from(await v2.read('zs')),
            bz: Array.from(await v2.read('bz', { start: [7], step: [997] })),
            bzSum: Array.from(await v2.read('bz')).reduce((a, b) => a + b, 0),
            zs3: Array.from(await v3.read('zs')),
        };
    }, READER);
    const zs = grid((y, x) => y * 7 + x + 0.5);
    expect(r.zs2).toEqual(zs);
    expect(r.zs3).toEqual(zs);
    expect(r.bz).toEqual(range(9, 7, 997).map((i) => (i % 89) / 2));
    expect(r.bzSum).toBe(range(8192).reduce((a, i) => a + (i % 89) / 2, 0));
});

test('a folder picked in Import Data: its files read, its metadata found without .zmetadata', async ({ page }) => {
    const r = await page.evaluate(async (READER) => {
        const { ZarrReader, localZarrStore } = await import(READER);
        // The folder's files as the picker gives them (path → File), but its consolidated metadata
        const base = '../fixtures/zarr/grid_v2.zarr';
        const meta = (await (await fetch(`${base}/.zmetadata`)).json()).metadata;
        const files = new Map();
        const add = async (key) => {
            const res = await fetch(`${base}/${key}`);
            if (res.ok) files.set(`data/grid_v2.zarr/${key}`, new File([await res.blob()], key.split('/').pop()));
        };
        for (const key of Object.keys(meta)) await add(key);
        for (const key of Object.keys(meta).filter((k) => k.endsWith('/.zarray'))) {
            const name = key.slice(0, -'/.zarray'.length);
            const { shape, chunks } = meta[key];
            const counts = shape.map((n, d) => Math.ceil(n / chunks[d]));
            const walk = async (d, idx) => {
                if (d === counts.length) return add(`${name}/${idx.join('.')}`);
                for (let i = 0; i < counts[d]; i++) await walk(d + 1, [...idx, i]);
            };
            await walk(0, []);
        }
        const zr = await ZarrReader.open(localZarrStore(files, 'data/grid_v2.zarr'));
        return {
            format: zr.format,
            names: zr.variables.map((v) => v.name).sort(),
            salt: Array.from(await zr.read('salt')),
            corner: Array.from(await zr.read('temp', { start: [2, 4, 6], count: [1, 1, 1] })),
        };
    }, READER);
    expect(r.format).toBe('zarr2');
    expect(r.names).toEqual(['be', 'big', 'gz', 'lat', 'lon', 'salt', 'temp', 'time']);
    expect(r.salt).toEqual(salt);
    expect(r.corner).toEqual([246]);
});

test('a zipped store read in place: keys at the root (ZipStore, stored), a folder zipped (deflated), ZIP64 records', async ({
    page,
}) => {
    const r = await page.evaluate(async (READER) => {
        const { ZarrReader, localZarrStore } = await import(READER);
        const { zipEntries } = await import('../../src/data/decoders/zipEntries.js');
        const { zarrStores } = await import('../../src/data/import/zarrStores.js');
        const zip = async (name) => zipEntries(await (await fetch(`../fixtures/zarr/${name}`)).blob());
        const v2 = await ZarrReader.open(localZarrStore(await zip('grid_v2.zarr.zip')));
        // Its keys under the store's folder, the folders' own entries left out
        const folder = await zip('trajectories.zarr.zip');
        const [store] = zarrStores(folder);
        const runs = await ZarrReader.open(localZarrStore(store.files));
        const v3 = await ZarrReader.open(localZarrStore(await zip('grid_v3_zip64.zip')));
        return {
            v2: v2.format,
            temp2: Array.from(await v2.read('temp')),
            salt: Array.from(await v2.read('salt')),
            keys: [...folder.keys()].slice(0, 3),
            root: store.root,
            lon: Array.from(await runs.read('lon', { start: [1, 0], count: [1, 3] })),
            v3: v3.format,
            temp3: Array.from(await v3.read('temp')),
            notZip: await zipEntries(new Blob(['a,b\n1,2\n'])).catch((err) => err.message),
        };
    }, READER);
    expect(r.v2).toBe('zarr2');
    expect(r.temp2).toEqual(cells([range(3), range(5), range(7)], temp2));
    expect(r.salt).toEqual(salt);
    expect(r.keys).toEqual(['trajectories.zarr/.zattrs', 'trajectories.zarr/.zgroup', 'trajectories.zarr/.zmetadata']);
    expect(r.root).toBe('trajectories.zarr');
    // Particle 1's first records: lon = 10 + p + 0.1k
    expect(r.lon).toEqual([11, 11.1, 11.2].map(Math.fround));
    expect(r.v3).toBe('zarr3');
    expect(r.temp3).toEqual(cells([range(3), range(5), range(7)], temp3));
    expect(r.notZip).toBe('Not a ZIP file (no end of central directory)');
});

test('what it cannot read is named when read, the other arrays still listed; windows outside refused', async ({
    page,
}) => {
    const r = await page.evaluate(async (READER) => {
        const { ZarrReader } = await import(READER);
        const json = (o) => new TextEncoder().encode(JSON.stringify(o));
        const array = (compressor, filters = null) => ({
            zarr_format: 2,
            shape: [4],
            chunks: [4],
            dtype: '<f4',
            compressor,
            fill_value: 'NaN',
            order: 'C',
            filters,
        });
        const metadata = {
            '.zgroup': { zarr_format: 2 },
            'a/.zarray': array(null),
            'a/.zattrs': { _ARRAY_DIMENSIONS: ['n'] },
            'z/.zarray': array({ id: 'lzma', preset: 1 }),
            'z/.zattrs': { _ARRAY_DIMENSIONS: ['n'] },
            'f/.zarray': array(null, [{ id: 'delta', dtype: '<f4' }]),
            'f/.zattrs': { _ARRAY_DIMENSIONS: ['n'] },
        };
        const files = {
            '.zmetadata': json({ zarr_consolidated_format: 1, metadata }),
            'a/0': new Uint8Array(new Float32Array([1, 2, 3, 4]).buffer),
            'z/0': new Uint8Array(8),
            'f/0': new Uint8Array(16),
        };
        // A store that cannot list itself, as over HTTP
        const zr = await ZarrReader.open({ get: async (key) => files[key] ?? null });
        const error = (p) =>
            p.then(
                () => 'read',
                (err) => err.message
            );
        return {
            names: zr.variables.map((v) => v.name).sort(),
            a: Array.from(await zr.read('a')),
            lzma: await error(zr.read('z')),
            filters: await error(zr.read('f')),
            outside: await error(zr.read('a', { start: [2], count: [3] })),
            missing: await error(zr.read('nothing')),
            unconsolidated: await error(ZarrReader.open({ get: async () => null })),
        };
    }, READER);
    expect(r.names).toEqual(['a', 'f', 'z']);
    expect(r.a).toEqual([1, 2, 3, 4]);
    expect(r.lzma).toBe('Zarr: z: compressor lzma not read yet');
    expect(r.filters).toBe('Zarr: f: filters delta not read yet');
    expect(r.outside).toBe('Zarr: a: window outside the array');
    expect(r.missing).toBe('No variable "nothing"');
    expect(r.unconsolidated).toBe('Zarr over HTTP: no consolidated metadata');
});
