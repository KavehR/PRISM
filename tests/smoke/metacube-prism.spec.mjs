/**
 * MetaCube inside prism-app (plugins/metacube/plugin.js): MetaCube > Examples >
 * Legionella opens it on first use, its MetaDAG window docked right of the
 * map (the map keeps half the width), the dataset listed in the Outliner and
 * selected, its Sort folder in Visualization Controls (its group row's too),
 * PRISM's look as it was. Tracked data only, off the network.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test('MetaCube > Examples > Legionella opens MetaCube beside the map', async ({ page }) => {
    // The mega-graph's KEGG categories go through the CORS proxy
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    const errors = [];
    // The hosts MetaCube's opening reaches (PRISM's boot is not its business:
    // Spector's UI font comes from Google)
    const hosts = new Set();
    let opening = false;
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('request', (r) => opening && hosts.add(new URL(r.url()).hostname));
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () =>
            !!window.APP?.menuBar &&
            !!window.APP?.controlFactory &&
            !!document.querySelector('#outliner-panel .fancytree-title'),
        null,
        { timeout: 90000 }
    );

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

    const opened = await page.evaluate(() => {
        const dock = window.APP.dockManager;
        const panel = window.APP.metadagPanel;
        const ds = window.APP.projectManager.getActiveDataset();
        const leaves = [...window.APP.controlPanel.element.querySelectorAll('*')].filter((e) => !e.children.length);
        return {
            edge: dock.getDockedEdge(panel),
            width: panel.dockWidth,
            map: dock.container.getBoundingClientRect().width,
            inRoot: !!panel.panelElement.closest('#metacube-root.metacube'),
            listed: document.querySelector('#outliner-panel').textContent.includes(ds.name),
            sort: leaves.filter((e) => e.textContent.trim() === 'Sort').length,
        };
    });
    expect(opened.edge).toBe('right');
    expect(Math.abs(opened.width - map / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(opened.map - map / 2)).toBeLessThanOrEqual(1);
    expect(opened).toMatchObject({ inRoot: true, listed: true, sort: 1 });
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
    expect([...hosts].filter((h) => !['localhost', '127.0.0.1'].includes(h))).toEqual([]);
    expect(filterKnownErrors(errors)).toEqual([]);
});
