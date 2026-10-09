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
        // Dataset rows: [icon, name, type badge] — icon and label from the type registration
        const badge = (id) => {
            const name = projectManager.getDataset(id).name;
            const row = [...document.querySelectorAll('.spinoff-dataset-row')].find((r) =>
                [...r.children].some((c) => c.textContent === name)
            );
            const kids = [...(row?.children || [])].map((c) => c.textContent);
            const i = kids.indexOf(name);
            return [kids[i - 1], kids[i + 1]];
        };
        const badges = { volume: badge(projectManager.volumeDatasetId), dem: badge(projectManager.gebcoDatasetId) };
        panel.hide();
        return {
            globalKeys: [...panel._globalControls.keys()].filter((k) => !k.includes('_clip_')),
            html,
            badges,
        };
    });
    expect(r.badges).toEqual({ volume: ['▦', '3D Volumetric'], dem: ['☰', 'Tiled DEM'] });
    expect(r.globalKeys).toEqual(['projection', 'camera']);
    expect(r.html).toContain('<div id="canvas-container"');
    expect(r.html).toContain('new AppInitializer(APP, config, {');
    expect(pageErrors).toEqual([]);
});

test('spin-off paths come from the install location (H01)', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const base = new URL('./', location.href).pathname; // app root path
        const panel = APP.spinoffPanel;
        panel.show();
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const html = new SpinoffGenerator().generate(panel.getSpinoffConfig());

        // Publish without writing a file: capture the request, skip the new tab.
        const realFetch = window.fetch;
        const realOpen = window.open;
        const calls = [];
        window.fetch = async (url, opts) => {
            if (String(url).includes('publish-spinoff.php')) {
                calls.push(new URL(String(url), location.href).href);
                return new Response(JSON.stringify({ ok: true, url: base + 'programs/x.html' }));
            }
            return realFetch(url, opts);
        };
        window.open = () => null;
        panel._selections.about.publishPath = 'programs/h01-probe.html';
        const btn = [...panel.panel.querySelectorAll('button')].find((b) => b.textContent === 'Generate Spin-off');
        btn.click();
        await new Promise((res) => setTimeout(res, 500));
        window.fetch = realFetch;
        window.open = realOpen;
        const labels = panel.panel.textContent;
        panel.hide();
        return { base, origin: location.origin, html, calls, labels };
    });
    expect(r.html).toContain(`from '${r.base}src/app/AppInitializer.js'`);
    expect(r.html).toContain(`href="${r.base}src/ui/styles/main.css?`);
    expect(r.html).toContain(`"_basePath":"${r.base}"`);
    expect(r.calls).toEqual([`${r.origin}${r.base}api/publish-spinoff.php`]);
    expect(r.labels).toContain(`Publish Path (under ${r.base})`);
    expect(r.labels).toContain(`File will be published at ${r.base}{path} and opened in a new tab`);
});

test('rows the spin-off page leaves out say "not exported yet" (K08)', async ({ prismPage: page }) => {
    await page.waitForFunction(() => !!projectManager.vggDatasetId, null, { timeout: 60000 });
    const marks = await page.evaluate(async () => {
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const marked = (id) => panel._exportMarks.get(id)?.style.display !== 'none';
        const out = {
            gebco: marked(projectManager.gebcoDatasetId),
            vgga: marked(projectManager.vggDatasetId),
            volume: marked(projectManager.volumeDatasetId),
            text: panel._exportMarks.get(projectManager.vggDatasetId)?.textContent,
        };
        // Left out of the page, a dataset needs no mark
        const row = [...document.querySelectorAll('.spinoff-dataset-row')].find((r) =>
            [...r.children].some((c) => c.textContent === 'SWOT - VGGA 2025')
        );
        const checkbox = row.querySelector('.spinoff-checkbox');
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event('change'));
        out.vggaUnchecked = marked(projectManager.vggDatasetId);
        panel.hide();
        return out;
    });
    expect(marks).toEqual({ gebco: false, vgga: true, volume: false, text: 'not exported yet', vggaUnchecked: false });
});
