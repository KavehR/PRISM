/**
 * MetaCube's Geo markers in prism-app (plugins/metacube/mc-geo-markers.js),
 * NCBI stood in: MetaCube > Examples > Prochlorococcus brings its species'
 * sampling sites as one row of points at their depth, its samples keeping
 * their organism in MetaCube's .mgp; a sample clicked (its Outliner row, one
 * of its cubes) makes the points blink, a point clicked lights the samples;
 * the rows follow the samples (another example, a new MetaCube project); a
 * project file brings its row back, NCBI not asked again.
 */
import fs from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { biosample, standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

test.setTimeout(240000);

const PRO = 'Prochlorococcus marinus — NCBI sampling sites';
const LEG = 'Legionella pneumophila — NCBI sampling sites';
// Two records with coordinates and depths, one naming a place only; Legionella's one, without depth
const RECORDS = {
    1219: [
        biosample(37883979, {
            lat_lon: '43.12 N 6.52 E',
            depth: '5m',
            strain: 'MED4x',
            geo_loc_name: 'Mediterranean Sea',
            collection_date: '1989-01',
        }),
        biosample(1001, { lat_lon: '22.75 N 158 W', depth: '150 m', geo_loc_name: 'Pacific Ocean' }),
        biosample(1002, { lat_lon: 'not collected', geo_loc_name: 'China' }),
    ],
    446: [biosample(2001, { lat_lon: '40.71 N 74.01 W' }, 'Legionella pneumophila')],
};

/** prism-app booted, start-up over, off the network: its console errors, NCBI's requests */
async function boot(page) {
    // The mega-graph's KEGG categories go through the CORS proxy
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    const asked = await standInNcbi(page, RECORDS);
    // OBIS and GBIF without the species: no row of theirs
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
    return { errors, asked };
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

/** MetaCube > Examples > Prochlorococcus, until its project row is selected */
async function openProchlorococcus(page) {
    await menu(page, 'Prochlorococcus — 5 Ecotypes Venn');
    await page.waitForFunction(
        () => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome' && !!window.APP.metadagPanel,
        null,
        { timeout: 60000 }
    );
}

/** The rows of sampling sites: name → their points */
const markerRows = (page) =>
    page.evaluate(() =>
        Object.fromEntries(
            window.APP.projectManager
                .getAllDatasets()
                .filter((d) => d.dataSource?.format === 'ncbi-biosample')
                .map((d) => [d.name, d._localData?.features?.length ?? 0])
        )
    );

/** The size a row's points reach over `ms` (a blink: up to three times theirs), and where they end */
const sizes = (page, name, ms) =>
    page.evaluate(
        async ({ name, ms }) => {
            const APP = window.APP;
            const ds = APP.projectManager.getAllDatasets().find((d) => d.name === name);
            const l = APP.layers.get(ds.id).renderer.layers.values().next().value;
            const size = () => l.meshPoints.material.uniforms.uSize.value;
            const seen = [];
            const t0 = performance.now();
            while (performance.now() - t0 < ms) {
                seen.push(size());
                await new Promise((r) => requestAnimationFrame(r));
            }
            return { max: Math.max(...seen), last: size() };
        },
        { name, ms }
    );

test("Prochlorococcus brings its species' sampling sites, linked both ways; the rows follow the samples", async ({
    page,
}) => {
    const { errors, asked } = await boot(page);
    await openProchlorococcus(page);
    await expect.poll(() => markerRows(page), { timeout: 30000 }).toEqual({ [PRO]: 2 });

    const row = await page.evaluate(async (name) => {
        const APP = window.APP;
        const ds = APP.projectManager.getAllDatasets().find((d) => d.name === name);
        const layer = APP.layers.get(ds.id);
        await layer.ready;
        const l = layer.renderer.layers.values().next().value;
        return {
            group: ds.dataMetadata.group,
            taxon: ds.dataMetadata.taxon,
            placement: layer._placement,
            ownHeights: l.style.ownHeights,
            size: l.meshPoints.material.uniforms.uSize.value,
            coordinates: ds._localData.features.map((f) => f.geometry.coordinates),
            listed: document.querySelector('#outliner-panel').textContent.includes(name),
            // The project row stays the selection
            active: APP.projectManager.getActiveDataset().dataSpec,
        };
    }, PRO);
    expect(row).toEqual({
        group: 'Metacube',
        taxon: { source: 'ncbi', id: 1219, name: 'Prochlorococcus marinus' },
        placement: 'data',
        ownHeights: true,
        size: 10,
        coordinates: [
            [6.52, 43.12, -5],
            [-158, 22.75, -150],
        ],
        listed: true,
        active: 'metagenome',
    });
    // NCBI asked once for the species: its search, one page
    expect(asked.length).toBe(2);

    // Each sample keeps its organism in MetaCube's .mgp
    const mgp = await page.evaluate(async () => {
        const { projectFile } = await import('./plugins/metacube/plugin.js');
        return [...projectFile(window.APP.projectManager.getActiveDataset())];
    });
    const envelope = JSON.parse(strFromU8(unzipSync(new Uint8Array(mgp))['project.json']));
    expect(
        envelope.project.children.map(({ children: [s] }) => [s.name, s.organism.kegg, s.organism.ncbiSpecies.id])
    ).toEqual([
        ['MED4', 'pmm', 1219],
        ['MIT 9312', 'pmi', 1219],
        ['NATL2A', 'pmn', 1219],
        ['SS120', 'pma', 1219],
        ['MIT 9313', 'pmt', 1219],
    ]);

    // A sample's Outliner row clicked: the points blink, then are themselves again
    await page.evaluate(() =>
        window.APP.outlinerPanel.fancytree.findFirst((n) => n.data?.metadagType === 'sample').setActive()
    );
    expect((await sizes(page, PRO, 700)).max).toBeGreaterThan(20);
    expect((await sizes(page, PRO, 800)).last).toBe(10);

    // One of its cubes clicked in MetaCube's MetaDAG view: the same
    await page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        // The pointer on a cube of the first sample (its hover's key)
        MC.hover._lastRayUuid = `pathway|${MC.data.currentProject.children[0].key}|R00001`;
        const canvas = window.APP.metadagPanel.panelElement.querySelector('canvas');
        canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect((await sizes(page, PRO, 700)).max).toBeGreaterThan(20);

    // A point clicked on the map: its record pinned, the samples lit in MetaCube's view
    const at = await page.evaluate((name) => {
        const APP = window.APP;
        const ds = APP.projectManager.getAllDatasets().find((d) => d.name === name);
        const mesh = APP.layers.get(ds.id).renderer.layers.values().next().value.meshPoints;
        mesh.updateMatrixWorld();
        const p = mesh.position.clone().fromBufferAttribute(mesh.geometry.attributes.position, 0);
        p.applyMatrix4(mesh.matrixWorld).project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
    }, PRO);
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y);
    const pinned = page.locator('.prism-pinned-tooltip');
    await expect(pinned).toContainText('Depth: 5 m');
    await expect(pinned).toContainText('SAMN37883979');
    await expect(pinned).toContainText('Mediterranean Sea');
    const lit = await page.evaluate(async () => {
        const { mcInteraction } = await import('./plugins/metacube/mc-interaction.js');
        return mcInteraction._targets.length;
    });
    expect(lit).toBeGreaterThan(0);

    // Another example: its species' row comes, the other leaves
    await menu(page, 'Legionella — 5-Strain Venn Analysis');
    await expect.poll(() => markerRows(page), { timeout: 30000 }).toEqual({ [LEG]: 1 });
    const legionella = await page.evaluate(
        (name) => window.APP.projectManager.getAllDatasets().find((d) => d.name === name)._localData.features[0],
        LEG
    );
    // No depth: on the surface
    expect(legionella.geometry.coordinates).toEqual([-74.01, 40.71]);

    // MetaCube > Project > New project...: no sample, no row
    await menu(page, 'New project...');
    await expect.poll(() => markerRows(page)).toEqual({});
    expect(filterKnownErrors(errors)).toEqual([]);
});

/** File > Save Project As… (downloaded): the file's bytes */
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
    await (await chooser).setFiles({ name: 'geo-markers.prism', mimeType: 'application/zip', buffer });
}

test('a project file keeps the row of sampling sites; opened, it comes back without asking NCBI', async ({ page }) => {
    const { errors, asked } = await boot(page);
    await openProchlorococcus(page);
    await expect.poll(() => markerRows(page), { timeout: 30000 }).toEqual({ [PRO]: 2 });
    const id = await page.evaluate(
        (name) => window.APP.projectManager.getAllDatasets().find((d) => d.name === name).id,
        PRO
    );
    const before = asked.length;

    // Its Point Size (Visualization Controls) set: the points drawn so, the file keeps it
    const resized = await page.evaluate(async (name) => {
        const APP = window.APP;
        const { createBridgeForDataset } = await import('./src/ui/bridges/ControlBridges.js');
        const ds = APP.projectManager.getAllDatasets().find((d) => d.name === name);
        const bridge = createBridgeForDataset(APP, ds);
        const shown = bridge.getInitialValue('point_size');
        bridge.applyValue('point_size', 14);
        const l = APP.layers.get(ds.id).renderer.layers.values().next().value;
        return {
            listed: ds.getControlSchema().some((c) => c.id === 'point_size'),
            shown,
            size: l.meshPoints.material.uniforms.uSize.value,
        };
    }, PRO);
    expect(resized).toEqual({ listed: true, shown: 10, size: 14 });

    const file = await saveProject(page, 'geo-markers');
    // In the file: the row, its points embedded, its species, its own heights and size
    const zip = unzipSync(new Uint8Array(file));
    const manifest = JSON.parse(strFromU8(zip['manifest.json']));
    const entry = manifest.entries.find((e) => e.name === PRO);
    expect(entry).toMatchObject({
        id,
        type: 'vector-features',
        source: {
            dataSource: { type: 'file', format: 'ncbi-biosample' },
            dataMetadata: { group: 'Metacube', taxon: { id: 1219 }, ownHeights: true, pointSize: 14 },
        },
    });
    expect(JSON.parse(strFromU8(zip[entry.assets['features.json']])).features).toHaveLength(2);

    // File > New Project, then File > Open: the row back, the file's own
    await page.evaluate(() => window.APP.projectManager.newProject());
    await expect.poll(() => markerRows(page)).toEqual({});
    await openProject(page, file);
    await expect.poll(() => markerRows(page), { timeout: 90000 }).toEqual({ [PRO]: 2 });
    const back = await page.evaluate(async (name) => {
        const APP = window.APP;
        const ds = APP.projectManager.getAllDatasets().find((d) => d.name === name);
        const layer = APP.layers.get(ds.id);
        await layer.ready;
        const l = layer.renderer.layers.values().next().value;
        return { id: ds.id, placement: layer._placement, size: l.meshPoints.material.uniforms.uSize.value };
    }, PRO);
    expect(back).toEqual({ id, placement: 'data', size: 14 });
    expect(asked.length).toBe(before);
    expect(filterKnownErrors(errors)).toEqual([]);
});
