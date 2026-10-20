/**
 * An ERDDAP server's dataset list holds every grid dataset it has (the ones
 * a stream reads, through griddap): its allDatasets table, past the 1,000
 * rows its dataset list (info/index.json) answers by default; on a server
 * without that table, every row of the dataset list, its tables left out.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const LOADER = '../../src/data/loaders/ERDDAPLoader.js';
const BASE = 'https://erddap.test/erddap';
const GRIDS_TABLE = `${BASE}/tabledap/allDatasets.json?datasetID,title,institution&dataStructure="grid"`;
const EVERY_ROW = `${BASE}/info/index.json?page=1&itemsPerPage=1000000000`;

/**
 * Read the catalogue of a fake ERDDAP server: `grids` grid and `tables`
 * table datasets in title order (tables between the first grids), with or
 * without its allDatasets table; no answer at all (`unreachable`), or the
 * proxy's 502 for a server it cannot reach (`badGateway`).
 * Returns the loader's list (or its error) and the URLs it asked.
 */
const readCatalog = (page, server) =>
    page.evaluate(
        async ({ loader, base, server }) => {
            const { ERDDAPLoader } = await import(loader);
            const rows = [];
            for (let i = 0; i < Math.max(server.grids, server.tables); i++) {
                if (i < server.grids) rows.push({ id: `g${i}`, title: `Dataset ${i} grid`, grid: true });
                if (i < server.tables) rows.push({ id: `t${i}`, title: `Dataset ${i} table`, grid: false });
            }
            const all = [{ id: 'allDatasets', title: '* The List of All Active Datasets *', grid: false }, ...rows];
            const reply = (json) => new Response(JSON.stringify(json), { status: 200 });
            const error = (message) =>
                new Response(`Error {\n    code=404;\n    message="Not Found: ${message}";\n}\n`, {
                    status: 404,
                    statusText: 'Not Found',
                });
            const asked = [];
            const origFetch = window.fetch;
            window.fetch = async (input) => {
                const url = decodeURIComponent(String(input));
                asked.push(url);
                if (server.unreachable) throw new TypeError('Failed to fetch');
                if (server.badGateway) return new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' });
                if (url.startsWith(`${base}/tabledap/allDatasets.json?`)) {
                    if (!server.allDatasets) return error('Currently unknown datasetID=allDatasets');
                    const picked = url.includes('&dataStructure="grid"') ? all.filter((r) => r.grid) : all;
                    if (!picked.length) return error('Your query produced no matching results. (nRows = 0)');
                    return reply({
                        table: {
                            columnNames: ['datasetID', 'title', 'institution'],
                            rows: picked.map((r) => [r.id, r.title, 'Lab']),
                        },
                    });
                }
                if (url.startsWith(`${base}/info/index.json`)) {
                    // A page of 1,000 rows unless the request asks for more
                    const perPage = Number(/itemsPerPage=(\d+)/.exec(url)?.[1] ?? 1000);
                    return reply({
                        table: {
                            columnNames: ['griddap', 'tabledap', 'Title', 'Summary', 'Institution', 'Dataset ID'],
                            rows: all
                                .slice(0, perPage)
                                .map((r) => [
                                    r.grid ? `${base}/griddap/${r.id}` : '',
                                    r.grid ? '' : `${base}/tabledap/${r.id}`,
                                    r.title,
                                    '',
                                    'Lab',
                                    r.id,
                                ]),
                        },
                    });
                }
                return error(`no such page ${url}`);
            };
            try {
                const list = await new ERDDAPLoader().fetchCatalog(base);
                return { list, asked };
            } catch (err) {
                return { error: err.message, asked };
            } finally {
                window.fetch = origFetch;
            }
        },
        { loader: LOADER, base: BASE, server }
    );

test.describe('ERDDAP catalogue', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    });

    test('every grid dataset, past the first 1,000 rows, in one request', async ({ page }) => {
        const r = await readCatalog(page, { grids: 1500, tables: 300, allDatasets: true });
        expect(r.asked).toEqual([GRIDS_TABLE]);
        expect(r.list.length).toBe(1500);
        expect(r.list[0]).toEqual({ id: 'g0', title: 'Dataset 0 grid', institution: 'Lab' });
        expect(r.list.at(-1).id).toBe('g1499');
        expect(r.list.filter((d) => !d.id.startsWith('g'))).toEqual([]);
    });

    test('a server without the allDatasets table: every row of its dataset list, tables left out', async ({ page }) => {
        const r = await readCatalog(page, { grids: 1100, tables: 200, allDatasets: false });
        expect(r.asked).toEqual([GRIDS_TABLE, EVERY_ROW]);
        expect(r.list.length).toBe(1100);
        expect(r.list.at(-1).id).toBe('g1099');
        expect(r.list.filter((d) => !d.id.startsWith('g'))).toEqual([]);
    });

    test('a server with no grid lists none, without reading its dataset list', async ({ page }) => {
        const r = await readCatalog(page, { grids: 0, tables: 50, allDatasets: true });
        expect(r.asked).toEqual([GRIDS_TABLE]);
        expect(r.list).toEqual([]);
    });

    test('a server that does not answer, or that the proxy cannot reach, fails at the first request', async ({
        page,
    }) => {
        const silent = await readCatalog(page, { grids: 10, tables: 0, unreachable: true });
        expect(silent.asked).toEqual([GRIDS_TABLE]);
        expect(silent.error).toBe('Failed to fetch');
        const gateway = await readCatalog(page, { grids: 10, tables: 0, badGateway: true });
        expect(gateway.asked).toEqual([GRIDS_TABLE]);
        expect(gateway.error).toBe('ERDDAP server returned 502: Bad Gateway');
    });
});
