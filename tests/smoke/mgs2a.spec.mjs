/**
 * Metacube smoke: its page (plugins/metacube/index.html) boots against the
 * shared PRISM modules it imports (Outliner, ControlPanel, ControlFactory,
 * DockManager, bridges, ProjectManager, Dataset, RawDataPanel) and its
 * bundled example registers a Metagenome dataset with controls. The old
 * address, MGS.2a.html, forwards to it.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

const PAGE_URL = `${APP_BASE}/plugins/metacube/index.html`;

async function boot(page, url = PAGE_URL) {
    const errors = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    await page.goto(url);
    await page.waitForFunction(() => !!window.APP?.outlinerPanel && !!window.APP?.mcSettings, null, {
        timeout: 30000,
    });
    return errors;
}

test('MGS.2a loads without errors and shows the Outliner', async ({ page }) => {
    const errors = await boot(page);
    // Startup fetches: KEGG catalogs, mega-graph.
    await page.waitForTimeout(2000);
    await expect(page.locator('#outliner-panel')).toBeVisible();
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('MGS.2a.html forwards to the plugin page, query kept', async ({ page }) => {
    const errors = await boot(page, `${APP_BASE}/MGS.2a.html?from=old-link`);
    expect(page.url()).toMatch(/\/plugins\/metacube\/index\.html\?from=old-link$/);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('MGS.2a example registers a Metagenome dataset with controls', async ({ page }) => {
    const errors = await boot(page);
    await page.evaluate(() => {
        const items = [...document.querySelectorAll('.prism-menu-dropdown-item')];
        items.find((el) => el.textContent.trim() === 'Korean vs Western diet').click();
    });
    await expect
        .poll(() => page.evaluate(() => window.APP.projectManager.getDatasetCount()), { timeout: 30000 })
        .toBe(1);

    const state = await page.evaluate(async () => {
        const { DataSpec } = await import('../../src/project/Dataset.js');
        const { createBridgeForDataset } = await import('../../src/ui/bridges/ControlBridges.js');
        const { eventBus } = await import('../../src/utils/EventBus.js');
        const ds = window.APP.projectManager.getActiveDataset();
        createBridgeForDataset(window.APP, ds).applyValue('links_opacity', 0.33);
        // Clicking a MetaDAG sample in the Outliner selects it in the 3-D view
        const selected = [];
        eventBus.on('metadag:node:selected', (e) => selected.push([e.nodeType, e.name]));
        let sample = null;
        window.APP.outlinerPanel.fancytree.visit((n) => {
            if (!sample && n.data.isMetaDAGSample) sample = n;
        });
        sample.setActive();
        return {
            // The sample's rows: its pathways, then each pathway's reactions
            samplePathways: sample.children?.length,
            firstPathwayReactions: sample.children?.[0]?.children?.length,
            metagenome: ds.dataSpec === DataSpec.METAGENOME,
            inOutliner: document.querySelector('#outliner-panel').textContent.includes(ds.name),
            outlinerNodes: document.querySelectorAll('#outliner-panel .fancytree-node').length,
            hasControl: window.APP.controlPanel.element.textContent.includes('Reactions opacity'),
            // Its type's folders, then its operations (a registered section)
            zone: [...window.APP.controlPanel.datasetContentElement.querySelectorAll('.prism-folder-title')].map(
                (e) => e.textContent
            ),
            linksOpacity: window.APP.mcSettings.links_opacity,
            selected,
        };
    });
    expect(state.metagenome).toBe(true);
    expect(state.inOutliner).toBe(true);
    expect(state.outlinerNodes).toBeGreaterThan(1);
    expect(state.hasControl).toBe(true);
    expect(state.zone).toEqual(['Rendering', 'Layout', 'Sort', 'Boolean operations', 'Venn / Multi-sample']);
    expect(state.linksOpacity).toBe(0.33);
    expect(state.samplePathways).toBe(154);
    expect(state.firstPathwayReactions).toBeGreaterThan(0);
    expect(state.selected).toEqual([['sample', 'Korean_pan_pathways (154)']]);
    expect(filterKnownErrors(errors)).toEqual([]);
});
