/**
 * MetaCube starts quietly: its light entry (plugins/metacube/index.js, what
 * PRISM loads at start) brings its types and menu items and nothing else of
 * MetaCube; its other modules act on the page only once started (start.js).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__metacube-harness.html`;
const IMPORTS = importsFor('../../');
const PLUGIN = '/plugins/metacube/';
// Names MetaCube puts on window once started: state shims, profiler copies
const NAMES = ['currentProject', 'selection', 'rebuildGeometry', '__PROF', 'selectElement'];

async function harness(page) {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    // The mega-graph's KEGG categories go through the CORS proxy: stay off the network
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    const requested = [];
    page.on('request', (r) => {
        const path = new URL(r.url()).pathname;
        if (path.includes(PLUGIN)) requested.push(path.split(PLUGIN)[1]);
    });
    await page.goto(HARNESS_URL);
    return requested;
}

test('the light entry brings the types and menu items, nothing else of MetaCube', async ({ page }) => {
    const requested = await harness(page);
    const r = await page.evaluate(async (names) => {
        const { menuItems } = await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        return {
            types: ['kegg-network', 'metagenome'].map((id) => !!typeRegistry.get(id)),
            menus: Object.keys(menuItems),
            examples: menuItems.examples.filter((e) => e.label).length,
            names: names.filter((k) => k in window),
            sheets: document.styleSheets.length,
        };
    }, NAMES);
    expect(r.types).toEqual([true, true]);
    expect(r.menus).toEqual(['project', 'create', 'examples', 'megaGraph']);
    expect(r.examples).toBe(5);
    expect(r.names).toEqual([]);
    expect(r.sheets).toBe(0);
    expect(requested).toEqual(['index.js']);
});

test('MetaCube acts on the page only once started', async ({ page }) => {
    const requested = await harness(page);
    const imported = await page.evaluate(async (names) => {
        await import('../../plugins/metacube/MGS.2.GUI.js');
        return { names: names.filter((k) => k in window), divs: document.body.children.length };
    }, NAMES);
    expect(imported).toEqual({ names: [], divs: 0 });
    expect(requested.filter((p) => !p.endsWith('.js'))).toEqual([]);

    const started = await page.evaluate(async (names) => {
        const { start } = await import('../../plugins/metacube/start.js');
        await start();
        const { MC } = await import('../../plugins/metacube/MGS.2.state.js');
        return {
            names: names.filter((k) => k in window),
            catalogs: [!!MC.data.pathwaysDescription, !!MC.data.reactionsDescription],
            project: MC.data.currentProject?.constructor.name,
        };
    }, NAMES);
    expect(started).toEqual({ names: NAMES, catalogs: [true, true], project: 'MCProject' });
    expect(requested.filter((p) => p.startsWith('data/'))).toEqual(
        expect.arrayContaining(['data/kegg_pathways.json', 'data/kegg_reactions.json', 'data/kegg_mega_graph.json'])
    );
});
