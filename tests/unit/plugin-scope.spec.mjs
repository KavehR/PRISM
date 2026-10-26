/**
 * Plugin scope: PRISM hands each plugin a scope when it loads (load(scope));
 * what the plugin keeps there (dispose(fn), listen(target, type, fn)) is
 * undone when it is switched off, after its unload, newest first, a failing
 * cleanup not stopping the others; its next load gets a new scope. The
 * plugin here is served from memory (page.route), nothing written in the repo.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__plugin-scope-harness.html`;
const IMPORTS = importsFor('../../');
// A plugin keeping in its scope what a real one would: a listener, a cleanup
const PLUGIN = `
let unloads = 0;
export function load(scope) {
    const n = (window.__loads = (window.__loads || 0) + 1);
    scope.listen(document, 'probe', () => window.__heard.push('load ' + n));
    scope.dispose(() => window.__heard.push('cleanup ' + n + ' (unloads ' + unloads + ')'));
}
export function unload() {
    unloads++;
    return true;
}
`;

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.route('**/plugins/scope-probe/index.js', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: PLUGIN })
    );
    await page.goto(HARNESS_URL);
});

test('a scope undoes what the plugin kept there, newest first, after its unload', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { createPluginScope } = await import('../../src/app/Plugins.js');
        const heard = [];
        const scope = createPluginScope();
        const target = new EventTarget();
        scope.listen(target, 'ping', () => heard.push('ping'));
        scope.dispose(() => heard.push('first kept'));
        scope.dispose(() => {
            throw new Error('a failing cleanup');
        });
        scope.dispose(() => heard.push('last kept'));
        target.dispatchEvent(new Event('ping'));
        scope.close();
        target.dispatchEvent(new Event('ping'));
        scope.close();
        return heard;
    });
    expect(r).toEqual(['ping', 'last kept', 'first kept']);
});

test('switched off, its scope closes; switched on, a new scope', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { switchPlugin } = await import('../../src/app/Plugins.js');
        window.__heard = [];
        const app = { plugins: [], menuActions: {}, menuBar: { addMenu() {}, removeMenu() {} } };
        const probe = () => document.dispatchEvent(new Event('probe'));
        const steps = [];
        await switchPlugin(app, 'scope-probe', true);
        probe();
        steps.push([...window.__heard]);
        await switchPlugin(app, 'scope-probe', false);
        probe();
        steps.push([...window.__heard]);
        await switchPlugin(app, 'scope-probe', true);
        probe();
        steps.push([...window.__heard]);
        return { steps, loaded: app.plugins.map((p) => p.id) };
    });
    expect(r.steps).toEqual([
        ['load 1'],
        // After its unload: its cleanup ran, its listener is off
        ['load 1', 'cleanup 1 (unloads 1)'],
        // Its next load: a new scope, the old listener still off
        ['load 1', 'cleanup 1 (unloads 1)', 'load 2'],
    ]);
    expect(r.loaded).toEqual(['scope-probe']);
});
