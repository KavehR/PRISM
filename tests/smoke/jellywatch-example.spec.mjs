/**
 * Examples > Living Resources & Marine Ecosystems (C5) > Jellywatch -
 * Simulation (Dr. C. Barrier) (data/examples/jellywatch-simulation.prism) with its runs
 * (data/JellyWatch, heavy data): it opens as Kaveh saved it, on summer 2013
 * from the 9 source zones (Size 11, Dead size 11, Trail 86 h, Width 5,
 * Currents on, GEBCO at 20%), its 900 jellyfish grouped by zone; Simulation > Released from picks
 * the run from the 41 bloom sites (forward in time too: dated, no clock
 * counting back), grouped by bloom country; a jellyfish's tooltip says where
 * it came from and who made the simulation. The timeline's row: Size, Dead
 * size, Trail and Width are Rendering's Point Size, Dead Size, Trail and Trail
 * Width, both ways; Currents shows the currents that moved them
 * (data/JellyWatch/currents), their days blended at the time shown, in PRISM's
 * speed ramp up to every run's scale, with their own opacity (Vectors opacity,
 * apart from Individuals opacity). Saved again with File > Save, Example: its
 * own file with the view and only the settings changed, which come back when
 * it opens. Runs after a minimal boot.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const RUN = 'Pelagia noctiluca, summer 2013';
const ENTRY = 'Pelagia noctiluca, summer 2020 (source zones)'; // the bundle's entry its settings name

/** A minimal boot, then the example, its simulation selected */
async function openExample(page) {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 240000 }
    );
    await page.evaluate(() => APP.handleExampleLoad('data/examples/jellywatch-simulation.prism'));
    await page.waitForFunction(
        () => projectManager.getDataset(projectManager.activeDatasetId)?.dataSpec === 'particles'
    );
}

/** The selected dataset: its name, its rows' titles in the Outliner, its particles */
function selected(page) {
    return page.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const node = APP.outlinerPanel.fancytree.getNodeByKey(ds.id);
        return {
            name: ds.name,
            type: ds.dataSpec,
            groups: node.children.filter((n) => n.data.groupKey).map((n) => n.title),
            count: ds.particleMetadata.count,
            range: APP.timelinePanel.timeRange,
        };
    });
}

test('Jellywatch - Simulation: summer 2013 from the source zones by zone, from the bloom sites by bloom country, dated, the tooltip', async ({
    page,
}) => {
    test.setTimeout(360000);
    await openExample(page);

    const zones = await selected(page);
    expect(zones.name).toBe(`${RUN} (source zones)`);
    expect(zones.count).toBe(900);
    expect(zones.groups).toHaveLength(9);
    expect(zones.groups[0]).toBe('Gulf of Gabès (100)');
    expect(zones.groups.every((title) => title.endsWith('(100)'))).toBe(true);
    // 90 days from the release, 15 July 2013 00:00 UTC
    expect(zones.range).toEqual({ min: Date.UTC(2013, 6, 15), max: Date.UTC(2013, 9, 13) });

    // Simulation > Released from, as a user picks it
    const releasedFrom = page
        .locator('.prism-control-row')
        .filter({ has: page.getByText('Released from', { exact: true }) })
        .locator('select');
    if (!(await releasedFrom.isVisible())) await page.getByText('Simulation', { exact: true }).click();
    await releasedFrom.selectOption('backtracking');
    await page.waitForFunction(
        (name) => projectManager.getDataset(projectManager.activeDatasetId)?.name === name,
        `${RUN} (bloom sites)`
    );

    const sites = await selected(page);
    expect(sites.count).toBe(41);
    expect(sites.groups).toContain('France (4)');
    expect(sites.groups.reduce((n, title) => n + Number(title.match(/\((\d+)\)$/)[1]), 0)).toBe(41);
    // Forward in time like the others: the timeline shows dates (22.5 days after 15 July)
    await page.evaluate(() => APP.timelineAnimator.setProgress(0.25));
    const label = page.locator('.timeline-playhead-label');
    await expect(label).toContainText('Aug 2013');
    await expect(label).not.toContainText('before');

    // A jellyfish under the pointer
    const at = await page.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const a = APP.layers.get(ds.id).renderer.points.geometry.attributes;
        const rect = APP.renderer.domElement.getBoundingClientRect();
        for (let p = 0; p < a.aAlpha.count; p++) {
            if (!(a.aAlpha.array[p] > 0)) continue;
            const v = APP.camera.position
                .clone()
                .fromArray(a.position.array, p * 3)
                .project(APP.camera);
            const x = rect.left + ((v.x + 1) / 2) * rect.width;
            const y = rect.top + ((1 - v.y) / 2) * rect.height;
            if (x > rect.left + 20 && x < rect.right - 20 && y > rect.top + 20 && y < rect.bottom - 20) return { x, y };
        }
        return null;
    });
    expect(at).not.toBeNull();
    await page.mouse.move(at.x - 4, at.y - 4);
    await page.mouse.move(at.x, at.y);
    const tooltip = page.locator('#prism-tooltip');
    await expect(tooltip).toContainText('Bloom country');
    await expect(tooltip).toContainText('Aug 2013');
    await expect(tooltip).not.toContainText('before the bloom');
    await expect(tooltip).toContainText('Céline Barrier');
    await expect(tooltip).toContainText('MEDSEA_MULTIYEAR_PHY_006_004');
});

test('Jellywatch - Simulation: as saved; the timeline row, Size and Trail both ways with Rendering, Currents blended between their days', async ({
    page,
}) => {
    test.setTimeout(360000);
    await openExample(page);
    // As saved: the row's values drawn, Currents on, GEBCO at 20%
    const row = page.locator('#particle-timeline-row');
    await expect(row).toBeVisible();
    await expect(row.locator('.size-val')).toHaveText('11 px');
    await expect(row.locator('.trail-val')).toHaveText('86 h');
    await expect(row.locator('.dead-val')).toHaveText('11 px');
    await expect(row.locator('.width-val')).toHaveText('5 px');
    await expect(row.locator('.currents-name')).toHaveText('Currents (5.5 m)');
    await expect(row.locator('.currents-cb')).toBeChecked();
    const drawn = await page.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const r = APP.layers.get(ds.id).renderer;
        const gebco = projectManager.getAllDatasets().find((d) => d.name === 'GEBCO_2026');
        return {
            sizes: [r._pointMaterial.uniforms.uSize.value, r._pointMaterial.uniforms.uDeadSize.value],
            width: r._trailMaterial.linewidth,
            gebco: [gebco.visualization.opacity, APP.layers.get(gebco.id).renderer.settings.opacity],
        };
    });
    expect(drawn).toEqual({ sizes: [11, 11], width: 5, gebco: [0.2, 0.2] });

    // The row's Size: the dots, the dataset and Rendering > Point Size follow
    const size = await page.evaluate(() => {
        const slider = document.querySelector('#particle-timeline-row .size-slider');
        slider.value = '30';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const control = APP.controlPanel.controls.get('Point Size').element;
        return {
            uniform: APP.layers.get(ds.id).renderer._pointMaterial.uniforms.uSize.value,
            kept: ds.visualization.pointSize,
            control: [control.value, control.max],
        };
    });
    expect(size).toEqual({ uniform: 30, kept: 30, control: ['30', '90'] });

    // Rendering > Trail: the row follows
    await page.evaluate(() => {
        const rows = APP.controlPanel.datasetContentElement.querySelectorAll('.prism-control-row');
        const trail = [...rows].find((el) => el.querySelector('.prism-control-label')?.textContent.trim() === 'Trail');
        const slider = trail.querySelector('input.prism-slider');
        slider.value = '100';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(row.locator('.trail-val')).toHaveText('100 h');

    // Currents (on as saved): the arrows of the run's period, at the time shown
    await page.waitForFunction(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        return APP.layers.get(ds.id)._currents?.grid.mesh.visible === true;
    });
    const arrows = await page.evaluate(async () => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const layer = APP.layers.get(ds.id);
        APP.timelineAnimator.setProgress(0.25); // 22.5 days: halfway between days 22 and 23
        const c = layer._currents;
        const file = 'data/JellyWatch/currents/currents_2013_summer';
        const meta = await (await fetch(`${file}.json`)).json();
        const bin = new Float32Array(await (await fetch(`${file}.bin`)).arrayBuffer());
        const cells = meta.grid.nLon * meta.grid.nLat;
        const frames = meta.time.steps * cells;
        const cell = c.speed.findIndex((s) => s > 0.1);
        const uv = (day) => {
            const speed = bin[day * cells + cell];
            const rad = (bin[frames + day * cells + cell] * Math.PI) / 180;
            return [speed * Math.sin(rad), speed * Math.cos(rad)];
        };
        const [[u22, v22], [u23, v23]] = [uv(22), uv(23)];
        return {
            kept: ds.visualization.currents,
            period: c.path,
            arrows: c.speed.filter((s) => s > meta.noDataValue + 1).length,
            speed: c.speed[cell],
            blended: Math.hypot((u22 + u23) / 2, (v22 + v23) / 2),
            inGroup: c.grid.mesh.parent === layer.renderer.root,
            ramp: [layer._arrows.gradientNormMax, meta.speed.scale],
        };
    });
    expect(arrows.kept).toBe(true);
    expect(arrows.period).toBe('data/JellyWatch/currents/currents_2013_summer.json');
    expect(arrows.arrows).toBe(2322);
    expect(arrows.speed).toBeCloseTo(arrows.blended, 5);
    expect(arrows.inGroup).toBe(true);
    expect(arrows.ramp[0]).toBe(arrows.ramp[1]);

    // Rendering > Vectors opacity: the arrows only; Individuals opacity, the jellyfish only
    const opacities = await page.evaluate(() => {
        const set = (label, value) => {
            const rows = APP.controlPanel.datasetContentElement.querySelectorAll('.prism-control-row');
            const row = [...rows].find((el) => el.querySelector('.prism-control-label')?.textContent.trim() === label);
            const slider = row.querySelector('input.prism-slider');
            slider.value = String(value);
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const layer = APP.layers.get(ds.id);
        const read = () => [
            layer._currents.grid.mesh.material.uniforms.uOpacity.value,
            layer.renderer._pointMaterial.uniforms.uOpacity.value,
        ];
        const individualsBefore = read()[1];
        set('Vectors opacity', 0.4);
        const vectors = read();
        set('Individuals opacity', 0.7);
        return {
            individualsBefore,
            vectors,
            individuals: read(),
            kept: [ds.visualization.currentsOpacity, ds.visualization.opacity],
        };
    });
    // The jellyfish start at full strength
    expect(opacities.individualsBefore).toBe(1);
    expect(opacities.vectors).toEqual([0.4, 1]);
    expect(opacities.individuals).toEqual([0.4, 0.7]);
    expect(opacities.kept).toEqual([0.4, 0.7]);

    // Off again: the arrows go
    await row.locator('.currents-cb').uncheck();
    const off = await page.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        return [ds.visualization.currents, APP.layers.get(ds.id)._currents.grid.mesh.visible];
    });
    expect(off).toEqual([false, false]);
});

test('Jellywatch - Simulation saved again: File > Save, Example: its own file with the view and the settings changed; opened, they come back', async ({
    page,
    browser,
}) => {
    test.setTimeout(480000);
    await openExample(page);
    const file = await (await page.request.get(`${APP_BASE}/data/examples/jellywatch-simulation.prism`)).json();
    // Changed: the row's Size, Simulation > Season, the coastlines' eye, the camera
    await page.evaluate(() => {
        const size = document.querySelector('#particle-timeline-row .size-slider');
        size.value = '12';
        size.dispatchEvent(new Event('input', { bubbles: true }));
        const rows = APP.controlPanel.datasetContentElement.querySelectorAll('.prism-control-row');
        const season = [...rows].find(
            (el) => el.querySelector('.prism-control-label')?.textContent.trim() === 'Season'
        );
        const select = season.querySelector('select');
        select.value = 'spring';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        projectManager
            .getAllDatasets()
            .find((d) => d.name === 'Coastlines')
            .setVisible(false);
        APP.camera.position.set(-0.2, 0.7, 0.5);
        APP.controls.update();
    });
    await page.waitForFunction(
        (name) => projectManager.getDataset(projectManager.activeDatasetId)?.name === name,
        'Pelagia noctiluca, spring 2013 (source zones)'
    );
    // File > Save (Ctrl+S): Example first; the system's Save As window stood in
    await page.evaluate(() => {
        window.showSaveFilePicker = async (options) => ({
            name: options.suggestedName,
            createWritable: async () => ({
                write: async (blob) => (window.__saved = { name: options.suggestedName, text: await blob.text() }),
                close: async () => {},
            }),
        });
    });
    await page
        .locator('#canvas-container canvas, canvas')
        .first()
        .click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+s');
    await expect(page.locator('input[name="prism-save-mode"][value="example"]')).toBeChecked();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction(() => window.__saved);
    const saved = await page.evaluate(() => window.__saved);
    expect(saved.name).toBe('jellywatch-simulation.prism');
    const data = JSON.parse(saved.text);
    // Still the example: its name, texts and recipes as they were, no project entries nor panel layout
    expect(data.metadata).toEqual(file.metadata);
    expect(data.recipes).toEqual(file.recipes);
    expect(data.entries).toBeUndefined();
    expect(data.extensions).toBeUndefined();
    expect(data.select).toBe('jellywatch');
    expect(data.view.camera.position.map((v) => +v.toFixed(3))).toEqual([-0.2, 0.7, 0.5]);
    // The clipping box cuts nothing: left out
    expect(data.view.clipping).toBeUndefined();
    // Only what changed, by bundle and entry name, added to its own settings
    expect(data.settings).toEqual({
        ...file.settings,
        coastlines: { Coastlines: { visible: false } },
        jellywatch: { [ENTRY]: { ...file.settings.jellywatch[ENTRY], run_season: 'spring', point_size: 12 } },
    });

    // Opened again (a fresh page): the run, the size, the eye and the camera as saved
    const again = await browser.newPage();
    await again.route('**/data/examples/jellywatch-simulation.prism*', (route) =>
        route.fulfill({ body: saved.text, contentType: 'application/json' })
    );
    await openExample(again);
    await again.waitForFunction(
        (name) => projectManager.getDataset(projectManager.activeDatasetId)?.name === name,
        'Pelagia noctiluca, spring 2013 (source zones)'
    );
    const reopened = await again.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        return {
            size: APP.layers.get(ds.id).renderer._pointMaterial.uniforms.uSize.value,
            row: document.querySelector('#particle-timeline-row .size-val').textContent,
            coastlines: projectManager.getAllDatasets().find((d) => d.name === 'Coastlines').visualization.visible,
            camera: APP.camera.position.toArray().map((v) => +v.toFixed(3)),
            example: projectManager.example?.file,
        };
    });
    expect(reopened).toEqual({
        size: 12,
        row: '12 px',
        coastlines: false,
        camera: [-0.2, 0.7, 0.5],
        example: 'jellywatch-simulation.prism',
    });
    await again.close();
});
