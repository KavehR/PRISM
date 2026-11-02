/**
 * MetaCube in PRISM's project files (Kaveh [4/18], .prism pass [1/4]–[4/4]):
 * File > Save Project As keeps MetaCube's project row with the .mgp MetaCube
 * writes (project, selection, settings, Boolean operations, Venn) and its
 * network row by source and id; File > New Project empties MetaCube; File >
 * Open brings both rows back (same ids), MetaCube opened, their control
 * values and Venn in place, the network fetched again. A .mgp saved alone
 * keeps the Venn too, its levels' colours with it. MetaCube switched off:
 * the rows are named in "could not be loaded". Off the network: a stand-in
 * KEGG map.
 */
import fs from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

test.setTimeout(240000);

const TYPES = ['metagenome', 'kegg-network'];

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

/** prism-app booted, start-up over, KEGG through the proxy answered by the stand-in: its console errors */
async function boot(page) {
    await page.route('**/api/cors-proxy.php/**', (route) => {
        const url = decodeURIComponent(route.request().url());
        const body = url.includes('/get/map01200/conf') ? KEGG_CONF : url.includes('br:br08901') ? KEGG_BRITE : '';
        return route.fulfill({ contentType: 'text/plain', body });
    });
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
    await startupOver(page);
    return errors;
}

/** A MetaCube menu item, by its label */
function menu(page, label) {
    return page.evaluate((text) => {
        const item = [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')].find(
            (el) => el.firstChild?.textContent === text
        );
        item.click();
    }, label);
}

/** MetaCube's rows in the project, by type */
const rows = (page) =>
    page.evaluate(
        (types) =>
            Object.fromEntries(
                window.APP.projectManager
                    .getAllDatasets()
                    .filter((d) => types.includes(d.dataSpec))
                    .map((d) => [d.dataSpec, { id: d.id, name: d.name }])
            ),
        TYPES
    );

/** Legionella and the stand-in Carbon metabolism map, through MetaCube's Examples menu */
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

/** Venn / Multi-sample in Visualization Controls (the project row selected): on, then its layout, mode, k and display */
function setVenn(page, { layout, mode, k, display }) {
    return page.evaluate(
        ({ layout, mode, k, display }) => {
            const row = (label) =>
                [...document.querySelectorAll('#settingsGUI .prism-control-row')].find(
                    (r) => r.querySelector('.prism-control-label')?.textContent === label
                );
            const choose = (label, value) => {
                const select = row(label).querySelector('select');
                select.value = value;
                select.dispatchEvent(new Event('change'));
            };
            row('Venn analysis').querySelector('.prism-toggle').click();
            if (layout) choose('Layout', layout);
            choose('Mode', mode);
            const slider = document.querySelector('#venn-k-row input');
            slider.value = String(k);
            slider.dispatchEvent(new Event('input'));
            choose('Display', display);
        },
        { layout, mode, k, display }
    );
}

/** MetaCube's Venn, as its state and its switch say */
const venn = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const v = MC.ui.venn;
        const toggle = [...document.querySelectorAll('#settingsGUI .prism-control-row')]
            .find((r) => r.querySelector('.prism-control-label')?.textContent === 'Venn analysis')
            ?.querySelector('.prism-toggle');
        return {
            enabled: v.enabled,
            switchOn: !!toggle?.classList.contains('active'),
            layout: v.layout,
            mode: v.mode,
            k: v.k,
            displayMode: v.displayMode,
            samples: v.selectedSamples.length,
            // The flower's petals' colours, beside the samples' switches
            petals: [...document.querySelectorAll('#venn-sample-checkboxes .venn-petal-color')].map((p) => p.value),
        };
    });

/** The Venn's boxes' colours ("in all N" first) and its Levels pickers' (Venn / Multi-sample) */
const levelColors = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        return {
            boxes: MC.ui.venn._boundingVolumes.map((m) => `#${m.material.color.getHexString()}`),
            levels: [...document.querySelectorAll('#venn-level-colors input')].map((i) => i.value),
        };
    });

/** File > Save Project As, the file's bytes (the browser's download) */
async function saveProject(page, name) {
    const download = page.waitForEvent('download');
    await page.evaluate((n) => {
        window.showSaveFilePicker = undefined;
        return window.APP.projectManager.saveProject(n);
    }, name);
    return fs.readFileSync(await (await download).path());
}

/** File > Open the given bytes (the project marked saved: no question first) */
async function openProject(page, buffer) {
    await page.evaluate(() => {
        window.APP.projectManager.isDirty = false;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'metacube.prism', mimeType: 'application/zip', buffer });
}

test('a project file brings MetaCube back: its project and network rows, their control values, its Venn', async ({
    page,
}) => {
    const errors = await boot(page);
    await openBoth(page);
    const saved = await rows(page);

    // The network's controls, then the project's (its row selected), Venn on
    await page.evaluate(
        async ({ metagenome, network }) => {
            const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
            const pm = window.APP.projectManager;
            const bridge = (id) => createBridgeForDataset(window.APP, pm.getDataset(id));
            bridge(network.id).applyValue('compound_opacity', 0.6);
            bridge(network.id).applyValue('pipe_opacity', 0.2);
            bridge(network.id).applyValue('scale_y', 2);
            pm.setActiveDataset(metagenome.id);
            bridge(metagenome.id).applyValue('links_opacity', 0.3);
            bridge(metagenome.id).applyValue('sort_pathways', 'occurrence');
            // Loading the map reset the Venn (as a map loaded by hand does): its 5 samples
            // picked again, as Legionella's loader picks them
            const { MC } = await import('./plugins/metacube/MGS.2.state.js');
            MC.ui.venn.selectedSamples = MC.data.currentProject.children.map((c) => c.id || c.key);
            MC.functions._refreshVennSampleCheckboxes();
        },
        { metagenome: saved.metagenome, network: saved['kegg-network'] }
    );
    await setVenn(page, { mode: 'atLeastK', k: 3, display: 'highlight' });
    // The first strain's petal coloured through its picker
    await page.locator('#venn-sample-checkboxes .venn-petal-color').first().fill('#00ff66');
    const before = await venn(page);
    expect(before).toEqual({
        enabled: true,
        switchOn: true,
        layout: 'flower',
        mode: 'atLeastK',
        k: 3,
        displayMode: 'highlight',
        samples: 5,
        petals: ['#00ff66', '#ff8844', '#ffcc44', '#44cc88', '#4488ff'],
    });

    const file = await saveProject(page, 'metacube-roundtrip');

    // In the file: the project row with MetaCube's .mgp (Venn included), the network by source and id
    const zip = unzipSync(new Uint8Array(file));
    const manifest = JSON.parse(strFromU8(zip['manifest.json']));
    const entry = (type) => manifest.entries.find((e) => e.type === type);
    const project = entry('metagenome');
    expect(project).toMatchObject({
        id: saved.metagenome.id,
        name: saved.metagenome.name,
        state: { visible: true, links_opacity: 0.3, sort_pathways: 'occurrence' },
    });
    const mgp = unzipSync(zip[project.assets['project.mgp']]);
    const envelope = JSON.parse(strFromU8(mgp['project.json']));
    expect(envelope.project.children.length).toBe(5);
    expect(envelope.ui.venn).toMatchObject({
        enabled: true,
        layout: 'flower',
        mode: 'atLeastK',
        k: 3,
        displayMode: 'highlight',
    });
    expect(Object.values(envelope.ui.venn.petalColors)).toEqual(['#00ff66']);
    expect(entry('kegg-network')).toMatchObject({
        id: saved['kegg-network'].id,
        source: { dataSource: { type: 'network', source: 'kegg', id: 'map01200' } },
        state: { visible: true, compound_opacity: 0.6, pipe_opacity: 0.2, scale_y: 2 },
    });
    expect(entry('kegg-network').assets).toBeUndefined();

    // File > New Project: MetaCube empties, its windows close
    const emptied = await page.evaluate(async () => {
        window.APP.projectManager.newProject();
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        return {
            project: MC.data.currentProject.children.length,
            rows: window.APP.projectManager
                .getAllDatasets()
                .filter((d) => ['metagenome', 'kegg-network'].includes(d.dataSpec)).length,
            metadag: window.APP.metadagPanel.panelElement.style.display,
            son: window.APP.keggPanel._disposed,
        };
    });
    expect(emptied).toEqual({ project: 0, rows: 0, metadag: 'none', son: true });

    // File > Open: both rows back with their ids, MetaCube showing them
    await openProject(page, file);
    await expect.poll(() => rows(page), { timeout: 90000 }).toEqual(saved);
    await page.waitForFunction((id) => window.APP.projectManager.activeDatasetId === id, saved.metagenome.id, {
        timeout: 30000,
    });

    const back = await page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const APP = window.APP;
        const network = APP.projectManager.getAllDatasets().find((d) => d.dataSpec === 'kegg-network');
        return {
            project: MC.data.currentProject.children.length,
            hierarchy: APP.projectManager.getActiveDataset().metadagMetadata.hierarchy.length,
            links: APP.mcSettings.links_opacity,
            sortPathways: MC.settings.sortPathwaysBy,
            // Visualization Controls show the project row's values
            linksSlider: APP.controlPanel.values['Links opacity'],
            nodes: APP.keggRenderer.getCompoundOpacity(),
            pipes: APP.keggRenderer.getPipeOpacity(),
            scaleY: APP.keggRenderer.getScale().y,
            source: network.dataSource,
            metadag: APP.metadagPanel.panelElement.style.display,
            son: APP.keggPanel._disposed,
        };
    });
    expect(back).toEqual({
        project: 5,
        hierarchy: 5,
        links: 0.3,
        sortPathways: 'occurrence',
        linksSlider: 0.3,
        nodes: 0.6,
        pipes: 0.2,
        scaleY: 2,
        source: { type: 'network', source: 'kegg', id: 'map01200' },
        metadag: '',
        son: false,
    });
    expect(await venn(page)).toEqual(before);

    // The network row selected: Visualization Controls show its values
    const networkControls = await page.evaluate((id) => {
        window.APP.projectManager.setActiveDataset(id);
        return {
            nodes: window.APP.controlPanel.values['Node opacity'],
            links: window.APP.controlPanel.values['Link opacity'],
            nodesShown: window.APP.keggRenderer.getCompoundOpacity(),
        };
    }, saved['kegg-network'].id);
    expect(networkControls).toEqual({ nodes: 0.6, links: 0.2, nodesShown: 0.6 });
    expect(filterKnownErrors(errors)).toEqual([]);
});

test("a .mgp saved alone keeps MetaCube's Venn, its layout and its levels' colours too", async ({ page }) => {
    const errors = await boot(page);
    await menu(page, 'Legionella — 5-Strain Venn Analysis');
    await page.waitForFunction(() => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome', null, {
        timeout: 60000,
    });
    // Nested: its in ≥ k boxes, one a level
    await setVenn(page, { layout: 'nested', mode: 'exactK', k: 2, display: 'highlight' });
    // "in ≥ 4" coloured through its picker (Venn / Multi-sample > Levels)
    await page.locator('#venn-level-colors [data-level="1"] input').fill('#00ff66');
    const before = await venn(page);
    const coloured = await levelColors(page);
    const colours = ['#ff4444', '#00ff66', '#ffcc44', '#44cc88', '#4488ff'];
    expect(coloured).toEqual({ boxes: colours, levels: colours });

    // MetaCube > Project > Save project as… (its browser download: the name asked first)
    page.once('dialog', (dialog) => dialog.accept('venn-alone'));
    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
    });
    await menu(page, 'Save project as...');
    const mgp = fs.readFileSync(await (await download).path());
    const envelope = JSON.parse(strFromU8(unzipSync(new Uint8Array(mgp))['venn-alone.json']));
    expect(envelope.ui.venn).toMatchObject({
        enabled: true,
        layout: 'nested',
        mode: 'exactK',
        k: 2,
        displayMode: 'highlight',
        colors: [null, '#00ff66'],
    });

    // MetaCube > Project > New project, then MetaCube's reader (Load project… hands it the file)
    await menu(page, 'New project...');
    await expect.poll(async () => (await venn(page)).enabled).toBe(false);
    await page.evaluate(
        async (bytes) => {
            const { openProjectFile } = await import('./plugins/metacube/MGS.2.GUI.js');
            await openProjectFile(new Uint8Array(bytes), 'MetaDAG Project');
        },
        [...mgp]
    );
    expect(await venn(page)).toEqual(before);
    expect(await levelColors(page)).toEqual(coloured);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('MetaCube switched off: a project file names its rows in "could not be loaded"', async ({ page }) => {
    await boot(page);
    await openBoth(page);
    const saved = await rows(page);
    const file = await saveProject(page, 'metacube-off');

    // Logo > Plugin Manager… unticked (this browser), then the page again
    await page.evaluate(() => localStorage.setItem('prism.plugins.off', JSON.stringify(['metacube'])));
    await page.reload();
    await page.waitForFunction(() => !!window.APP?.menuBar && !!window.APP?.controlFactory, null, { timeout: 90000 });
    await startupOver(page);
    expect(await page.locator('[data-menu-id="metacube"]').count()).toBe(0);

    await openProject(page, file);
    const dialog = page.locator('.prism-dialog-content', { hasText: 'could not be loaded' });
    await expect(dialog).toContainText(saved.metagenome.name, { timeout: 60000 });
    await expect(dialog).toContainText(saved['kegg-network'].name);
    await dialog.locator('.prism-dialog-btn', { hasText: 'Skip' }).click();
    // No empty MetaCube row in the Outliner
    expect(await rows(page)).toEqual({});
});
