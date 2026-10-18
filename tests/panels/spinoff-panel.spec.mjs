/**
 * H19 regression: the Create Spin-off panel still builds and syncs, and
 * Generate publishes the spin-off page (src/ui/generators/spinoff.html, its
 * links relative to where it is published), after the dead global-clipping
 * UI, the unused generator locals and the old page were removed. Its rows
 * left out of the page (data only the author's app holds, a draped WMS
 * without an elevation DEM) say "not exported yet"; every other one travels
 * by reference.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { routeOgc } from '../helpers/ogc-fixtures.mjs';

/** The fixture's whole project in, its last bundle too (Mascle's 36 layers) */
const projectIn = (page) =>
    page.waitForFunction(
        () =>
            !!bundledId('vgg') &&
            projectManager.getAllDatasets().filter((d) => d.dataSpec === 'vector-features').length === 36,
        null,
        { timeout: 60000 }
    );

/** Click Generate Spin-off with that publish path, the request captured (no file written, no new tab) */
async function publish(page, publishPath) {
    return page.evaluate(async (path) => {
        const base = new URL('./', location.href).pathname; // app root path
        const panel = APP.spinoffPanel;
        const realFetch = window.fetch;
        const realOpen = window.open;
        const posted = [];
        window.fetch = async (url, opts) => {
            if (String(url).includes('publish-spinoff.php')) {
                posted.push({ url: new URL(String(url), location.href).href, ...JSON.parse(opts.body) });
                return new Response(JSON.stringify({ ok: true, url: base + 'programs/x.html' }));
            }
            return realFetch(url, opts);
        };
        window.open = () => null;
        panel._selections.about.publishPath = path;
        [...panel.panel.querySelectorAll('button')].find((b) => b.textContent === 'Generate Spin-off').click();
        for (let i = 0; i < 100 && !posted.length; i++) await new Promise((res) => setTimeout(res, 100));
        window.fetch = realFetch;
        window.open = realOpen;
        return { base, origin: location.origin, posted: posted[0] ?? null, labels: panel.panel.textContent };
    }, publishPath);
}

test('spin-off panel builds, syncs and generates a page', async ({ prismPage: page }) => {
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const r = await page.evaluate(async () => {
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        panel._syncFromGlobals();
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const html = await new SpinoffGenerator().generate(APP, panel.getSpinoffConfig());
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
    expect(r.html).toContain('src/app/SpinoffPage.js"');
    expect(r.html).not.toContain('AppInitializer');
    expect(pageErrors).toEqual([]);
});

test('spin-off paths: the page finds PRISM from where it is published, the request goes to this install (H01)', async ({
    prismPage: page,
}) => {
    // The whole project
    await projectIn(page);
    await page.evaluate(() => APP.spinoffPanel.show());
    const r = await publish(page, 'programs/h01-probe.html');
    await page.evaluate(() => APP.spinoffPanel.hide());
    const doc = r.posted?.html ?? '';
    expect(r.posted?.url).toBe(`${r.origin}${r.base}api/publish-spinoff.php`);
    expect(r.posted?.path).toBe('programs/h01-probe.html');
    expect(doc).toContain('<script type="module" src="../src/app/SpinoffPage.js">');
    expect(doc).toContain('href="../src/ui/styles/main.css"');
    expect(doc).not.toContain(`${r.base}src/`);
    expect(r.labels).toContain(`Publish Path (under ${r.base})`);
    expect(r.labels).toContain(`File will be published at ${r.base}{path} and opened in a new tab`);
});

test('rows the spin-off page leaves out say "not exported yet" (K08)', async ({ prismPage: page }) => {
    // The whole project, an earthquake catalogue saved to the author's disk (Convert to Static ›
    // Download) and a WMS draped on GEBCO
    await projectIn(page);
    await routeOgc(page);
    const marks = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const onDisk = new Dataset({
            name: 'Quakes on disk',
            dataSpec: 'vector-features',
            dataSource: { type: 'file', format: 'geojson', path: 'Quakes_on_disk.geojson' },
        });
        onDisk._geoJsonFeatures = [
            { type: 'Feature', geometry: { type: 'Point', coordinates: [10, 40] }, properties: {} },
        ];
        await APP.layers.create(onDisk).ready;
        projectManager.addDataset(onDisk);
        const draped = new Dataset({
            name: 'WMS draped',
            dataSpec: 'wms',
            dataSource: { type: 'wms' },
            dataMetadata: { bounds: { lon: [2, 12], lat: [40, 46], depth: [0, 0] } },
            wmsMetadata: {
                serverUrl: 'https://ogc.test/wms',
                layerName: 'a',
                formats: ['image/png'],
                tileMode: true,
                drapeOnTerrain: true,
            },
        });
        APP.layers.create(draped);
        projectManager.addDataset(draped);

        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const marked = (id) => panel._exportMarks.get(id)?.style.display !== 'none';
        const tick = (id, on) => {
            const name = projectManager.getDataset(id).name;
            const row = [...document.querySelectorAll('.spinoff-dataset-row')].find((r) =>
                [...r.children].some((c) => c.textContent === name)
            );
            const box = row.querySelector('.spinoff-checkbox');
            box.checked = on;
            box.dispatchEvent(new Event('change'));
        };
        const onPage = async () => {
            const html = await new SpinoffGenerator().generate(APP, panel.getSpinoffConfig());
            const doc = new DOMParser().parseFromString(html, 'text/html');
            return JSON.parse(doc.getElementById('manifest').textContent).entries.map((e) => e.id);
        };
        const gebco = bundledId('gebco');
        const mascle = (ds) => ds?.dataMetadata?.group === 'CIESM Geosciences';
        const fault = projectManager.getAllDatasets().find(mascle);
        const page1 = await onPage();
        const out = {
            gebco: marked(gebco),
            vgga: marked(bundledId('vgg')),
            volume: marked(bundledId('uup07')),
            fault: marked(fault.id),
            draped: marked(draped.id),
            onDisk: marked(onDisk.id),
            text: panel._exportMarks.get(onDisk.id)?.textContent,
            onPage: [fault.id, bundledId('vgg'), draped.id, onDisk.id].map((id) => page1.includes(id)),
            faultsOnPage: page1.filter((id) => mascle(projectManager.getDataset(id))).length,
        };
        // GEBCO unticked: no elevation DEM left to drape the WMS on (VGGA's values are not metres)
        tick(gebco, false);
        out.withoutGebco = { draped: marked(draped.id), onPage: (await onPage()).includes(draped.id) };
        tick(gebco, true);
        out.gebcoBack = marked(draped.id);
        // Left out of the page, a dataset needs no mark
        tick(onDisk.id, false);
        out.onDiskUnchecked = marked(onDisk.id);
        panel.hide();
        return out;
    });
    expect(marks).toEqual({
        gebco: false,
        vgga: false,
        volume: false,
        fault: false,
        draped: false,
        onDisk: true,
        text: 'not exported yet',
        // fault, VGGA, the draped WMS on the page; the disk file not
        onPage: [true, true, true, false],
        faultsOnPage: 36,
        withoutGebco: { draped: true, onPage: false },
        gebcoBack: false,
        onDiskUnchecked: false,
    });
});

test('a spin-off of the whole project carries every dataset, by reference', async ({ prismPage: page }) => {
    // The whole project: coastlines, DEMs, tracks, UU-P07, the IHO files, the stations, Mascle's layers
    await projectIn(page);
    const r = await page.evaluate(async () => {
        const { carried } = await import('./src/ui/generators/SpinoffGenerator.js');
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const all = projectManager.getAllDatasets();
        const marked = (id) => panel._exportMarks.get(id)?.style.display !== 'none';
        return {
            kept: all.map((d) => d.name).sort(),
            uncarried: all.filter((d) => !carried(d)).map((d) => d.name),
            marked: all.filter((d) => marked(d.id)).map((d) => d.name),
            mascle: all.filter((d) => d.dataMetadata?.group === 'CIESM Geosciences').length,
        };
    });
    const made = await publish(page, 'programs/HMS/thin-probe.html');
    await page.evaluate(() => APP.spinoffPanel.hide());
    const page2 = await page.evaluate((html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return {
            entry: doc.querySelector('script[type="module"]')?.getAttribute('src'),
            entries: JSON.parse(doc.getElementById('manifest')?.textContent ?? '{"entries":[]}')
                .entries.map((e) => e.name)
                .sort(),
        };
    }, made.posted?.html ?? '');
    expect(r.kept).toContain('Yelkouan Tracking');
    expect(r.kept).toContain('UU-P07 - Mantle Temperature Anomalies');
    expect(r.kept).toContain('S-111 Surface Currents');
    expect(r.kept).toContain('S-102 Bathymetry');
    expect(r.kept).toContain('S-104 Water Level');
    expect(r.kept).toContain('La Spezia Water Column');
    expect(r.mascle).toBe(36);
    // Every type carried, nothing marked
    expect(r.uncarried).toEqual([]);
    expect(r.marked).toEqual([]);
    expect(made.posted?.path).toBe('programs/HMS/thin-probe.html');
    expect(page2.entry).toBe('../../src/app/SpinoffPage.js');
    expect(page2.entries).toEqual(r.kept);
});
