/**
 * MetaCube > Create > Organism in prism-app (plugins/metacube/mc-organism-panel.js),
 * the sources stood in: its window searches KEGG, NCBI, OBIS and GBIF at
 * once, opens NCBI's tree down to a pick and offers the species' KEGG
 * genomes; a genome added brings its metabolism as a new sample of the open
 * project, its organism kept in MetaCube's .mgp, and its species' points from
 * NCBI, OBIS and GBIF (GBIF's without OBIS's) on the map; a blank organism is
 * a sample without rows; an organism already there is not added twice; the
 * window closes. Dropped on an edge, the window docks there; closed by
 * MetaCube (switched off), it gives its place back.
 */
import { strFromU8, unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { biosample, standInNcbi } from '../helpers/ncbi.mjs';
import { WORLD, standInOrganismSources } from '../helpers/organisms.mjs';

test.setTimeout(240000);

const STRAIN = 'Prochlorococcus marinus subsp. pastoris CCMP1986';
const ORGANISM = {
    kegg: 'pmm',
    ncbiTaxon: { id: 59919, name: 'Prochlorococcus marinus subsp. pastoris str. CCMP1986' },
    ncbiSpecies: { id: 1219, name: 'Prochlorococcus marinus' },
    gbif: { key: 3215941, name: 'Prochlorococcus marinus' },
    obis: { id: 345516, name: 'Prochlorococcus marinus' },
};

/** prism-app booted, start-up over, off the network: its console errors */
async function boot(page) {
    // The mega-graph's KEGG categories go through the CORS proxy (the organisms' KEGG stood in after)
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    await standInNcbi(page, { 1219: [biosample(37883979, { lat_lon: '43.12 N 6.52 E', depth: '5m' })] });
    await standInOrganismSources(page, WORLD);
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

/** What the SON view lights: its overlay's last words ("<organism>-only: n, …, shared: n, unmatched: n") */
const overlay = (logs) =>
    [...logs]
        .reverse()
        .find((line) => line.startsWith('[KEGGRenderer] Overlay: '))
        ?.slice(24);

/** Whether a MetaCube window shows */
const shown = (page, id) =>
    page.evaluate((key) => {
        const panel = key === 'metadag' ? window.APP.metadagPanel : window.APP.keggPanel;
        return !!panel && !panel._disposed && panel._visible;
    }, id);

/** The rows of species' records: name → their points */
/** Where a row's point is on the screen (its first planar point by default) */
const screenPoint = (page, name, index = 0) =>
    page.evaluate(
        ({ name, index }) => {
            const APP = window.APP;
            const ds = APP.projectManager.getAllDatasets().find((d) => d.name === name);
            const mesh = APP.layers.get(ds.id).renderer.layers.values().next().value.meshPoints;
            mesh.updateMatrixWorld();
            const p = mesh.position.clone().fromBufferAttribute(mesh.geometry.attributes.position, index);
            p.applyMatrix4(mesh.matrixWorld).project(APP.camera);
            const rect = APP.renderer.domElement.getBoundingClientRect();
            return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
        },
        { name, index }
    );

const pointRows = (page) =>
    page.evaluate(() =>
        Object.fromEntries(
            window.APP.projectManager
                .getAllDatasets()
                .filter((d) => ['ncbi-biosample', 'obis', 'gbif'].includes(d.dataSource?.format))
                .map((d) => [d.name, d._localData.features.map((f) => f.geometry.coordinates)])
        )
    );

/** MetaCube's project: its samples (name, rows, organism) and its row's tree in the Outliner */
const project = (page) =>
    page.evaluate(() => {
        const row = window.APP.projectManager.getAllDatasets().find((d) => d.dataSpec === 'metagenome');
        return {
            samples: window.APP.mcState.data.currentProject.children.map(({ children: [s] }) => [
                s.name,
                s.data.length,
                s.organism ?? null,
            ]),
            outliner: row?.metadagMetadata.hierarchy.map((n) => n.name),
        };
    });

test('MetaCube > Create > Organism: found in the four sources, added with its metabolism and its points', async ({
    page,
}) => {
    const errors = await boot(page);
    const logs = [];
    page.on('console', (msg) => logs.push(msg.text()));
    await menu(page, 'Organism');
    const panel = page.locator('#mc-organism-panel');
    await expect(panel).toBeVisible();
    // An empty project: no MetaDAG window, no SON view yet
    expect([await shown(page, 'metadag'), await shown(page, 'son')]).toEqual([false, false]);

    // One search: each organism once, its sources marked
    await panel.locator('input[type=search]').fill('Prochlorococcus marinus');
    const suggestions = panel.locator('.mc-organism-suggestion');
    await expect(suggestions).toHaveCount(3);
    const hits = await suggestions.evaluateAll((items) =>
        items.map((i) => [
            i.firstChild.textContent,
            [...i.querySelectorAll('.mc-organism-badge')].map((b) => b.textContent),
        ])
    );
    expect(hits).toEqual([
        ['Prochlorococcus marinus', ['NCBI', 'OBIS', 'GBIF']],
        ['Prochlorococcus marinus subsp. pastoris str. CCMP1986', ['NCBI']],
        [STRAIN, ['KEGG']],
    ]);

    // The KEGG genome picked: NCBI's tree open down to its strain, its genome offered and chosen
    await suggestions.nth(2).click();
    await expect(panel.locator('[data-selected]')).toContainText('str. CCMP1986');
    const line = await panel.evaluate((p) => {
        const names = [];
        for (let n = p.querySelector('[data-selected]').closest('.mc-organism-node'); n; ) {
            names.unshift(n.firstChild.children[1].textContent);
            n = n.parentElement.closest('.mc-organism-node');
        }
        return names;
    });
    expect(line).toEqual([
        'Bacteria',
        'Cyanobacteriota',
        'Prochlorococcus',
        'Prochlorococcus marinus',
        'Prochlorococcus marinus subsp. pastoris str. CCMP1986',
    ]);
    await expect(panel.locator('.mc-organism-genomes input:checked')).toHaveValue('pmm');
    // The button says what it adds
    const add = panel.locator('.mc-organism-add');
    await expect(add).toHaveText(`Add ${STRAIN}`);
    await expect(add).toBeEnabled();

    // Added: a sample with its metabolism and its organism, in the Outliner
    await add.click();
    await expect(panel.locator('.mc-organism-status')).toHaveText(`Added ${STRAIN}: 3 reactions.`);
    expect(await project(page)).toEqual({ samples: [[STRAIN, 3, ORGANISM]], outliner: [STRAIN] });
    // Its metabolism in the SON view (KEGG's global map, its reactions lit), the MetaDAG window with its reactions
    await expect.poll(() => overlay(logs), { timeout: 30000 }).toBe(`${STRAIN}-only: 5, shared: 0, unmatched: 1`);
    expect([await shown(page, 'metadag'), await shown(page, 'son')]).toEqual([true, true]);

    // Its species' points: NCBI's sampling site, OBIS's records (the absence none), GBIF's without OBIS's
    await expect
        .poll(() => pointRows(page), { timeout: 60000 })
        .toEqual({
            'Prochlorococcus marinus — NCBI sampling sites': [[6.52, 43.12, -5]],
            'Prochlorococcus marinus — OBIS records': [
                [6.52, 43.12, -5],
                [-158, 22.75, -150],
            ],
            'Prochlorococcus marinus — GBIF records': [
                [6.6, 45.9, 342],
                [4, 41, -30],
            ],
        });

    // Each row carries its species' picture (Wikipedia's, from Commons) for its tooltips
    const pictures = await page.evaluate(() =>
        window.APP.projectManager
            .getAllDatasets()
            .filter((d) => ['ncbi-biosample', 'obis', 'gbif'].includes(d.dataSource?.format))
            .map((d) => d.dataMetadata.picture?.credit)
    );
    expect(pictures).toEqual(['A. Micrographer', 'A. Micrographer', 'A. Micrographer']);
    // A GBIF point with its own photo: that photo in its tooltip, its author and licence under it
    const at = await screenPoint(page, 'Prochlorococcus marinus — GBIF records', 1);
    await page.mouse.move(at.x, at.y);
    const tooltip = page.locator('#prism-tooltip');
    await expect(tooltip.locator('img')).toHaveAttribute(
        'src',
        'https://inaturalist-open-data.s3.amazonaws.com/photos/14/medium.jpg'
    );
    await expect(tooltip).toContainText('A. Diver · CC BY-NC 4.0 · iNaturalist via GBIF');
    await page.mouse.move(5, 5);

    // MetaCube's .mgp keeps its organism, its GBIF and OBIS ids with it
    const mgp = await page.evaluate(async () => {
        const { projectFile } = await import('./plugins/metacube/plugin.js');
        const row = window.APP.projectManager.getAllDatasets().find((d) => d.dataSpec === 'metagenome');
        return [...projectFile(row)];
    });
    const envelope = JSON.parse(strFromU8(unzipSync(new Uint8Array(mgp))['project.json']));
    expect(envelope.project.children.map(({ children: [s] }) => s.organism)).toEqual([ORGANISM]);

    // The same genome again: not added twice
    await add.click();
    await expect(panel.locator('.mc-organism-status')).toHaveText(`${STRAIN} is already in the project.`);

    // The tree: a ＋ on the rows that can be added (a species and below), none above
    const row = (taxid) => panel.locator(`.mc-organism-node[data-taxid="${taxid}"] > div:first-child`);
    for (const [taxid, mark] of [
        [1117, 0],
        [1218, 0],
        [1219, 1],
        [59919, 1],
    ]) {
        await expect(row(taxid).locator('.mc-organism-addable')).toHaveCount(mark);
    }
    // A genus picked: told at once to open it, the button greyed with its reason
    await row(1218).click();
    await expect(panel.locator('.mc-organism-hint')).toHaveText(
        'Prochlorococcus is a genus: open it (▸) and click one of its species to add it.'
    );
    await expect(add).toBeDisabled();
    await expect(add).toHaveAttribute('title', 'A genus is not added: pick one of its species');
    // One of its species: its genomes offered, none chosen, the button saying so
    await row(1219).click();
    await expect(add).toHaveText('Add Prochlorococcus marinus');
    await expect(panel.locator('.mc-organism-genomes input:checked')).toHaveValue('');
    // What each source holds of it
    await expect(panel.locator('.mc-organism-sources')).toHaveText(
        'KEGG: 1 genome · NCBI: 1 sample · OBIS: 3 records · GBIF: 4 records'
    );

    // A species KEGG has no genome of: nothing anywhere, its nearest relatives in KEGG offered (its class's)
    await panel.locator('input[type=search]').fill('Candidatus Benthobacter isfjordensis');
    await expect(suggestions).toHaveCount(1);
    await suggestions.first().click();
    await expect(panel.locator('.mc-organism-sources')).toHaveText(
        'KEGG: no genome · NCBI: none · OBIS: none · GBIF: none'
    );
    const relatives = panel.locator('.mc-organism-relatives');
    await expect(relatives).toContainText('Nearest in KEGG, its class Acidimicrobiia: each added as its own organism.');
    await expect(relatives).toContainText('afo — Acidimicrobium ferrooxidans');
    await expect(add).toHaveText('Add Candidatus Benthobacter isfjordensis');
    // A relative added: its own organism, with its metabolism
    await relatives.locator('.mc-organism-add-relative').first().click();
    await expect(panel.locator('.mc-organism-status')).toHaveText('Added Acidimicrobium ferrooxidans: 1 reaction.');
    await expect
        .poll(() => overlay(logs))
        .toBe(`${STRAIN}-only: 3, Acidimicrobium ferrooxidans-only: 0, shared: 2, unmatched: 1`);
    // The species itself: no metabolism of its own; its nearest relative's lights the SON view, named as such
    await add.click();
    await expect(panel.locator('.mc-organism-status')).toHaveText('Added Candidatus Benthobacter isfjordensis.');
    await expect
        .poll(() => overlay(logs))
        .toBe(
            `${STRAIN}-only: 3, Acidimicrobium ferrooxidans-only: 0, ` +
                'Acidimicrobium ferrooxidans (nearest of Candidatus Benthobacter isfjordensis, its class)-only: 0, ' +
                'shared: 2, unmatched: 1'
        );

    // A blank organism: a sample without rows, no points; its name once only
    await panel.locator('input[value=blank]').check();
    const name = panel.locator('input[aria-label="Organism name"]');
    const addBlank = panel.locator('.mc-organism-add-blank');
    await name.fill('My strain');
    await addBlank.click();
    await expect(panel.getByText('Added My strain.')).toBeVisible();
    await name.fill('My strain');
    await addBlank.click();
    await expect(panel.getByText('My strain is already in the project.')).toBeVisible();
    expect(await project(page)).toEqual({
        samples: [
            [STRAIN, 3, ORGANISM],
            ['Acidimicrobium ferrooxidans', 1, { kegg: 'afo' }],
            [
                'Candidatus Benthobacter isfjordensis',
                0,
                {
                    ncbiTaxon: { id: 3350161, name: 'Candidatus Benthobacter isfjordensis' },
                    ncbiSpecies: { id: 3350161, name: 'Candidatus Benthobacter isfjordensis' },
                    relative: {
                        kegg: 'afo',
                        name: 'Acidimicrobium ferrooxidans',
                        rank: 'class',
                        group: 'Acidimicrobiia',
                        reactions: ['R02740'],
                    },
                },
            ],
            ['My strain', 0, null],
        ],
        outliner: [STRAIN, 'Acidimicrobium ferrooxidans', 'Candidatus Benthobacter isfjordensis', 'My strain'],
    });
    expect(Object.keys(await pointRows(page))).toHaveLength(3);

    // Closed
    await panel.locator('.outliner-close-btn').click();
    await expect(panel).toBeHidden();
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('MetaCube > Create > Organism: its window docks where dropped, its place given back when MetaCube closes it', async ({
    page,
}) => {
    const errors = await boot(page);
    await menu(page, 'Organism');
    const panel = page.locator('#mc-organism-panel');
    await expect(panel).toBeVisible();
    // Where the 3-D view starts: past the Outliner
    const viewLeft = () =>
        page.evaluate(() => parseInt(document.getElementById('canvas-container').style.left, 10) || 0);
    const outliner = await viewLeft();

    // Dropped on the left edge: docked there, the 3-D view beside it
    const header = await panel.locator(':scope > div').first().boundingBox();
    await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
    await page.mouse.down();
    await page.mouse.move(10, 360, { steps: 20 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.APP.dockManager.getDockedEdge({ panelId: 'mc-organism-panel' }))).toBe(
        'left'
    );
    expect((await panel.boundingBox()).x).toBe(0);
    expect(await viewLeft()).toBe(outliner + 380);

    // Closed by MetaCube (switched off): gone, its place given back for good
    await page.evaluate(async () => {
        const url = new URL('plugins/metacube/mc-organism-panel.js', location.href).href;
        (await import(url)).closeOrganismPanel();
    });
    await expect(panel).toHaveCount(0);
    await page.evaluate(() => window.APP.dockManager.recalculateLayout());
    expect(await viewLeft()).toBe(outliner);
    expect(filterKnownErrors(errors)).toEqual([]);
});
