/**
 * H19 regression: the Create Spin-off panel still builds and syncs, and
 * Generate publishes the spin-off page (src/ui/generators/spinoff.html, its
 * links relative to where it is published), after the dead global-clipping
 * UI, the unused generator locals and the old page were removed. Its rows
 * left out of the page (types spin-offs do not carry yet) say "not exported
 * yet"; every other one travels by reference.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

/** The fixture's whole project in, its last bundle (Mascle's faults) too: a type spin-offs do not carry yet */
const projectIn = (page) =>
    page.waitForFunction(
        () => !!bundledId('vgg') && projectManager.getAllDatasets().some((d) => d.dataSpec === 'vector-features'),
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
    // The whole project, a type spin-offs do not carry yet with it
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
    // The whole project: Mascle's faults are of a type spin-offs do not carry yet
    await projectIn(page);
    const marks = await page.evaluate(async () => {
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const marked = (id) => panel._exportMarks.get(id)?.style.display !== 'none';
        const fault = projectManager.getAllDatasets().find((d) => d.dataSpec === 'vector-features');
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const html = await new SpinoffGenerator().generate(APP, panel.getSpinoffConfig());
        const manifest = JSON.parse(
            new DOMParser().parseFromString(html, 'text/html').getElementById('manifest').textContent
        );
        const out = {
            gebco: marked(bundledId('gebco')),
            vgga: marked(bundledId('vgg')),
            volume: marked(bundledId('uup07')),
            fault: marked(fault.id),
            text: panel._exportMarks.get(fault.id)?.textContent,
            faultsOnPage: manifest.entries.filter((e) => e.type === 'vector-features').length,
            vggaOnPage: manifest.entries.some((e) => e.id === bundledId('vgg')),
        };
        // Left out of the page, a dataset needs no mark
        const row = [...document.querySelectorAll('.spinoff-dataset-row')].find((r) =>
            [...r.children].some((c) => c.textContent === fault.name)
        );
        const checkbox = row.querySelector('.spinoff-checkbox');
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event('change'));
        out.faultUnchecked = marked(fault.id);
        panel.hide();
        return out;
    });
    expect(marks).toEqual({
        gebco: false,
        vgga: false,
        volume: false,
        fault: true,
        text: 'not exported yet',
        faultsOnPage: 0,
        vggaOnPage: true,
        faultUnchecked: false,
    });
});

test('a spin-off of coastlines, DEMs, tracks, volumes, vector fields, 2-D fields and stations carries them all, by reference', async ({
    prismPage: page,
}) => {
    // The whole project, before the other types are unticked
    await projectIn(page);
    const r = await page.evaluate(async () => {
        const { carried } = await import('./src/ui/generators/SpinoffGenerator.js');
        const panel = APP.spinoffPanel;
        panel.show();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const rowOf = (name) =>
            [...document.querySelectorAll('.spinoff-dataset-row')].find((row) =>
                [...row.children].some((c) => c.textContent === name)
            );
        const kept = [];
        for (const ds of projectManager.getAllDatasets()) {
            if (carried(ds)) {
                kept.push(ds.name);
                continue;
            }
            const box = rowOf(ds.name).querySelector('.spinoff-checkbox');
            box.checked = false;
            box.dispatchEvent(new Event('change'));
        }
        // VGGA (the old page's per-type picks left it out), Yelkouan, UU-P07, the S-111 currents, the IHO
        // surfaces and the stations travel by reference
        const marked = (id) => panel._exportMarks.get(id)?.style.display !== 'none';
        const named = (name) => projectManager.getAllDatasets().find((d) => d.name === name)?.id;
        return {
            kept: kept.sort(),
            marks: {
                gebco: marked(bundledId('gebco')),
                vgga: marked(bundledId('vgg')),
                yelkouan: marked(bundledId('yelkouan')),
                uup07: marked(bundledId('uup07')),
                s111: marked(named('S-111 Surface Currents')),
                s102: marked(named('S-102 Bathymetry')),
                s104: marked(named('S-104 Water Level')),
                station: marked(named('La Spezia Water Column')),
            },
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
    expect(made.posted?.path).toBe('programs/HMS/thin-probe.html');
    expect(page2.entry).toBe('../../src/app/SpinoffPage.js');
    expect(page2.entries).toEqual(r.kept);
});
