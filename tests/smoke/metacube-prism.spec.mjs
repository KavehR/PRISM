/**
 * MetaCube inside prism-app (plugins/metacube/plugin.js): MetaCube > Examples >
 * Legionella opens it on first use, its MetaDAG window docked right of the
 * map (the map keeps half the width), the dataset listed in the Outliner and
 * selected, its Sort, Boolean operations and Venn / Multi-sample folders in
 * Visualization Controls under its type's (its group row's too; none in the
 * Data Analysis panel), PRISM's look as it was. Logo >
 * Plugin Manager… unloads it in use (what it follows through its scope comes
 * off); its next use brings it back. Boolean on turns the Venn off, its
 * choices kept: on again, its boxes come back, in the colours of its Levels
 * rows (one picked recolours its box); another example opened turns it off,
 * its rows greyed. Tracked data only, off the network
 * (NCBI, which its samples' sampling sites come from, stood in).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

/** prism-app booted, off the network: its console errors */
async function boot(page) {
    // The mega-graph's KEGG categories go through the CORS proxy
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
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

/** MetaCube > Examples > Legionella, until its dataset is selected */
async function openLegionella(page) {
    await page.evaluate(() => {
        const item = [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')].find(
            (el) => el.firstChild?.textContent === 'Legionella — 5-Strain Venn Analysis'
        );
        item.click();
    });
    await page.waitForFunction(
        () => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome' && !!window.APP.metadagPanel,
        null,
        { timeout: 60000 }
    );
}

/** What MetaCube follows in PRISM through its scope: its Outliner and dataset listeners, its windows' frame loop */
const following = (page) =>
    page.evaluate(async () => {
        const { RenderPanelManager } = await import('./plugins/metacube/mc-render-panel.js');
        const events = window.APP.eventBus.events;
        return {
            outliner: (events['metadag:node:selected'] ?? []).length,
            added: (events['project:dataset:added'] ?? []).length,
            loop: RenderPanelManager._running,
        };
    });

/** The MetaDAG window's place, and the map's width */
const placement = (page) =>
    page.evaluate(() => {
        const dock = window.APP.dockManager;
        const panel = window.APP.metadagPanel;
        return {
            shown: panel.panelElement.style.display !== 'none',
            edge: dock.getDockedEdge(panel),
            width: panel.dockWidth,
            map: dock.container.getBoundingClientRect().width,
        };
    });

test('MetaCube > Examples > Legionella opens MetaCube beside the map', async ({ page }) => {
    const errors = await boot(page);
    // The hosts MetaCube's opening reaches (PRISM's boot is not its business)
    const hosts = new Set();
    let opening = false;
    page.on('request', (r) => opening && hosts.add(new URL(r.url()).hostname));

    const look = () =>
        page.evaluate(() => {
            const style = (el, props) => props.map((p) => getComputedStyle(el)[p]);
            return {
                body: style(document.body, ['backgroundColor', 'color', 'fontFamily', 'fontSize', 'overflow']),
                menu: style(document.querySelector('.prism-menu-trigger'), ['textTransform', 'fontFamily']),
                outliner: style(document.querySelector('#outliner-panel .fancytree-title'), ['fontFamily', 'color']),
                eyes: document.querySelectorAll('#outliner-panel .fancytree-custom-buttons').length,
            };
        });
    const before = await look();
    const map = await page.evaluate(() => window.APP.dockManager.container.getBoundingClientRect().width);

    opening = true;
    await openLegionella(page);

    const opened = await page.evaluate(() => {
        const panel = window.APP.metadagPanel;
        const ds = window.APP.projectManager.getActiveDataset();
        const leaves = [...window.APP.controlPanel.element.querySelectorAll('*')].filter((e) => !e.children.length);
        return {
            inRoot: !!panel.panelElement.closest('#metacube-root.metacube'),
            listed: document.querySelector('#outliner-panel').textContent.includes(ds.name),
            sort: leaves.filter((e) => e.textContent.trim() === 'Sort').length,
            // Boolean operations and Venn: Visualization Controls' own folders and dropdowns
            folders: [...document.querySelectorAll('#settingsGUI .prism-folder-title')].map((e) => e.textContent),
            dropdowns: [...document.querySelectorAll('#settingsGUI select')].every((s) =>
                s.classList.contains('prism-dropdown')
            ),
            // PRISM's folders, then the operations section; Sort open
            zone: [...window.APP.controlPanel.datasetContentElement.querySelectorAll('.prism-folder-title')].map(
                (e) => e.textContent
            ),
            sortOpen: window.APP.controlPanel.getFolder('Sort').isOpen,
            // No Sort copy in the Data Analysis panel (its 'Threshold' folder)
            threshold: !!window.APP.dataAnalysisPanel._thresholdFolder,
        };
    });
    const placed = await placement(page);
    expect(placed.edge).toBe('right');
    expect(Math.abs(placed.width - map / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(placed.map - map / 2)).toBeLessThanOrEqual(1);
    expect(opened).toEqual({
        inRoot: true,
        listed: true,
        sort: 1,
        folders: ['Boolean operations', 'Venn / Multi-sample'],
        dropdowns: true,
        zone: ['Rendering', 'Layout', 'Sort', 'Boolean operations', 'Venn / Multi-sample'],
        sortOpen: true,
        threshold: false,
    });
    expect(await look()).toEqual(before);

    // Its one-dataset "Metacube" group row shows the same Sort folder and operations
    const group = await page.evaluate(() => {
        window.APP.outlinerPanel.fancytree.getNodeByKey('_group_Metacube').setActive();
        const panel = window.APP.controlPanel.element;
        const leaves = [...panel.querySelectorAll('*')].filter((e) => !e.children.length);
        return {
            group: window.APP.projectManager.activeGroupId,
            sort: leaves.filter((e) => e.textContent.trim() === 'Sort').length,
            operations: !!panel.querySelector('#settingsGUI'),
        };
    });
    expect(group).toEqual({ group: 'Metacube', sort: 1, operations: true });
    // NCBI, OBIS and GBIF asked (stood in) for the records of Legionella's species
    const allowed = ['localhost', '127.0.0.1', 'eutils.ncbi.nlm.nih.gov', 'api.obis.org', 'api.gbif.org'];
    expect([...hosts].filter((h) => !allowed.includes(h))).toEqual([]);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('logo > Plugin Manager… unloads MetaCube in use, asked first; its next use brings it back', async ({ page }) => {
    test.setTimeout(120000);
    const errors = await boot(page);
    const map = await page.evaluate(() => window.APP.dockManager.container.getBoundingClientRect().width);
    await openLegionella(page);
    const on = await following(page);
    expect(on).toMatchObject({ outliner: 1, loop: true });

    // Unticked: its dataset named first, then it, its window, its operations and its menu go
    await page.evaluate(() =>
        document.querySelector('.prism-menu-dropdown-item[data-action="plugin-manager"]').click()
    );
    const box = page.locator('.prism-plugin-row[data-plugin="metacube"] input');
    await box.uncheck();
    const ask = page.locator('.prism-dialog-content', { hasText: 'Unload MetaCube' });
    await expect(ask).toContainText('Legionella pneumophila');
    await ask.locator('.prism-dialog-btn', { hasText: 'Unload' }).click();
    await expect(box).toBeEnabled();
    const unloaded = await page.evaluate(() => ({
        menu: !!document.querySelector('[data-menu-id="metacube"]'),
        datasets: window.APP.projectManager.getAllDatasets().filter((d) => d.dataSpec === 'metagenome').length,
        operations: !!window.APP.controlPanel.element.querySelector('#settingsGUI'),
        off: JSON.parse(localStorage.getItem('prism.plugins.off')),
    }));
    expect(unloaded).toEqual({ menu: false, datasets: 0, operations: false, off: ['metacube'] });
    // What it followed through its scope comes off
    expect(await following(page)).toEqual({ outliner: 0, added: on.added - 1, loop: false });
    const gone = await placement(page);
    expect(gone.shown).toBe(false);
    expect(Math.abs(gone.map - map)).toBeLessThanOrEqual(1);

    // Ticked again: its menu back; its next use shows its window beside the map again
    await box.check();
    await expect(page.locator('[data-menu-id="metacube"]')).toHaveCount(1);
    await page.locator('.prism-dialog-btn', { hasText: 'Close' }).click();
    await openLegionella(page);
    // ...and comes back once, through its new scope
    expect(await following(page)).toEqual(on);
    const back = await placement(page);
    expect(back).toMatchObject({ shown: true, edge: 'right' });
    expect(Math.abs(back.width - map / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.map - map / 2)).toBeLessThanOrEqual(1);
    expect(filterKnownErrors(errors)).toEqual([]);
});

/** A switch of MetaCube's Boolean operations or Venn / Multi-sample folder, clicked */
function flip(page, label) {
    return page.evaluate((text) => {
        [...document.querySelectorAll('#settingsGUI .prism-control-row')]
            .find((r) => r.querySelector('.prism-control-label')?.textContent === text)
            .querySelector('.prism-toggle')
            .click();
    }, label);
}

/** MetaCube's Boolean and Venn, on or off: the Venn's choices, its boxes' colours ("in all N" first), its Levels rows */
const operations = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const venn = MC.ui.venn;
        return {
            boolean: MC.ui.booleans.booleans,
            venn: venn.enabled,
            samples: venn.selectedSamples.length,
            mode: venn.mode,
            k: venn.k,
            boxes: venn._boundingVolumes.map((m) => `#${m.material.color.getHexString()}`),
            levels: [...document.querySelectorAll('#venn-level-colors .prism-control-row')].map(
                (r) => `${r.querySelector('.prism-control-label').textContent} ${r.querySelector('input').value}`
            ),
        };
    });

test('Boolean on turns the Venn off, its choices kept: on again, its boxes come back in its Levels colours; another example greys its rows', async ({
    page,
}) => {
    const errors = await boot(page);
    await openLegionella(page);
    // Venn / Multi-sample > Levels: a colour per level of the 5 samples
    const levels = ['in all 5 #ff4444', 'in ≥ 4 #ff8844', 'in ≥ 3 #ffcc44', 'in ≥ 2 #44cc88', 'in ≥ 1 #4488ff'];
    expect((await operations(page)).levels).toEqual(levels);

    // Venn on, shared by at least 3: a box per level, in its colour
    await flip(page, 'Venn analysis');
    await page.evaluate(() => {
        const mode = [...document.querySelectorAll('#settingsGUI .prism-control-row')]
            .find((r) => r.querySelector('.prism-control-label')?.textContent === 'Mode')
            .querySelector('select');
        mode.value = 'atLeastK';
        mode.dispatchEvent(new Event('change'));
        const k = document.querySelector('#venn-k-row input');
        k.value = '3';
        k.dispatchEvent(new Event('input'));
    });
    const on = {
        boolean: false,
        venn: true,
        samples: 5,
        mode: 'atLeastK',
        k: 3,
        boxes: ['#ff4444', '#ff8844', '#ffcc44', '#44cc88', '#4488ff'],
        levels,
    };
    await expect.poll(() => operations(page)).toEqual(on);

    // Boolean on: the Venn off, its boxes gone, its samples, mode and k kept
    await flip(page, 'Boolean');
    await expect.poll(() => operations(page)).toEqual({ ...on, boolean: true, venn: false, boxes: [] });
    // Venn on again: Boolean off, its boxes back (none came back before)
    await flip(page, 'Venn analysis');
    await expect.poll(() => operations(page)).toEqual(on);

    // "in all 5" coloured through its picker: its box at once, and after Boolean on and off
    await page.locator('#venn-level-colors [data-level="0"] input').fill('#00ff66');
    const green = { ...on, boxes: ['#00ff66', ...on.boxes.slice(1)], levels: ['in all 5 #00ff66', ...levels.slice(1)] };
    await expect.poll(() => operations(page)).toEqual(green);
    await flip(page, 'Boolean');
    await expect.poll(() => operations(page)).toMatchObject({ boolean: true, venn: false, boxes: [] });
    await flip(page, 'Venn analysis');
    await expect.poll(() => operations(page)).toEqual(green);

    // Another example opened while the Venn is on: its switch off, its rows greyed (they stayed bright)
    await page.evaluate(() => {
        [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')]
            .find((el) => el.firstChild?.textContent === 'Prochlorococcus — 5 Ecotypes Venn')
            .click();
    });
    await expect
        .poll(() =>
            page.evaluate(async () => {
                const { MC } = await import('./plugins/metacube/MGS.2.state.js');
                const mode = [...document.querySelectorAll('#settingsGUI .prism-control-row')]
                    .find((r) => r.querySelector('.prism-control-label')?.textContent === 'Mode')
                    ?.querySelector('select');
                return {
                    project: MC.data.currentProject?.title,
                    venn: MC.ui.venn.enabled,
                    samples: document.querySelector('#venn-sample-checkboxes')?.style.opacity,
                    levels: document.querySelector('#venn-level-colors')?.style.opacity,
                    mode: mode?.disabled,
                };
            })
        )
        .toEqual({ project: 'Prochlorococcus marinus', venn: false, samples: '0.4', levels: '0.4', mode: true });
    expect(filterKnownErrors(errors)).toEqual([]);
});
