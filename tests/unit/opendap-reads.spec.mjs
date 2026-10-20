/**
 * An OPeNDAP stream reads each coordinate once: the loaders of a stream (the
 * panel's, the probe's, the frames') share every coordinate read, one still
 * in progress included. A server error or a gateway timeout (500, 502, 504)
 * is tried once more, for coordinates and data alike: HYCOM sometimes answers
 * 500, and a slow request through the proxy comes back 502.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const SRC = '../../src/data';

test.describe('OPeNDAP reads', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('loaders share each coordinate read, one in progress too', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { OPeNDAPStreamLoader } = await import(`${src}/loaders/OPeNDAPStreamLoader.js`);
            const reads = [];
            const origFetch = window.fetch;
            window.fetch = async (url) => {
                reads.push(decodeURIComponent(String(url)));
                await new Promise((res) => setTimeout(res, 50));
                return new Response('lat[lat = 3]\n30.0, 35.0, 40.0\n');
            };
            try {
                const make = () => new OPeNDAPStreamLoader({ requestDelayMs: 0, axes: { lat: 'lat', lon: 'lon' } });
                const dataset = 'https://dap.test/shared';
                // Two loaders at once (the second while the first read is on its way), then a third later
                const [a, b] = await Promise.all([
                    make().fetchCoordinate('', dataset, 'lat'),
                    make().fetchCoordinate('', dataset, 'lat'),
                ]);
                const c = await make().fetchCoordinate('', dataset, 'lat');
                return { values: [a, b, c], reads };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r.values).toEqual([
            [30, 35, 40],
            [30, 35, 40],
            [30, 35, 40],
        ]);
        expect(r.reads).toEqual(['https://dap.test/shared.ascii?lat']);
    });

    test('a server error is tried once more: coordinates and data', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { OPeNDAPStreamLoader } = await import(`${src}/loaders/OPeNDAPStreamLoader.js`);
            const answers = {
                coordinate: [500, 200],
                lon: [200],
                data: [502, 200],
                twice: [504, 504, 200],
            };
            const seen = [];
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const url = decodeURIComponent(String(input));
                const which = url.includes('twice')
                    ? 'twice'
                    : url.endsWith('?lat')
                      ? 'coordinate'
                      : url.endsWith('?lon')
                        ? 'lon'
                        : 'data';
                const status = answers[which].shift() ?? 200;
                seen.push(`${which} ${status}`);
                if (status !== 200) return new Response('error', { status });
                if (which === 'coordinate') return new Response('lat[lat = 2]\n30.0, 31.0\n');
                if (which === 'lon') return new Response('lon[lon = 2]\n10.0, 11.0\n');
                return new Response('sst.sst[lat = 2][lon = 2]\n[0], 1.0, 2.0\n[1], 3.0, 4.0\n');
            };
            const loader = () =>
                new OPeNDAPStreamLoader({ requestDelayMs: 0, backoffBaseMs: 0, axes: { lat: 'lat', lon: 'lon' } });
            const box = (datasetId) => ({
                serverUrl: '',
                datasetId,
                variable: 'sst',
                timeISO: null,
                latMin: 30,
                latMax: 31,
                lonMin: 10,
                lonMax: 11,
                latStride: 1,
                lonStride: 1,
            });
            try {
                const surface = await loader().fetchSurface(box('https://dap.test/retry'));
                let twice = null;
                try {
                    await loader().fetchCoordinate('', 'https://dap.test/twice', 'lat');
                } catch (err) {
                    twice = err.message;
                }
                return { values: Array.from(surface.values), seen, twice };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r.values).toEqual([1, 2, 3, 4]);
        expect(r.seen).toEqual([
            'coordinate 500',
            'coordinate 200',
            'lon 200',
            'data 502',
            'data 200',
            'twice 504',
            'twice 504',
        ]);
        expect(r.twice).toMatch(/504/);
    });
});
