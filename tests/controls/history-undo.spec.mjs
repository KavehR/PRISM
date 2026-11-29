/**
 * The project's one history in the app (Kaveh 2026-11-29: "a more robust undo
 * / redo stack properly connected to the history"; his choices "One for the
 * project", "All but the camera", "Ready now, build after"): the start records
 * nothing; a row's control, an Outliner eye, a Color Ramp pick, the clipping
 * box, the projection and a removed row are steps; Edit > Undo / Redo are lit
 * and name them, Ctrl+Z / Ctrl+Y undo and redo them, the History panel lists
 * them; a saved project keeps them (a removed row's as a stub); a recipe's
 * dataset.setControl sets a control as the user does.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(240000);

/** The lean start (Coastlines, GEBCO), over */
async function boot(page) {
    await installBundledIds(page);
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.booted === true && bundledId('gebco') != null,
        null,
        { timeout: 180000 }
    );
}

const history = (page) =>
    page.evaluate(async () => {
        const s = (await import('./src/history/ProjectHistory.js')).projectHistory.state();
        return {
            ...s,
            steps: s.steps.map(({ kind, label, control, before, after }) => ({ kind, label, control, before, after })),
        };
    });

/** Edit > Undo and Redo as the menu shows them */
const editMenu = (page) =>
    page.evaluate(() =>
        ['edit:undo', 'edit:redo'].map((action) => {
            const el = document.querySelector(`[data-action="${action}"]`);
            return {
                label: el?.querySelector('span')?.textContent,
                enabled: !!el && !el.classList.contains('disabled'),
            };
        })
    );

/** A slider moved and let go, as a mouse does it: input while it moves, change at its end */
const slide = (page, label, value) =>
    page.evaluate(
        ({ label, value }) => {
            const el = APP.controlPanel.controls.get(label).element;
            el.value = value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        },
        { label, value }
    );

/** Select a bundled row (its controls are built as it is selected); resolves once a control named label shows */
async function select(page, key, label = null) {
    await page.evaluate((k) => projectManager.setActiveDataset(bundledId(k)), key);
    if (label) await page.waitForFunction((l) => APP.controlPanel.controls.has(l), label, { timeout: 30000 });
}

test('the start records nothing; a row control is one step: Edit > Undo names it, Ctrl+Z / Ctrl+Y and the menu undo and redo it, the History panel lists it', async ({
    page,
}) => {
    await boot(page);
    expect((await history(page)).steps).toEqual([]);
    expect(await editMenu(page)).toEqual([
        { label: 'Undo', enabled: false },
        { label: 'Redo', enabled: false },
    ]);

    await select(page, 'gebco', 'Opacity');
    const opacity = () =>
        page.evaluate(() => ({
            stored: projectManager.getDataset(bundledId('gebco')).visualization.opacity,
            shown: Number(APP.controlPanel.controls.get('Opacity').element.value),
        }));
    const start = (await opacity()).shown;
    await slide(page, 'Opacity', 0.4);
    expect(await opacity()).toEqual({ stored: 0.4, shown: 0.4 });
    const recorded = await history(page);
    expect(recorded.steps.map((s) => [s.kind, s.control, s.before, s.after])).toEqual([
        ['control', 'opacity', start, 0.4],
    ]);
    const [undo, redo] = await editMenu(page);
    expect(undo).toEqual({ label: expect.stringMatching(/^Undo Opacity: .+ → .+ \(GEBCO/), enabled: true });
    expect(redo.enabled).toBe(false);

    await page.keyboard.press('Control+z');
    await expect.poll(opacity).toEqual({ stored: start, shown: start });
    expect(await editMenu(page)).toEqual([
        { label: 'Undo', enabled: false },
        { label: expect.stringMatching(/^Redo Opacity/), enabled: true },
    ]);
    await page.keyboard.press('Control+y');
    await expect.poll(opacity).toEqual({ stored: 0.4, shown: 0.4 });
    await page.evaluate(() => APP.menuActions['edit:undo']());
    await expect.poll(opacity).toEqual({ stored: start, shown: start });
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(opacity).toEqual({ stored: 0.4, shown: 0.4 });

    // Undone, then another row selected: its controls show its own values, the undo still lands on GEBCO
    await select(page, 'coastlines');
    await page.keyboard.press('Control+z');
    await expect
        .poll(() => page.evaluate(() => projectManager.getDataset(bundledId('gebco')).visualization.opacity))
        .toBe(start);

    await page.evaluate(() => APP.historyPanel.show());
    const panel = await page.evaluate(() => ({
        items: document.querySelectorAll('.history-panel .history-item').length,
        undone: document.querySelectorAll('.history-panel .history-item.future').length,
        label: document.querySelector('.history-panel .history-item-label')?.textContent,
    }));
    expect(panel).toEqual({ items: 1, undone: 1, label: expect.stringMatching(/^Opacity: .+ \(GEBCO/) });
});

test('an Outliner eye, a Color Ramp pick and the clipping box are steps, undone in turn', async ({ page }) => {
    await boot(page);
    const read = () =>
        page.evaluate(() => ({
            coastVisible: projectManager.getDataset(bundledId('coastlines')).visualization.visible,
            ramp: projectManager.getDataset(bundledId('gebco')).colorRamp?.name ?? null,
            stops: APP.gradientManager._currentStops().length,
            west: Number(APP.controlPanel.controls.get('West (°)').element.value),
            box: APP.clipping.west,
        }));
    await page.evaluate(() => projectManager.setActiveDataset(bundledId('gebco')));
    await page.waitForFunction(() => APP.gradientManager._rampDataset?.id === bundledId('gebco'), null, {
        timeout: 30000,
    });
    const start = await read();

    await page.evaluate(() => APP.outlinerPanel._toggleDatasetVisibility(bundledId('coastlines')));
    await page.evaluate(() => {
        const s = document.getElementById('gradient-color-ramp');
        s.value = 'Viridis';
        s.dispatchEvent(new Event('change'));
    });
    await slide(page, 'West (°)', -20);
    const changed = await read();
    expect(changed).toEqual({ ...start, coastVisible: !start.coastVisible, ramp: 'Viridis', west: -20, box: -20 });
    expect((await history(page)).steps.map((s) => s.kind)).toEqual(['eye', 'gradient', 'clip']);

    // The box takes back the value its slider showed before the drag
    const back = { ...start, box: start.west };
    await page.keyboard.press('Control+z');
    await expect.poll(read).toEqual({ ...changed, west: back.west, box: back.box });
    await page.keyboard.press('Control+z');
    await expect.poll(read).toEqual({ ...back, coastVisible: !start.coastVisible });
    await page.keyboard.press('Control+z');
    await expect.poll(read).toEqual(back);
    // Redone, the same in reverse
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+y');
    await expect.poll(read).toEqual(changed);
});

test('the projection switched is a step: undo takes the view back to the plane', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => {
        const el = APP.controlPanel.controls.get('Projection').element;
        el.value = [...el.options].find((o) => /spher/i.test(o.value)).value;
        el.dispatchEvent(new Event('change'));
    });
    await expect.poll(() => page.evaluate(() => APP.currentProjection), { timeout: 30000 }).toBe('spherical');
    expect((await history(page)).steps.map((s) => [s.kind, s.control])).toEqual([['panel', 'Projection']]);
    await page.waitForFunction(() => APP.controls.enabled, null, { timeout: 30000 });
    await page.keyboard.press('Control+z');
    await expect.poll(() => page.evaluate(() => APP.currentProjection), { timeout: 30000 }).toBe('planar');
    expect(await page.evaluate(() => APP.controlPanel.controls.get('Projection').element.value)).toMatch(/planar/i);
});

test('a row removed in the Outliner comes back on undo, its id kept, and goes again on redo; a saved project keeps the steps, the removal as a stub', async ({
    page,
}) => {
    await boot(page);
    const id = await page.evaluate(() => bundledId('coastlines'));
    const here = () => page.evaluate((i) => !!projectManager.getDataset(i), id);
    await page.evaluate((i) => APP.outlinerPanel._removeDataset(i), id);
    expect(await here()).toBe(false);
    expect((await history(page)).steps.map((s) => s.kind)).toEqual(['remove']);

    await page.keyboard.press('Control+z');
    await expect.poll(here, { timeout: 60000 }).toBe(true);
    await expect.poll(() => page.evaluate((i) => !!APP.layers.get(i), id), { timeout: 60000 }).toBe(true);
    await page.keyboard.press('Control+y');
    await expect.poll(here).toBe(false);

    // A saved project: its history with it; a project opened brings it back (the removal: a stub it stops at)
    await select(page, 'gebco', 'Opacity');
    await slide(page, 'Opacity', 0.5);
    const saved = await page.evaluate(() => JSON.parse(JSON.stringify(projectManager.serialize().extensions.history)));
    expect(saved.steps.map((s) => [s.kind, !!s.stub])).toEqual([
        ['remove', true],
        ['control', false],
    ]);
    const restored = await page.evaluate(async (data) => {
        const { projectHistory } = await import('./src/history/ProjectHistory.js');
        projectHistory.restore(data);
        await projectHistory.undo();
        const state = projectHistory.state();
        return {
            opacity: projectManager.getDataset(bundledId('gebco')).visualization.opacity,
            canUndo: state.canUndo,
            index: state.index,
        };
    }, saved);
    expect(restored).toEqual({ opacity: expect.any(Number), canUndo: false, index: 0 });
    expect(restored.opacity).not.toBe(0.5);
});

test("a recipe's dataset.setControl sets a control as the user does: the row, its widget", async ({ page }) => {
    await boot(page);
    await select(page, 'gebco', 'Opacity');
    const r = await page.evaluate(async () => {
        const { runExample } = await import('./src/ui/examples/RecipeRunner.js');
        await runExample(APP, {
            recipes: [{ step: 'dataset.setControl', bundle: 'gebco', control: 'opacity', value: 0.3 }],
        });
        return {
            stored: projectManager.getDataset(bundledId('gebco')).visualization.opacity,
            shown: Number(APP.controlPanel.controls.get('Opacity').element.value),
        };
    });
    expect(r).toEqual({ stored: 0.3, shown: 0.3 });
});
