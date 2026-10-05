/**
 * H19 regression: the Create Spin-off panel still builds and syncs, and the
 * generator still emits a page, after the dead global-clipping UI and the
 * unused generator locals were removed.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('spin-off panel builds, syncs and generates a page', async ({ prismPage: page }) => {
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const r = await page.evaluate(async () => {
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        panel._syncFromGlobals();
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const html = new SpinoffGenerator().generate(panel.getSpinoffConfig());
        panel.hide();
        return {
            globalKeys: [...panel._globalControls.keys()].filter((k) => !k.includes('_clip_')),
            html,
        };
    });
    expect(r.globalKeys).toEqual(['projection', 'camera']);
    expect(r.html).toContain('<div id="canvas-container"');
    expect(r.html).toContain('new AppInitializer(APP, config, {');
    expect(pageErrors).toEqual([]);
});
