/**
 * MetaCube's MetaSON view and its rows in the Outliner (Kaveh 2026-11-02): a
 * network's row sits in its source's folder (KEGG, Reactome, STRING); the
 * view's header stays while a MetaCube-view hover shows a reaction's
 * neighbourhood (a KEGG map's only). A selection — in the MetaCube view, the
 * Outliner or the MetaSON view — locks the view until an empty click in
 * either view: one reaction, its neighbourhood; a node, it and its neighbours
 * lit, the rest dimmed; a box right below the header names it. A network row
 * hovered in the Outliner lights its node there. Off the network: KEGG's
 * Carbon metabolism (3 compounds, 2 reactions) and Reactome stood in.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

test.setTimeout(180000);

// A stand-in for KEGG's Carbon metabolism map (map01200): 3 compounds, 2 reactions, 1 pathway
const KEGG_CONF = [
    'rect (0,0) (400,300)\t/kegg-bin/show_pathway?map00010\tmap00010: Glycolysis / Gluconeogenesis',
    'filled_circ (100,100) 4\t/dbget-bin/www_bget?C00022\tC00022 (Pyruvate)',
    'filled_circ (200,100) 4\t/dbget-bin/www_bget?C00024\tC00024 (Acetyl-CoA)',
    'filled_circ (300,100) 4\t/dbget-bin/www_bget?C00074\tC00074 (Phosphoenolpyruvate)',
    'line (100,100,200,100) 1\t/dbget-bin/www_bget?R00209\t1.2.4.1',
    'line (300,100,100,100) 1\t/dbget-bin/www_bget?R00200\t2.7.1.40',
].join('\n');
const KEGG_BRITE = ['A09100 Metabolism', 'B  Carbohydrate metabolism', 'C    00010  Glycolysis / Gluconeogenesis'].join(
    '\n'
);
// A stand-in for Reactome's Metabolism (R-HSA-1430728): 2 sub-pathways, 3 reactions
const REACTOME = [
    { stId: 'R-HSA-71387', displayName: 'Metabolism of carbohydrates', className: 'Pathway', eventOf: [{ stId: 'R-HSA-1430728' }] },
    { stId: 'R-HSA-70171', displayName: 'Glycolysis', className: 'Reaction', eventOf: [{ stId: 'R-HSA-71387' }] },
    { stId: 'R-HSA-70263', displayName: 'Gluconeogenesis', className: 'Reaction', eventOf: [{ stId: 'R-HSA-71387' }] },
    { stId: 'R-HSA-556833', displayName: 'Metabolism of lipids', className: 'Pathway', eventOf: [{ stId: 'R-HSA-1430728' }] },
    { stId: 'R-HSA-8978868', displayName: 'Fatty acid metabolism', className: 'Reaction', eventOf: [{ stId: 'R-HSA-556833' }] },
];

/** prism-app booted, off the network (KEGG through the proxy, Reactome stood in): its console errors */
async function boot(page) {
    await page.route('**/api/cors-proxy.php/**', (route) => {
        const url = decodeURIComponent(route.request().url());
        const body = url.includes('/get/map01200/conf') ? KEGG_CONF : url.includes('br:br08901') ? KEGG_BRITE : '';
        return route.fulfill({ contentType: 'text/plain', body });
    });
    await page.route('https://reactome.org/**', (route) => route.fulfill({ json: REACTOME }));
    // Legionella's species without sampling sites or records: no row of them
    await standInNcbi(page);
    await standInOrganismSources(page);
    const errors = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () =>
            !!window.APP?.menuBar &&
            !!window.APP?.controlFactory &&
            !!document.querySelector('#outliner-panel .fancytree-title'),
        null,
        { timeout: 90000 }
    );
    return errors;
}

/** A MetaCube menu item, by its label (the last of that name: Reactome's Metabolism follows KEGG's) */
function menu(page, label) {
    return page.evaluate((text) => {
        const items = [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')];
        items.filter((el) => el.firstChild?.textContent === text).pop().click();
    }, label);
}

/** Legionella, then the stand-in Carbon metabolism map, through MetaCube's Examples menu */
async function openBoth(page) {
    await menu(page, 'Legionella — 5-Strain Venn Analysis');
    await page.waitForFunction(() => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome', null, {
        timeout: 60000,
    });
    await menu(page, 'Carbon metabolism');
    await page.waitForFunction(
        () => window.APP.projectManager.getActiveDataset()?.dataSpec === 'kegg-network' && !!window.APP.keggRenderer,
        null,
        { timeout: 60000 }
    );
}

/** The MetaSON view: its header, its lock's box (first line), its nodes' opacities (or how many), the MetaCube selection */
const metason = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const box = document.querySelector('.mc-son-lock');
        const mesh = MC.scene.keggCubes?.children?.[0];
        const attr = mesh?.geometry.getAttribute('instancedOpacity');
        const ids = mesh?.userData.compoundIds || [];
        return {
            header: window.APP.keggPanel._titleSpan.textContent,
            box: box && box.style.display !== 'none' ? box.innerText.split('\n')[0] : null,
            nodes: ids.length > 3 ? ids.length : Object.fromEntries(ids.map((id, i) => [id, Math.round(attr.array[i] * 100) / 100])),
            selected: MC.selection._selectionIndex?.size || 0,
        };
    });

/** Reaction R00209 selected in the MetaCube view (its cube's node, as a click there) */
const selectR00209 = (page) =>
    page.evaluate(async () => {
        const tree = $('#sceneGraphTree').fancytree('getTree');
        const node = tree.findFirst((n) => /\|R00209/.test(n.key));
        const { selectFromOutliner } = await import('./plugins/metacube/MGS.2.geometry.js');
        selectFromOutliner(node.key, 'replace');
    });

/** On screen: the MetaSON view's nodes, and an empty spot of it */
const metasonSpots = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const THREE = await import('three');
        const panel = window.APP.keggPanel;
        const mesh = MC.scene.keggCubes.children[0];
        const r = panel.canvas.getBoundingClientRect();
        const m = new THREE.Matrix4();
        const v = new THREE.Vector3();
        const spots = { empty: { x: r.left + 12, y: r.bottom - 12 } };
        mesh.userData.compoundIds.forEach((id, i) => {
            mesh.getMatrixAt(i, m);
            m.premultiply(mesh.matrixWorld);
            v.setFromMatrixPosition(m).project(panel.camera);
            spots[id] = { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
        });
        return spots;
    });

/** A click as the mouse makes it: there first (the views' hover finds what is under it), then pressed */
async function clickAt(page, { x, y }) {
    await page.mouse.move(x, y);
    await page.waitForTimeout(300);
    await page.mouse.click(x, y);
}

const HEADER = 'MetaSON view - source endpoint: KEGG';
const FULL = { C00022: 1, C00024: 1, C00074: 1 };

test("a network's row sits in its source's folder; the MetaSON header stays through a hover's neighbourhood", async ({
    page,
}) => {
    const errors = await boot(page);
    await openBoth(page);
    const folder = () =>
        page.evaluate(() => {
            const row = window.APP.projectManager.getAllDatasets().find((d) => d.dataSpec === 'kegg-network');
            const titles = [...document.querySelectorAll('#outliner-tree .fancytree-title')].map((e) => e.textContent);
            return { group: row.dataMetadata.group, icon: row.dataMetadata.groupIcon, shown: titles.includes(row.dataMetadata.group) };
        });
    expect(await folder()).toEqual({ group: 'KEGG', icon: 'kegg', shown: true });

    // A MetaCube-view hover on R00209 shows its neighbourhood (KEGG's): the header stays, and back
    const shown = await page.evaluate(async () =>
        (await import('./plugins/metacube/MGS.2.state.js')).MC._renderMegaGraphNeighborhood('R00209')
    );
    expect(shown).toBe(true);
    expect(await metason(page)).toMatchObject({ header: HEADER, box: null });
    expect((await metason(page)).nodes).toBeGreaterThan(3);
    await page.evaluate(async () => (await import('./plugins/metacube/MGS.2.state.js')).MC._restoreFullKeggNetwork());
    expect(await metason(page)).toMatchObject({ header: HEADER, nodes: FULL });

    // Reactome's Metabolism: its own folder and header; no KEGG neighbourhood over it
    await menu(page, 'Metabolism');
    await page.waitForFunction(() => window.APP.keggPanel._titleSpan.textContent.endsWith('Reactome'), null, {
        timeout: 30000,
    });
    expect(await folder()).toEqual({ group: 'Reactome', icon: 'kegg', shown: true });
    const overReactome = await page.evaluate(async () =>
        (await import('./plugins/metacube/MGS.2.state.js')).MC._renderMegaGraphNeighborhood('R00209')
    );
    expect(overReactome).toBe(false);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a selection locks the MetaSON view until an empty click; a network row hovered lights its node there', async ({
    page,
}) => {
    const errors = await boot(page);
    await openBoth(page);

    // One reaction selected in the MetaCube view: its neighbourhood, named below the header
    await selectR00209(page);
    await expect.poll(async () => (await metason(page)).box).toMatch(/^🔒 R00209 → \d+ reactions, \d+ compounds$/);
    expect(await metason(page)).toMatchObject({ header: HEADER, selected: 11 });
    // Locked, a MetaCube-view hover leaves it
    const hovered = await page.evaluate(async () =>
        (await import('./plugins/metacube/MGS.2.state.js')).MC._renderMegaGraphNeighborhood('R00200')
    );
    expect(hovered).toBe(false);

    // A compound row clicked in the Outliner: the full map, it and its neighbours lit
    await page.evaluate(() =>
        window.APP.outlinerPanel.fancytree.visit((n) => {
            if (n.data?.isKEGGCategory || n.data?.isKEGGPathway) n.setExpanded(true);
        })
    );
    await page.locator('#outliner-tree .fancytree-title', { hasText: 'C00022 Pyruvate' }).first().click();
    await expect.poll(() => metason(page)).toMatchObject({ box: '🔒 C00022 → 2 neighbouring nodes', nodes: FULL });

    // A node clicked in the MetaSON view: locked on it, the node not beside it dimmed
    const spots = await metasonSpots(page);
    await clickAt(page, spots.C00074);
    await expect
        .poll(() => metason(page))
        .toMatchObject({ box: '🔒 C00074 → 1 neighbouring node', nodes: { C00022: 1, C00024: 0.08, C00074: 1 } });

    // An empty click in the MetaSON view: everything unselected (the MetaCube view's too), unlocked
    await clickAt(page, spots.empty);
    await expect.poll(() => metason(page)).toEqual({ header: HEADER, box: null, nodes: FULL, selected: 0 });

    // A network row hovered in the Outliner: its node and its neighbour lit, its tooltip; left, as it was
    await page.locator('#outliner-tree .fancytree-title', { hasText: 'C00074 Phosphoenolpyruvate' }).first().hover();
    await expect.poll(async () => (await metason(page)).nodes).toEqual({ C00022: 1, C00024: 0.08, C00074: 1 });
    await expect(page.locator('#mc-hover-tooltip')).toContainText('C00074 → 1 neighbouring node');
    await page.mouse.move(5, 300);
    await expect.poll(async () => (await metason(page)).nodes).toEqual(FULL);

    // Selected again, then an empty click in the MetaCube view (its camera turned away from the cubes)
    await selectR00209(page);
    await expect.poll(async () => (await metason(page)).box).toMatch(/^🔒 R00209/);
    await page.evaluate(() => {
        const panel = window.APP.metadagPanel;
        panel.orbitControls.target.set(1e5, 1e5, 1e5);
        panel.camera.position.set(1e5 + 50, 1e5 + 50, 1e5 + 50);
        panel.orbitControls.update();
    });
    const centre = await page.evaluate(() => {
        const r = window.APP.metadagPanel.canvas.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await clickAt(page, centre);
    await expect.poll(() => metason(page)).toEqual({ header: HEADER, box: null, nodes: FULL, selected: 0 });
    expect(filterKnownErrors(errors)).toEqual([]);
});
