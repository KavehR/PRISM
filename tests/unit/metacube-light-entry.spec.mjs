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

test("MetaCube's rows in project files: the network by its source and id, the project by its .mgp", async ({
    page,
}) => {
    await harness(page);
    const r = await page.evaluate(async () => {
        await import('../../plugins/metacube/index.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { saveEntry, entryDataset } = await import('../../src/project/DatasetEntries.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const network = new Dataset({
            name: 'Carbon metabolism',
            dataSpec: 'kegg-network',
            dataSource: { type: 'network', source: 'kegg', id: 'map01200' },
            dataMetadata: { group: 'KEGG Metabolic Network' },
            visualization: { opacity: 1, pipeOpacity: 0.2 },
        });
        // A project row while MetaCube is not open (an older file's record): no .mgp to carry
        const project = new Dataset({
            name: 'Legionella',
            dataSpec: 'metagenome',
            dataMetadata: { group: 'Metacube' },
        });
        const networkEntry = saveEntry(network);
        const projectEntry = saveEntry(project);
        const back = entryDataset(networkEntry);
        return {
            networkEntry,
            projectAssets: projectEntry.assets ?? null,
            projectSource: projectEntry.source,
            back: { id: back.id, source: back.dataSource, pipes: back.visualization.pipeOpacity },
            projectBack: entryDataset(projectEntry)._localData,
            // Its rows are not map layers: MetaCube reopens them itself
            layers: ['kegg-network', 'metagenome'].map((id) => [
                !!typeRegistry.get(id).createLayer,
                !!typeRegistry.get(id).reopen,
            ]),
        };
    });
    expect(r.networkEntry).toMatchObject({
        type: 'kegg-network',
        name: 'Carbon metabolism',
        source: {
            dataSource: { type: 'network', source: 'kegg', id: 'map01200' },
            dataMetadata: { group: 'KEGG Metabolic Network' },
        },
        state: { visible: true, compound_opacity: 1, pipe_opacity: 0.2 },
    });
    expect(r.networkEntry.assets).toBeUndefined();
    expect(r.projectAssets).toBeNull();
    expect(r.projectSource).toEqual({ dataMetadata: { group: 'Metacube' } });
    expect(r.back).toEqual({
        id: r.networkEntry.id,
        source: { type: 'network', source: 'kegg', id: 'map01200' },
        pipes: 0.2,
    });
    expect(r.projectBack).toBeNull();
    expect(r.layers).toEqual([
        [false, true],
        [false, true],
    ]);
});
