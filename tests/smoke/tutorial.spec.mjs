/**
 * A tutorial played in the page (src/tutorial/): prism-app.html?tutorial=medsea-temperature opens its example, then
 * replays its steps (data/tutorials/medsea-temperature.json) at ×4, the pointer, the halo, each caption and the bar
 * shown, the page's input held; at its end the project holds what the steps made (MEDSEA Daily hidden, MEDSEA Monthly
 * at 40 % in the thermal ramp, the clipping at 15°E and 40°N), the history its steps (undoable), and the page is the
 * viewer's again. File > Convert to Tutorial then lists those steps and saves the same tutorial. Every other tutorial
 * data/tutorials/index.json lists plays to its end, its steps all done (their rows found again by name and group).
 */
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

const TUTORIAL = new URL('../../data/tutorials/medsea-temperature.json', import.meta.url);

test('?tutorial= plays its steps at ×4 with pointer, halo and captions; converted back, the same tutorial', async ({
    page,
}) => {
    test.setTimeout(240000);
    const tutorial = JSON.parse(await readFile(TUTORIAL, 'utf8'));
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

    await page.goto(`${APP_BASE}/prism-app.html?tutorial=medsea-temperature`);
    await page.waitForFunction(() => window.APP?.tutorial, null, { timeout: 120000 });
    // What the viewer is shown, read every frame while it plays
    await page.evaluate(() => {
        const seen = { captions: [], halo: 0, pointer: 0, held: 0, bar: 0 };
        window._tutorialSeen = seen;
        const root = document.querySelector('.prism-tutorial');
        const watch = () => {
            if (!root.isConnected) return;
            const bubble = root.querySelector('.prism-tutorial-bubble.shown')?.textContent;
            if (bubble && seen.captions.at(-1) !== bubble) seen.captions.push(bubble);
            if (root.querySelector('.prism-tutorial-halo.shown')) seen.halo++;
            if (root.querySelector('.prism-tutorial-pointer.shown')) seen.pointer++;
            if (root.querySelector('.prism-tutorial-shield.shown')) seen.held++;
            if (root.querySelector('.prism-tutorial-bar')) seen.bar++;
            requestAnimationFrame(watch);
        };
        watch();
        window.APP.tutorial.setSpeed(4);
    });
    await page.waitForFunction(() => window.APP.tutorial?.state.phase === 'ended', null, { timeout: 150000 });

    const end = await page.evaluate(async () => {
        const { projectHistory } = await import('./src/history/ProjectHistory.js');
        const pm = window.projectManager;
        const named = (name) => pm.getAllDatasets().find((d) => d.name === name);
        const monthly = named('MEDSEA Monthly Temperature');
        const state = projectHistory.state();
        return {
            example: pm.example?.file,
            dailyShown: named('MEDSEA Daily Temperature (2024-2025)')?.visualization.visible,
            selected: pm.activeDatasetId === monthly?.id,
            opacity: monthly?.visualization.opacity,
            ramp: monthly?.colorRamp?.name,
            clip: [window.APP.clipping.west, window.APP.clipping.north],
            history: { index: state.index, steps: state.steps.length, canUndo: state.canUndo },
            seen: window._tutorialSeen,
            // The page is the viewer's again; the end said
            held: document.querySelector('.prism-tutorial-shield')?.classList.contains('shown'),
            card: document.querySelector('.prism-tutorial-card.shown .prism-tutorial-card-text')?.textContent,
        };
    });
    expect(end).toMatchObject({
        example: 'medsea-temperature.prism',
        dailyShown: false,
        selected: true,
        opacity: 0.4,
        ramp: 'thermal',
        clip: [15, 40],
        history: { index: 4, steps: 5, canUndo: true },
        held: false,
        card: tutorial.end,
    });
    // Each step's caption beside the pointer, the halo on the places, the input held while it played
    expect(end.seen.captions).toEqual(tutorial.steps.map((s) => s.caption));
    expect(end.seen.halo).toBeGreaterThan(0);
    expect(end.seen.pointer).toBeGreaterThan(0);
    expect(end.seen.held).toBeGreaterThan(0);

    // Closed, the history the viewer's: its last step undone as any
    await page.click('.prism-tutorial-bar [data-act="quit"]');
    const undone = await page.evaluate(async () => {
        const { projectHistory } = await import('./src/history/ProjectHistory.js');
        const undid = await projectHistory.undo();
        return {
            gone: !document.querySelector('.prism-tutorial') && !window.APP.tutorial,
            undid,
            north: window.APP.clipping.north,
        };
    });
    expect(undone).toEqual({ gone: true, undid: true, north: 90 });
    await page.evaluate(async () => {
        const { projectHistory } = await import('./src/history/ProjectHistory.js');
        await projectHistory.redo();
    });

    // File > Convert to Tutorial: the tutorial played, its steps and texts; Save writes it again
    await page.click('.prism-menubar [data-menu-id="file"] > .prism-menu-trigger');
    await page.click('.prism-menubar [data-action="file:convert-tutorial"]');
    await page.waitForSelector('.prism-tutorial-form');
    const captions = await page.$$eval('.prism-tutorial-caption', (els) => els.map((e) => e.value));
    expect(captions).toEqual(tutorial.steps.map((s) => s.caption));
    const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.click('.prism-dialog-btn:has-text("Save")'),
    ]);
    expect(download.suggestedFilename()).toBe('medsea-temperature-opacity-colours-clipping.json');
    const saved = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(saved).toEqual(tutorial);

    expect(filterKnownErrors(errors)).toEqual([]);
});

const INDEX = JSON.parse(readFileSync(new URL('../../data/tutorials/index.json', import.meta.url), 'utf8'));
for (const { name } of INDEX.items.filter((e) => e.name && e.name !== 'medsea-temperature')) {
    test(`the ${name} tutorial plays to its end at ×4, every step done`, async ({ page }) => {
        test.setTimeout(240000);
        const tutorial = JSON.parse(
            await readFile(new URL(`../../data/tutorials/${name}.json`, import.meta.url), 'utf8')
        );
        const errors = [];
        page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
        page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
        await page.goto(`${APP_BASE}/prism-app.html?tutorial=${name}`);
        await page.waitForFunction(() => window.APP?.tutorial, null, { timeout: 120000 });
        await page.evaluate(() => window.APP.tutorial.setSpeed(4));
        await page.waitForFunction(() => window.APP.tutorial?.state.phase === 'ended', null, { timeout: 180000 });
        const end = await page.evaluate(async () => {
            const { projectHistory } = await import('./src/history/ProjectHistory.js');
            const state = projectHistory.state();
            return { index: state.index, ids: state.steps.map((s) => s.id) };
        });
        expect(end).toEqual({ index: tutorial.steps.length - 1, ids: tutorial.steps.map((s) => s.id) });
        expect(filterKnownErrors(errors)).toEqual([]);
    });
}
