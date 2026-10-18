/**
 * A spin-off of coastlines, DEMs and tracks gets the new page
 * (src/ui/generators/spinoff.html): made by Create Spin-off from the app's
 * project and served from memory where it is published (never written), it
 * boots its manifest through the shared start-up (src/app/SpinoffPage.js):
 * the datasets and their layers, the selection, its menus, the Outliner, the
 * loading message gone, the status bar's FPS and mode, the pan buttons, no
 * errors; the tracks drawn as in the app, with their timeline, Raw Data and
 * tooltip; the author's clipping box and a DEM's own box.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test.setTimeout(180000);

const PUBLISHED = 'programs/HMS/__thin-coast-dem.html';
const TRACKS_PUBLISHED = 'programs/HMS/Yelkouan_Shearwater/__thin-tracks.html';
const CLIP_PUBLISHED = 'programs/HMS/__thin-clip.html';

/** The app boots coastlines, GEBCO and Yelkouan over the Mediterranean, Yelkouan selected */
const TRACKS_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Tracks spin-off',
            bundles: ['coastlines', 'gebco', 'yelkouan'],
            view: { viewport: { lonMin: 0, lonMax: 40, latMin: 28, latMax: 48 } },
            select: 'yelkouan',
        },
    },
};

/** The app boots coastlines and both DEMs over the Mediterranean, GEBCO selected */
const CLIP_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Clipping spin-off',
            bundles: ['coastlines', 'gebco', 'vgg'],
            view: { viewport: { lonMin: 0, lonMax: 40, latMin: 28, latMax: 48 } },
            select: 'gebco',
        },
    },
};
// The author's shared clipping box and GEBCO's own (degrees)
const CLIP_BOX = { west: 10, east: 30, south: 34, north: 44 };
const GEBCO_BOX = { west: 12, east: 20, south: 36, north: 42 };

test('a coastlines + DEM spin-off: the new page boots its manifest from where it is published', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getAllDatasets().length >= 2,
        null,
        { timeout: 120000 }
    );
    const made = await page.evaluate(async (path) => {
        const { SpinoffGenerator, thinPage } = await import('./src/ui/generators/SpinoffGenerator.js');
        const config = APP.spinoffPanel.getSpinoffConfig();
        config.about.title = 'Thin probe';
        config.about.publishPath = path;
        return {
            names: config.datasets
                .filter((d) => d.included)
                .map((d) => d.name)
                .sort(),
            thin: thinPage(config.datasets),
            html: await new SpinoffGenerator().generateThin(APP, config),
        };
    }, PUBLISHED);
    expect(made.thin).toBe(true);

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message') &&
            document.getElementById('fps-value').textContent !== '--',
        made.names.length,
        { timeout: 120000 }
    );
    const r = await page.evaluate(() => {
        const right = document.querySelector('#nav-overlay button[data-key="ArrowRight"]');
        right.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        const held = APP.viewportManager.keys.ArrowRight;
        right.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        return {
            names: projectManager
                .getAllDatasets()
                .map((d) => d.name)
                .sort(),
            layers: projectManager.getAllDatasets().every((d) => !!APP.layers.get(d.id)),
            selected: !!projectManager.activeDatasetId,
            title: document.title,
            windows: [...document.querySelectorAll('.prism-menubar [data-menu-id="windows"] [data-action]')].map(
                (el) => el.dataset.action
            ),
            outliner: APP.outlinerPanel.panelElement.style.display !== 'none',
            fps: Number(document.getElementById('fps-value').textContent) >= 0,
            mode: document.getElementById('mode-value').textContent,
            buttons: [held, APP.viewportManager.keys.ArrowRight],
        };
    });
    expect(r.names).toEqual(made.names);
    expect(r.layers).toBe(true);
    expect(r.selected).toBe(true);
    expect(r.title).toBe('Thin probe');
    // What any page does, and the optional panels: no Remote Data, Console or Reset Layout
    expect(r.windows).toEqual([
        'window:outliner',
        'window:controls',
        'window:timeline',
        'window:history',
        'window:performance',
        'window:gradient',
        'window:analysis',
        'window:legend',
        'window:raw-data',
        'window:fullscreen',
    ]);
    expect(r.outliner).toBe(true);
    expect(r.fps).toBe(true);
    expect(r.mode).toBe('Planar');
    expect(r.buttons).toEqual([true, false]);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('a coastlines + GEBCO + Yelkouan spin-off: the new page draws the tracks as the app does', async ({ page }) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: TRACKS_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getActiveDataset()?.dataSpec === 'tracks',
        null,
        { timeout: 120000 }
    );
    const made = await page.evaluate(async (path) => {
        const { SpinoffGenerator, thinPage } = await import('./src/ui/generators/SpinoffGenerator.js');
        const layer = APP.layers.get(projectManager.activeDatasetId);
        await layer.ready;
        const t = layer.renderer;
        const config = APP.spinoffPanel.getSpinoffConfig();
        config.about.title = 'Tracks probe';
        config.about.publishPath = path;
        return {
            names: config.datasets
                .filter((d) => d.included)
                .map((d) => d.name)
                .sort(),
            thin: thinPage(config.datasets),
            fixes: t.dataLoader.allData.length,
            individuals: Object.keys(t.dataLoader.dataByIndividual).length,
            frame: { ...t.viewport, ...t.meshScale },
            html: await new SpinoffGenerator().generateThin(APP, config),
        };
    }, TRACKS_PUBLISHED);
    expect(made.thin).toBe(true);
    expect(made.names).toContain('Yelkouan Tracking');

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${TRACKS_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${TRACKS_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.names.length,
        { timeout: 120000 }
    );
    const r = await page.evaluate(async (frame) => {
        const tracks = projectManager.getAllDatasets().find((d) => d.dataSpec === 'tracks');
        const layer = APP.layers.get(tracks.id);
        const drawn = await layer.ready;
        const t = layer.renderer;
        const here = { ...t.viewport, ...t.meshScale };
        // The row's Arrows & Trails act on the selected tracks
        const row = document.getElementById('tracking-arrow-toggle');
        const box = row?.querySelector('.arrow-cb');
        const flip = (on) => {
            box.checked = on;
            box.dispatchEvent(new Event('change'));
            return t.arrowMode;
        };
        const arrows = box ? [flip(true), flip(false)] : null;
        // Raw Data: a row per fix
        APP.rawDataPanel.show();
        for (let i = 0; i < 100 && APP.rawDataPanel._rows.length === 0; i++) {
            await new Promise((res) => setTimeout(res, 100));
        }
        const rawRows = APP.rawDataPanel._rows.length;
        APP.rawDataPanel.hide();
        let xlsx;
        try {
            xlsx = typeof (await import('xlsx')).utils?.aoa_to_sheet;
        } catch (e) {
            xlsx = e.message;
        }
        return {
            drawn,
            names: projectManager
                .getAllDatasets()
                .map((d) => d.name)
                .sort(),
            layers: projectManager.getAllDatasets().every((d) => !!APP.layers.get(d.id)),
            selected: projectManager.getActiveDataset()?.name,
            fixes: t.dataLoader.allData.length,
            individuals: Object.keys(t.dataLoader.dataByIndividual).length,
            frame: Math.max(...Object.keys(frame).map((k) => Math.abs(here[k] - frame[k]))),
            timeline: APP.timelinePanel.visible,
            range: [APP.timelinePanel.timeRange?.min, APP.timelinePanel.timeRange?.max],
            ownRange: [tracks.trackingMetadata.timeRange.min, tracks.trackingMetadata.timeRange.max],
            row: row?.style.display,
            arrows,
            rawRows,
            xlsx,
        };
    }, made.frame);
    expect(r.drawn).toBe(true);
    expect(r.names).toEqual(made.names);
    expect(r.layers).toBe(true);
    expect(r.selected).toBe('Yelkouan Tracking');
    // Every fix of every bird, where the app draws them
    expect(r.fixes).toBe(made.fixes);
    expect(r.individuals).toBe(made.individuals);
    expect(r.frame).toBeLessThan(1e-9);
    expect(r.timeline).toBe(true);
    expect(r.range).toEqual(r.ownRange);
    expect(r.row).toBe('flex');
    expect(r.arrows).toEqual([true, false]);
    expect(r.rawRows).toBe(made.fixes);
    // Raw Data's XLS export finds SheetJS from where the page is published
    expect(r.xlsx).toBe('function');

    // The pointer over a fix shows its tooltip: its eye on, every fix drawn, one the panels leave in view
    const at = await page.evaluate(async () => {
        const THREE = await import('three');
        const tracks = projectManager.getAllDatasets().find((d) => d.dataSpec === 'tracks');
        tracks.setVisible(true);
        APP.timelineAnimator.setProgress(1);
        await new Promise((res) => setTimeout(res, 800));
        const t = APP.layers.get(tracks.id).renderer;
        const rect = APP.renderer.domElement.getBoundingClientRect();
        for (const dots of Object.values(t.positionDots)) {
            if (!dots.points.visible) continue;
            dots.points.updateMatrixWorld(true);
            const a = dots.geometry.attributes.position;
            for (let i = 0; i < dots.geometry.drawRange.count; i += 25) {
                const p = new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)).applyMatrix4(dots.points.matrixWorld);
                if (!t.inFrame(p)) continue;
                p.project(APP.camera);
                const x = rect.left + ((p.x + 1) / 2) * rect.width;
                const y = rect.top + ((1 - p.y) / 2) * rect.height;
                if (document.elementFromPoint(x, y) === APP.renderer.domElement) return { x, y };
            }
        }
        return null;
    });
    expect(at).not.toBeNull();
    const tooltip = page.locator('#prism-tooltip');
    await page.mouse.move(at.x - 40, at.y - 40);
    await page.mouse.move(at.x, at.y, { steps: 5 });
    // The dispatcher reads one move per 50 ms: the pointer settles on the fix after the last one
    await page.waitForTimeout(120);
    await page.mouse.move(at.x + 1, at.y);
    await page.waitForTimeout(120);
    await page.mouse.move(at.x, at.y);
    await expect(tooltip).toBeVisible({ timeout: 10000 });
    await expect(tooltip).toContainText('Time:');
    expect(filterKnownErrors(errors)).toEqual([]);
});

test("the new page clips as the author did: the view's box, a DEM's own box", async ({ page }) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: CLIP_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            APP.running &&
            !!APP.spinoffPanel &&
            !document.querySelector('.prism-splash') &&
            projectManager.getActiveDataset()?.dataSpec === 'dem' &&
            projectManager.getAllDatasets().some((d) => d.name === 'SWOT - VGGA 2025'),
        null,
        { timeout: 120000 }
    );
    const made = await page.evaluate(
        async ({ path, box, gebcoBox }) => {
            const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
            const gebco = projectManager.getActiveDataset();
            // The shared box narrower than the view; GEBCO its own box
            const cm = APP.clippingManager;
            cm.setBox(box);
            cm.setDatasetSyncEnabled(gebco.id, false);
            Object.assign(gebco.clipping.geo, gebcoBox);
            cm.updateUniforms();
            const config = APP.spinoffPanel.getSpinoffConfig();
            config.about.title = 'Clip probe';
            config.about.publishPath = path;
            const html = await new SpinoffGenerator().generateThin(APP, config);
            const manifest = JSON.parse(
                new DOMParser().parseFromString(html, 'text/html').getElementById('manifest').textContent
            );
            return {
                html,
                count: config.datasets.filter((d) => d.included).length,
                view: manifest.view.clipping,
                inSpinoff: 'clipping' in manifest.spinoff,
                gebcoEntry: manifest.entries.find((e) => e.id === gebco.id).clipping,
            };
        },
        { path: CLIP_PUBLISHED, box: CLIP_BOX, gebcoBox: GEBCO_BOX }
    );
    expect(made.view).toEqual(CLIP_BOX);
    expect(made.inSpinoff).toBe(false);
    expect(made.gebcoEntry).toMatchObject({ geo: GEBCO_BOX, allSync: false });

    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.route(`${APP_BASE}/${CLIP_PUBLISHED}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: made.html })
    );
    await page.goto(`${APP_BASE}/${CLIP_PUBLISHED}`);
    await page.waitForFunction(
        (n) =>
            window.APP?.running &&
            projectManager.getAllDatasets().length === n &&
            !document.getElementById('no-data-message'),
        made.count,
        { timeout: 120000 }
    );
    const r = await page.evaluate(() => {
        const values = APP.controlPanel.getValues();
        const clipOf = (name) => APP.layers.get(projectManager.getAllDatasets().find((d) => d.name === name).id)._clip;
        return {
            box: APP.clippingManager.box(),
            selected: projectManager.getActiveDataset()?.name,
            gebco: clipOf('GEBCO_2024'),
            vgga: clipOf('SWOT - VGGA 2025'),
            sliders: ['West (°)', 'East (°)', 'South (°)', 'North (°)'].map((k) => values[k]),
            synced: APP.controlPanel.getFolder('Geographic Clipping')._headerCheckbox.checked,
        };
    });
    expect(r.box).toEqual(CLIP_BOX);
    expect(r.selected).toBe('GEBCO_2024');
    // GEBCO clips to its own box, VGGA (synced) to the shared one
    expect(r.gebco).toEqual(GEBCO_BOX);
    expect(r.vgga).toEqual(CLIP_BOX);
    // The sliders show the selected GEBCO's own box, '(all sync)' off
    expect(r.sliders).toEqual([GEBCO_BOX.west, GEBCO_BOX.east, GEBCO_BOX.south, GEBCO_BOX.north]);
    expect(r.synced).toBe(false);
    expect(filterKnownErrors(errors)).toEqual([]);
});
