/**
 * H19 regression: the Create Spin-off panel still builds and syncs, and the
 * generator still emits a page, after the dead global-clipping UI and the
 * unused generator locals were removed.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** The fixture's whole project in, its last bundle (Mascle's faults) too: types the new page does not draw yet */
const projectIn = (page) =>
    page.waitForFunction(
        () => !!bundledId('vgg') && projectManager.getAllDatasets().some((d) => d.dataSpec === 'vector-features'),
        null,
        { timeout: 60000 }
    );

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
        const badges = { volume: badge(bundledId('uup07')), dem: badge(bundledId('gebco')) };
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
    // The whole project: the old page, whose per-type picks leave VGGA out
    await projectIn(page);
    const marks = await page.evaluate(async () => {
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const marked = (id) => panel._exportMarks.get(id)?.style.display !== 'none';
        const out = {
            gebco: marked(bundledId('gebco')),
            vgga: marked(bundledId('vgg')),
            volume: marked(bundledId('uup07')),
            text: panel._exportMarks.get(bundledId('vgg'))?.textContent,
        };
        // Left out of the page, a dataset needs no mark
        const row = [...document.querySelectorAll('.spinoff-dataset-row')].find((r) =>
            [...r.children].some((c) => c.textContent === 'SWOT - VGGA 2025')
        );
        const checkbox = row.querySelector('.spinoff-checkbox');
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event('change'));
        out.vggaUnchecked = marked(bundledId('vgg'));
        panel.hide();
        return out;
    });
    expect(marks).toEqual({ gebco: false, vgga: true, volume: false, text: 'not exported yet', vggaUnchecked: false });
});

test('a spin-off of only coastlines, DEMs, tracks, volumes, vector fields, 2-D fields and stations gets the new page; its marks follow that page', async ({
    prismPage: page,
}) => {
    // The whole project, before the other types are unticked
    await projectIn(page);
    const r = await page.evaluate(async () => {
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const rowOf = (name) =>
            [...document.querySelectorAll('.spinoff-dataset-row')].find((row) =>
                [...row.children].some((c) => c.textContent === name)
            );
        const kept = [];
        for (const ds of projectManager.getAllDatasets()) {
            const moved = ['coastlines', 'dem', 'tracks', 'volume', 'vector-field', '2d-field', 'ts-water-column'];
            if (moved.includes(typeRegistry.resolve(ds.dataSpec))) {
                kept.push(ds.name);
                continue;
            }
            const box = rowOf(ds.name).querySelector('.spinoff-checkbox');
            box.checked = false;
            box.dispatchEvent(new Event('change'));
        }
        // The old page left VGGA out (one GEBCO-named DEM); the new page takes it, Yelkouan, UU-P07, the S-111
        // currents, the IHO surfaces and the stations, by reference
        const marked = (id) => panel._exportMarks.get(id)?.style.display !== 'none';
        const named = (name) => projectManager.getAllDatasets().find((d) => d.name === name)?.id;
        const marks = {
            gebco: marked(bundledId('gebco')),
            vgga: marked(bundledId('vgg')),
            yelkouan: marked(bundledId('yelkouan')),
            uup07: marked(bundledId('uup07')),
            s111: marked(named('S-111 Surface Currents')),
            s102: marked(named('S-102 Bathymetry')),
            s104: marked(named('S-104 Water Level')),
            station: marked(named('La Spezia Water Column')),
        };

        // Publish without writing a file: capture the request, skip the new tab
        const realFetch = window.fetch;
        const realOpen = window.open;
        const posted = [];
        window.fetch = async (url, opts) => {
            if (String(url).includes('publish-spinoff.php')) {
                posted.push(JSON.parse(opts.body));
                return new Response(JSON.stringify({ ok: true, url: 'about:blank' }));
            }
            return realFetch(url, opts);
        };
        window.open = () => null;
        panel._selections.about.publishPath = 'programs/HMS/thin-probe.html';
        [...panel.panel.querySelectorAll('button')].find((b) => b.textContent === 'Generate Spin-off').click();
        for (let i = 0; i < 100 && !posted.length; i++) await new Promise((res) => setTimeout(res, 100));
        window.fetch = realFetch;
        window.open = realOpen;
        panel.hide();
        const html = posted[0]?.html ?? '';
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return {
            kept: kept.sort(),
            marks,
            path: posted[0]?.path,
            entry: doc.querySelector('script[type="module"]')?.getAttribute('src'),
            old: html.includes('AppInitializer'),
            entries: JSON.parse(doc.getElementById('manifest')?.textContent ?? '{"entries":[]}')
                .entries.map((e) => e.name)
                .sort(),
        };
    });
    expect(r.kept).toContain('Yelkouan Tracking');
    expect(r.kept).toContain('UU-P07 - Mantle Temperature Anomalies');
    expect(r.kept).toContain('S-111 Surface Currents');
    expect(r.kept).toContain('S-102 Bathymetry');
    expect(r.kept).toContain('S-104 Water Level');
    expect(r.kept).toContain('La Spezia Water Column');
    expect(r.marks).toEqual({
        gebco: false,
        vgga: false,
        yelkouan: false,
        uup07: false,
        s111: false,
        s102: false,
        s104: false,
        station: false,
    });
    expect(r.path).toBe('programs/HMS/thin-probe.html');
    expect(r.entry).toBe('../../src/app/SpinoffPage.js');
    expect(r.old).toBe(false);
    expect(r.entries).toEqual(r.kept);
});
