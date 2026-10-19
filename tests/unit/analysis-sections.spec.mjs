/**
 * Analysis sections (H09b): a module adds a section to the Data Analysis
 * panel through the type registry — built once under the Sting Ray-Probe,
 * also when registered after the panel (at the next selection), shown while
 * it applies, and told of the panel's redraws, the timeline's playhead and
 * the panel's end. Marine Heat Waves is one, off in the app (no page
 * imports its module).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__analysis-sections-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('a module section sits under the probe, shows while it applies and hears the panel', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { DataAnalysisPanel } = await import('../../src/ui/panels/DataAnalysisPanel.js');
        const { projectManager } = await import('../../src/project/ProjectManager.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        // The registry refuses a section without build() or applies()
        const refused = [];
        for (const def of [
            { id: 'no-build', applies: () => true },
            { id: 'no-applies', build: () => ({}) },
        ]) {
            try {
                typeRegistry.registerAnalysisSection(def);
            } catch {
                refused.push(def.id);
            }
        }

        const panel = new DataAnalysisPanel(document.body, { APP: { layers: new Map() } });
        const heard = [];
        let applies = false;
        // Registered after the panel was built, as a module loaded later
        typeRegistry.registerAnalysisSection({
            id: 'probe-section',
            build: (p, body) => {
                heard.push(['build', p === panel]);
                return { folder: p.createFolder('Probe section', body).folder };
            },
            applies: () => applies,
            refresh: () => heard.push(['refresh']),
            playhead: (section, progress) => heard.push(['playhead', progress]),
            dispose: () => heard.push(['dispose']),
        });
        const unbuilt = panel.section('probe-section');
        const ds = new Dataset({ name: 'Coast', dataSpec: 'coastlines', dataSource: { type: 'file' } });
        projectManager.addDataset(ds);
        const select = async () => {
            projectManager.setActiveDataset(ds.id);
            await new Promise((resolve) => setTimeout(resolve, 0)); // the redraw comes a microtask later
            const folder = panel.section('probe-section').folder;
            return [folder.style.display, panel._noToolsPlaceholder.style.display];
        };
        const off = await select();
        applies = true;
        const on = await select();
        const folder = panel.section('probe-section').folder;
        const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;
        const order = [
            !!(panel._probeFolder.folder.compareDocumentPosition(folder) & FOLLOWS),
            !!(folder.compareDocumentPosition(panel._noToolsPlaceholder) & FOLLOWS),
        ];
        panel.setPlayhead(0.25);
        panel.dispose();
        return { refused, unbuilt, off, on, order, heard };
    });
    expect(r.refused).toEqual(['no-build', 'no-applies']);
    // Built at the next selection, after the probe, before the placeholder
    expect(r.unbuilt).toBeNull();
    expect(r.order).toEqual([true, true]);
    // Hidden (the placeholder shown) until it applies
    expect(r.off).toEqual(['none', '']);
    expect(r.on).toEqual(['', 'none']);
    expect(r.heard).toEqual([['build', true], ['refresh'], ['refresh'], ['playhead', 0.25], ['dispose']]);
});
