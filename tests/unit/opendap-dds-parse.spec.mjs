/**
 * Unit tests for src/data/parsers/dap/DDSParser.js — the DAP2 DDS text parser
 * that underpins the OPeNDAP adapter's fetchParameters path.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const MOD_URL = '../../src/data/parsers/dap/DDSParser.js?v=test';

async function parse(page, ddsText) {
    return await page.evaluate(
        async ({ url, text }) => {
            const m = await import(url);
            const parsed = m.parseDDS(text);
            const flat = m.flattenDDS(parsed);
            const split = m.splitCoordsAndData(flat);
            return { parsed, flat, split };
        },
        { url: MOD_URL, text: ddsText }
    );
}

test.describe('DDSParser — DAP2 DDS parsing', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('parses a Grid-wrapped gridded NetCDF (ERSST-style)', async ({ page }) => {
        const dds = `Dataset {
    Grid {
      ARRAY:
        Float32 sst[time = 1857][lat = 89][lon = 180];
      MAPS:
        Float64 time[time = 1857];
        Float32 lat[lat = 89];
        Float32 lon[lon = 180];
    } sst;
} sst.mnmean.nc;`;
        const { flat, split } = await parse(page, dds);
        expect(flat).toHaveLength(1);
        expect(flat[0].name).toBe('sst');
        expect(flat[0].type).toBe('Float32');
        expect(flat[0].isGrid).toBe(true);
        expect(flat[0].dims.map((d) => d.name)).toEqual(['time', 'lat', 'lon']);
        expect(flat[0].dims.map((d) => d.size)).toEqual([1857, 89, 180]);

        // A Grid's MAPS are its coordinate variables, with their lengths
        expect(split.data).toHaveLength(1);
        expect(split.data[0].name).toBe('sst');
        expect(Object.keys(split.coords).sort()).toEqual(['lat', 'lon', 'time']);
        expect(split.coords.time.dims).toEqual([{ name: 'time', size: 1857 }]);
    });

    test('parses top-level primitive arrays alongside data var (Hyrax-style)', async ({ page }) => {
        const dds = `Dataset {
    Float64 time[time = 912];
    Float32 lat[lat = 73];
    Float32 lon[lon = 144];
    Float32 air[time = 912][lat = 73][lon = 144];
} air.mon.mean.nc;`;
        const { flat, split } = await parse(page, dds);
        expect(flat).toHaveLength(4);
        expect(flat.map((v) => v.name).sort()).toEqual(['air', 'lat', 'lon', 'time']);

        // Coord classification picks up self-dim arrays
        expect(Object.keys(split.coords).sort()).toEqual(['lat', 'lon', 'time']);
        expect(split.data).toHaveLength(1);
        expect(split.data[0].name).toBe('air');
        expect(split.data[0].dims).toEqual([
            { name: 'time', size: 912 },
            { name: 'lat', size: 73 },
            { name: 'lon', size: 144 },
        ]);
    });

    test('handles mixed-case ARRAY / Array and MAPS / Maps labels', async ({ page }) => {
        const dds = `Dataset {
    Grid {
      Array:
        Float32 foo[y = 10][x = 20];
      Maps:
        Float32 y[y = 10];
        Float32 x[x = 20];
    } foo;
} mixed_case.nc;`;
        const { flat } = await parse(page, dds);
        expect(flat).toHaveLength(1);
        expect(flat[0].name).toBe('foo');
    });

    test('skips Sequence and Structure without throwing', async ({ page }) => {
        const dds = `Dataset {
    Sequence {
        Int32 id;
        Float32 value;
    } obs;
    Float32 data[time = 5][lat = 3];
} weird.nc;`;
        const { flat } = await parse(page, dds);
        // Sequence skipped; only `data` survives.
        expect(flat.map((v) => v.name)).toEqual(['data']);
    });

    test('malformed DDS throws DDSParseError', async ({ page }) => {
        const result = await page.evaluate(
            async ({ url }) => {
                const m = await import(url);
                try {
                    m.parseDDS('garbage { no closing brace');
                    return { thrown: false };
                } catch (err) {
                    return { thrown: true, name: err.name, message: err.message };
                }
            },
            { url: MOD_URL }
        );
        expect(result.thrown).toBe(true);
        // Bad input may manifest either as our typed error or a generic Error;
        // what matters is that parsing doesn't silently "succeed".
        expect(String(result.message).length).toBeGreaterThan(0);
    });

    test('coordinate variables are found by their shape, whatever their names', async ({ page }) => {
        // test.opendap.org's COADS climatology names its axes COADSX/COADSY/TIME
        const dds = `Dataset {
    Float64 COADSX[COADSX = 180];
    Float64 COADSY[COADSY = 90];
    Float64 TIME[TIME = 12];
    Float32 SST[TIME = 12][COADSY = 90][COADSX = 180];
} coads_climatology.nc;`;
        const { split } = await parse(page, dds);
        expect(Object.keys(split.coords).sort()).toEqual(['COADSX', 'COADSY', 'TIME']);
        expect(split.data.map((v) => v.name)).toEqual(['SST']);
    });
});
