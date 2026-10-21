/**
 * An ERDDAP stream's reads: a server error or a gateway timeout (500, 502,
 * 504) is tried once more, for coordinates and data alike: a slow request
 * through the proxy (CoastWatch goes through it) comes back 502; not ERDDAP's
 * "wait a minute" (its data source is down), which a second try cannot help.
 * An error reads in ERDDAP's own words. Coordinates are never read from or
 * kept in the response cache: a time axis grows.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const SRC = '../../src/data';

test.describe('ERDDAP reads', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('a server error is tried once more: coordinates and data', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPStreamLoader } = await import(`${src}/loaders/ERDDAPStreamLoader.js`);
            const answers = { coordinate: [502, 200], data: [504, 200], twice: [500, 500, 200] };
            const seen = [];
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const url = decodeURIComponent(String(input));
                const which = url.includes('/twice.json') ? 'twice' : url.endsWith('?depth') ? 'coordinate' : 'data';
                const status = answers[which].shift() ?? 200;
                seen.push(`${which} ${status}`);
                if (status !== 200) return new Response('error', { status });
                if (which !== 'data') return new Response(JSON.stringify({ table: { rows: [[0], [10], [50]] } }));
                const rows = [
                    [30, 10, 1],
                    [30, 11, 2],
                    [31, 10, 3],
                    [31, 11, 4],
                ];
                return new Response(JSON.stringify({ table: { columnNames: ['latitude', 'longitude', 'sst'], rows } }));
            };
            const loader = () => new ERDDAPStreamLoader({ requestDelayMs: 0, backoffBaseMs: 0 });
            const server = 'https://erddap.test/erddap';
            try {
                const depth = await loader().fetchCoordinate(server, 'retry', 'depth');
                const surface = await loader().fetchSurface({
                    serverUrl: server,
                    datasetId: 'retry',
                    variable: 'sst',
                    timeISO: null,
                    latMin: 30,
                    latMax: 31,
                    lonMin: 10,
                    lonMax: 11,
                    latStride: 1,
                    lonStride: 1,
                });
                let twice = null;
                try {
                    await loader().fetchCoordinate(server, 'twice', 'depth');
                } catch (err) {
                    twice = err.message;
                }
                return { depth, values: Array.from(surface.values), seen, twice };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        expect(r.depth).toEqual([0, 10, 50]);
        expect(r.values).toEqual([1, 2, 3, 4]);
        expect(r.seen).toEqual(['coordinate 502', 'coordinate 200', 'data 504', 'data 200', 'twice 500', 'twice 500']);
        // Once more only: a second error answer stops, naming the read
        expect(r.twice).toMatch(/^fetchCoordinate\(depth\) HTTP 500/);
    });

    test("ERDDAP's 'wait a minute' is not tried again; an error reads in ERDDAP's own words", async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPStreamLoader } = await import(`${src}/loaders/ERDDAPStreamLoader.js`);
            // An ERDDAP error answer: its status and body
            const erddap = (code, message) => [code, `Error {\n    code=${code};\n    message="${message}";\n}\n`];
            const answers = {
                // NCEI's answer, after ~32 s, when the dataset's data source is down
                data: erddap(
                    500,
                    'Internal Server Error: There was a (temporary?) problem.  Wait a minute, then try again.  ' +
                        '(In a browser, click the Reload button.)\n(ERROR from data source: java.lang.RuntimeException: ' +
                        'ERROR in getPrimitiveArrays for query=?sst\nConnection cannot be opened)'
                ),
                time: erddap(404, 'Not Found: Currently unknown datasetID=gone'),
                depth: erddap(400, 'Bad Request: Query error: Unrecognized variable=\\"x\\"'),
            };
            const seen = [];
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const url = String(input);
                const which = url.endsWith('?time') ? 'time' : url.endsWith('?depth') ? 'depth' : 'data';
                seen.push(which);
                const [status, body] = answers[which];
                return new Response(body, { status });
            };
            const loader = new ERDDAPStreamLoader({ requestDelayMs: 0, backoffBaseMs: 0 });
            const server = 'https://erddap.test/erddap';
            const failure = (read) =>
                read.then(
                    () => null,
                    (err) => ({ message: err.message, status: err.httpStatus, body: err.responseBody })
                );
            try {
                const data = await failure(
                    loader.fetchSurface({
                        serverUrl: server,
                        datasetId: 'X',
                        variable: 'sst',
                        timeISO: null,
                        latMin: 30,
                        latMax: 30,
                        lonMin: 10,
                        lonMax: 10,
                        latStride: 1,
                        lonStride: 1,
                    })
                );
                const time = await failure(loader.fetchCoordinate(server, 'gone', 'time'));
                const depth = await failure(loader.fetchCoordinate(server, 'X', 'depth'));
                return { data, time: time?.message, depth: depth?.message, seen, wait: answers.data[1] };
            } finally {
                window.fetch = origFetch;
            }
        }, SRC);
        // Asked once: a second try cannot help while the data source is down
        expect(r.seen).toEqual(['data', 'time', 'depth']);
        expect(r.data.message).toBe('HTTP 500: There was a (temporary?) problem. Wait a minute, then try again.');
        // The dialog's details keep the whole answer
        expect(r.data.status).toBe(500);
        expect(r.data.body).toBe(r.wait);
        expect(r.time).toBe('fetchCoordinate(time) HTTP 404: Currently unknown datasetID=gone');
        expect(r.depth).toBe('fetchCoordinate(depth) HTTP 400: Query error: Unrecognized variable="x"');
    });

    test('coordinates never go through the response cache: a time axis grows', async ({ page }) => {
        const r = await page.evaluate(async (src) => {
            const { ERDDAPStreamLoader } = await import(`${src}/loaders/ERDDAPStreamLoader.js`);
            const { erddapResponseCache } = await import(`${src}/cache/ERDDAPResponseCache.js`);
            const cacheUse = [];
            const query = (url) => decodeURIComponent(url).split('?')[1];
            erddapResponseCache.get = async (url) => void cacheUse.push(`get ${query(url)}`);
            erddapResponseCache.put = async (url) => void cacheUse.push(`put ${query(url)}`);
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const table = String(input).endsWith('?time')
                    ? { rows: [['2026-10-20T00:00:00Z'], ['2026-10-21T00:00:00Z']] }
                    : { columnNames: ['latitude', 'longitude', 'sst'], rows: [[30, 10, 1]] };
                return new Response(JSON.stringify({ table }));
            };
            try {
                const loader = new ERDDAPStreamLoader({ requestDelayMs: 0 });
                const server = 'https://erddap.test/erddap';
                const times = await loader.fetchCoordinate(server, 'X', 'time');
                await loader.fetchCoordinate(server, 'X', 'time');
                await loader.fetchSurface({
                    serverUrl: server,
                    datasetId: 'X',
                    variable: 'sst',
                    timeISO: null,
                    latMin: 30,
                    latMax: 30,
                    lonMin: 10,
                    lonMax: 10,
                    latStride: 1,
                    lonStride: 1,
                });
                return { times, cacheUse };
            } finally {
                window.fetch = origFetch;
                delete erddapResponseCache.get;
                delete erddapResponseCache.put;
            }
        }, SRC);
        expect(r.times).toEqual(['2026-10-20T00:00:00Z', '2026-10-21T00:00:00Z']);
        // Only the data request went through the cache
        expect(r.cacheUse).toEqual(['get sst[(30):1:(30)][(10):1:(10)]', 'put sst[(30):1:(30)][(10):1:(10)]']);
    });
});
