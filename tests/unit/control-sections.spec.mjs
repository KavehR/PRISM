/**
 * Control sections: a module or plugin adds a section to Visualization
 * Controls through the type registry — placed under the selection's folders
 * (ControlFactory.showSections), built at the first selection it applies to
 * and kept, taken out while it does not apply, put back and refreshed when it
 * does; told the selection's datasets (one, or a group's children). A schema
 * entry's folderOpen opens its group's folder.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__control-sections-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('a section sits under the selection folders, built once, kept while away', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { ControlPanel } = await import('../../src/ui/components/ControlPanel.js');
        const { ControlFactory } = await import('../../src/ui/components/ControlFactory.js');
        // The registry refuses a section without build() or applies()
        const refused = [];
        for (const def of [
            { id: 'no-build', applies: () => true },
            { id: 'no-applies', build: () => ({}) },
        ]) {
            try {
                typeRegistry.registerControlSection(def);
            } catch {
                refused.push(def.id);
            }
        }

        const panel = new ControlPanel({ title: 'Visualization Controls' });
        panel.mount(document.body);
        const factory = new ControlFactory(panel);
        const app = { tag: 'app' };
        const heard = [];
        typeRegistry.registerControlSection({
            id: 'probe-controls',
            applies: (datasets) => {
                heard.push(['applies', datasets.map((d) => d.name)]);
                return datasets.some((d) => d.name === 'A');
            },
            build: (given) => {
                heard.push(['build', given.tag]);
                const element = document.createElement('div');
                element.className = 'probe-section';
                return { element, refreshed: 0 };
            },
            refresh: (section, datasets) => {
                section.refreshed++;
                heard.push(['refresh', datasets.map((d) => d.name)]);
            },
        });

        const schema = [
            { id: 'shut', label: 'Shut', type: 'checkbox', group: 'Closed', default: true },
            { id: 'open', label: 'Open', type: 'checkbox', group: 'Opened', folderOpen: true, default: true },
        ];
        const zone = () =>
            [...panel.datasetContentElement.children].map(
                (el) => el.querySelector('.prism-folder-title')?.textContent ?? el.className
            );
        // A selection as the app makes it: its folders rebuilt, then the sections
        const select = (...datasets) => {
            factory.clearSchemaFolders();
            factory.buildFromSchema(schema, datasets[0], null);
            factory.showSections(datasets, app);
            return zone();
        };
        const A = { name: 'A' };
        const B = { name: 'B' };
        const unbuilt = select(B);
        const shown = select(A);
        const element = panel.datasetContentElement.querySelector('.probe-section');
        const away = select(B);
        const group = select(B, A);
        const kept = panel.datasetContentElement.querySelector('.probe-section') === element;
        const none = (factory.showSections([], app), zone());
        return {
            refused,
            unbuilt,
            shown,
            away,
            group,
            kept,
            none,
            open: [panel.getFolder('Closed').isOpen, panel.getFolder('Opened').isOpen],
            heard,
        };
    });
    expect(r.refused).toEqual(['no-build', 'no-applies']);
    // Not built while it does not apply; then under the folders, the same element each time
    expect(r.unbuilt).toEqual(['Closed', 'Opened']);
    expect(r.shown).toEqual(['Closed', 'Opened', 'probe-section']);
    expect(r.away).toEqual(['Closed', 'Opened']);
    expect(r.group).toEqual(['Closed', 'Opened', 'probe-section']);
    expect(r.kept).toBe(true);
    expect(r.none).toEqual(['Closed', 'Opened']);
    expect(r.open).toEqual([false, true]);
    expect(r.heard).toEqual([
        ['applies', ['B']],
        ['applies', ['A']],
        ['build', 'app'],
        ['refresh', ['A']],
        ['applies', ['B']],
        ['applies', ['B', 'A']],
        ['refresh', ['B', 'A']],
        ['applies', []],
    ]);
});
