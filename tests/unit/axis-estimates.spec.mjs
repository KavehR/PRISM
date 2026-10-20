/**
 * H17c: sizes come from the fetched axes — the DDS lengths and ERDDAP's
 * .info nValues are on the canonical axes, and ERDDAP's check before a
 * request counts cells by the axes' spacing and the strides (not an assumed
 * 0.125° grid).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const SRC = '../../src/data';

test.describe('axis estimates', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('canonical axes carry their number of values: DDS lengths, ERDDAP nValues', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { OPeNDAPAdapter } = await import(`${src}/adapters/OPeNDAPAdapter.js`);
            const { ERDDAPAdapter } = await import(`${src}/adapters/ERDDAPAdapter.js`);
            const dds = `Dataset {
    Float32 lat[lat = 4321];
    Float32 lon[lon = 8641];
    Float32 sst[lat = 4321][lon = 8641];
} x;`;
            const das = (wrap) => `Attributes {
    ${wrap('lat')} {
        String units "degrees_north";
        Float64 actual_range -90.0, 90.0;
    }
    ${wrap('lon')} {
        String units "degrees_east";
        Float64 actual_range -180.0, 180.0;
    }
}`;
            const dap = new OPeNDAPAdapter();
            dap._fetchText = async (url) => (url.endsWith('.dds') ? dds : das((n) => n));
            await dap.fetchParameters('', 'https://dap.test/x');
            const dapAxes = (await dap.fetchCanonicalInfo('', 'https://dap.test/x')).axes;

            const rows = [
                ['dimension', 'latitude', '', 'double', 'nValues=4320, evenlySpaced=true, averageSpacing=0.0417'],
                ['attribute', 'latitude', 'units', 'String', 'degrees_north'],
                ['dimension', 'longitude', '', 'double', 'nValues=8640, evenlySpaced=true, averageSpacing=0.0417'],
                ['attribute', 'longitude', 'units', 'String', 'degrees_east'],
                ['variable', 'sst', '', 'float', 'latitude, longitude'],
            ];
            const info = {
                table: { columnNames: ['Row Type', 'Variable Name', 'Attribute Name', 'Data Type', 'Value'], rows },
            };
            const origFetch = window.fetch;
            window.fetch = async (input) =>
                String(input).endsWith('.das')
                    ? new Response(das((n) => (n === 'lat' ? 'latitude' : 'longitude')))
                    : new Response(JSON.stringify(info));
            try {
                const erddap = new ERDDAPAdapter();
                await erddap.fetchParameters('https://erddap.test/erddap', 'X');
                const erddapAxes = (await erddap.fetchCanonicalInfo('https://erddap.test/erddap', 'X')).axes;
                return {
                    dap: [dapAxes.lat.size, dapAxes.lon.size],
                    erddap: [erddapAxes.lat.size, erddapAxes.lon.size],
                };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r).toEqual({ dap: [4321, 8641], erddap: [4320, 8640] });
    });

    test('ERDDAP checks a request’s size by its axes’ spacing and strides before sending it', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPStreamLoader } = await import(`${src}/loaders/ERDDAPStreamLoader.js`);
            let requests = 0;
            const origFetch = window.fetch;
            window.fetch = async () => {
                requests++;
                const columnNames = ['time', 'depth', 'latitude', 'longitude', 'temp'];
                return new Response(JSON.stringify({ table: { columnNames, rows: [] } }));
            };
            // A 10° × 10° box of a 1/120° grid, 40 levels: 1201 × 1201 × 40 cells at stride 1
            const depthValues = Array.from({ length: 40 }, (_, i) => i * 10);
            const args = (stride) => ({
                serverUrl: 'https://erddap.test/erddap',
                datasetId: `X${stride}`,
                variable: 'temp',
                timeISO: '2020-01-01T00:00:00Z',
                depthValues,
                depthIndices: depthValues.map((_, i) => i),
                latMin: 30,
                latMax: 40,
                lonMin: 0,
                lonMax: 10,
                latStride: stride,
                lonStride: stride,
                latSpacing: 1 / 120,
                lonSpacing: 1 / 120,
            });
            const loader = new ERDDAPStreamLoader({ requestDelayMs: 0 });
            try {
                let refused = null;
                try {
                    await loader.stream(args(1));
                } catch (err) {
                    refused = { message: err.message, estimatedBytes: err.estimatedBytes };
                }
                const sentBefore = requests;
                await loader.stream(args(10));
                return { refused, sentBefore, sentAfter: requests };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r.refused.message).toMatch(/too large/);
        expect(r.refused.estimatedBytes).toBe(1201 * 1201 * 40 * 4);
        expect(r.sentBefore).toBe(0);
        expect(r.sentAfter).toBe(1);
    });

    test('a 2-D surface request is checked too: ERDDAP by its spacing, OPeNDAP by its coordinates', async ({
        page,
    }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPStreamLoader } = await import(`${src}/loaders/ERDDAPStreamLoader.js`);
            const { OPeNDAPStreamLoader } = await import(`${src}/loaders/OPeNDAPStreamLoader.js`);
            // A 10° × 10° box of a 1/1200° grid: 12001 × 12001 cells at stride 1
            const axis = (from) => Array.from({ length: 12001 }, (_, i) => from + i / 1200);
            const sent = [];
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const url = decodeURIComponent(String(input));
                const coord = url.match(/\.ascii\?(lat|lon)$/)?.[1];
                if (coord)
                    return new Response(`${coord}[${coord} = 12001]\n${axis(coord === 'lat' ? 30 : 0).join(', ')}\n`);
                sent.push(url);
                const columnNames = ['time', 'latitude', 'longitude', 'sst'];
                return new Response(JSON.stringify({ table: { columnNames, rows: [] } }));
            };
            const box = (stride) => ({
                serverUrl: 'https://grid.test/x',
                datasetId: `https://grid.test/x${stride}`,
                variable: 'sst',
                timeISO: null,
                latMin: 30,
                latMax: 40,
                lonMin: 0,
                lonMax: 10,
                latStride: stride,
                lonStride: stride,
                latSpacing: 1 / 1200,
                lonSpacing: 1 / 1200,
            });
            const attempt = async (loader, args) => {
                try {
                    await loader.fetchSurface(args);
                    return null;
                } catch (err) {
                    return err.budgetBytes ? { message: err.message, estimatedBytes: err.estimatedBytes } : null;
                }
            };
            try {
                const erddap = new ERDDAPStreamLoader({ requestDelayMs: 0 });
                const dap = new OPeNDAPStreamLoader({ requestDelayMs: 0, axes: { lat: 'lat', lon: 'lon' } });
                const refused = [await attempt(erddap, box(1)), await attempt(dap, box(1))];
                const sentBefore = sent.length;
                const passed = [await attempt(erddap, box(100)), await attempt(dap, box(100))];
                return { refused, sentBefore, passed, sentAfter: sent.length };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        for (const refused of r.refused) {
            expect(refused.message).toMatch(/^Surface subset too large/);
            expect(refused.estimatedBytes).toBe(12001 * 12001 * 4);
        }
        expect(r.sentBefore).toBe(0);
        expect(r.passed).toEqual([null, null]);
        expect(r.sentAfter).toBe(2);
    });
});
