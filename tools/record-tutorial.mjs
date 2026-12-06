#!/usr/bin/env node
/**
 * record-tutorial.mjs - Records a tutorial of data/tutorials/ as a user makes it: a headless Chromium opens its
 * example in prism-app, does its gestures in the page's own widgets (an Outliner row clicked, a folder opened, a
 * slider let go, a colour ramp picked), then converts the project's history (src/tutorial/Tutorial.js, as File >
 * Convert to Tutorial does) and writes data/tutorials/<name>.json, listing it in data/tutorials/index.json.
 *
 *   node tools/record-tutorial.mjs [name] [--base http://localhost/prism/]
 *
 * Needs the app served (XAMPP's Apache) and Playwright's Chromium (npx playwright install chromium).
 *
 * @license MIT
 */
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const ROOT = new URL('../', import.meta.url);
const OUT = new URL('data/tutorials/', ROOT);

/**
 * The tutorials this script records: their example, texts and the gestures made, in order (each a step of the
 * history, but `camera`: the view the steps are seen from, no step)
 */
const TUTORIALS = {
    'medsea-temperature': {
        label: 'MEDSEA Temperature: a volume',
        example: 'medsea-temperature',
        title: 'MEDSEA Temperature: opacity, colours, clipping',
        intro:
            'The Mediterranean Sea temperature of the CMEMS reanalysis as 3-D volumes. Where to select a volume, ' +
            'change its opacity and its colour ramp, and cut it with the geographic clipping.',
        end:
            'Each volume has its controls in Visualization Controls once its row is selected in the Outliner. ' +
            'Edit > Undo takes these steps back one by one.',
        gestures: [
            { camera: { position: [0, 1.02, 1.12], target: [0, -0.06, 0.06] } },
            { eye: 'MEDSEA Daily Temperature (2024-2025)' },
            { row: 'MEDSEA Monthly Temperature' },
            { folder: 'Rendering' },
            { slider: 'Opacity', value: 0.4 },
            { ramp: 'thermal' },
            { folder: 'Geographic Clipping' },
            { slider: 'West (°)', value: 15 },
            { slider: 'North (°)', value: 40 },
        ],
    },
};

const args = process.argv.slice(2);
const baseAt = args.indexOf('--base');
const base = baseAt >= 0 ? args[baseAt + 1] : 'http://localhost/prism/';
const name = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--base') ?? 'medsea-temperature';
const recipe = TUTORIALS[name];
if (!recipe) {
    console.error(`No tutorial "${name}" here: ${Object.keys(TUTORIALS).join(', ')}`);
    process.exit(1);
}

// WebGL on the graphics card off CI on Windows, as the tests (playwright.config.mjs)
const gpu = process.platform === 'win32' ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] : [];
const browser = await chromium.launch({ headless: true, args: gpu });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (err) => console.error('page error:', err.message));
try {
    await page.goto(`${base}prism-app.html?example=${recipe.example}`);
    await page.waitForFunction(
        () =>
            window.APP?.booted &&
            window.projectManager?.example &&
            !document.querySelector('.prism-splash') &&
            !document.querySelector('.prism-loading-overlay.visible'),
        null,
        { timeout: 180000 }
    );
    // The page settled: its layers drawn once
    await page.waitForTimeout(2000);

    for (const g of recipe.gestures) await gesture(page, g);
    await page.waitForTimeout(500);

    const text = await page.evaluate(
        async ({ example, title, intro, end }) => {
            const { tutorialFile, tutorialSteps } = await import('./src/tutorial/Tutorial.js');
            const { formatJson } = await import('./src/project/ExampleFile.js');
            const { projectHistory } = await import('./src/history/ProjectHistory.js');
            const { steps } = tutorialSteps(projectHistory.state());
            return formatJson(tutorialFile({ title, start: { example }, intro, end, steps }));
        },
        { example: recipe.example, title: recipe.title, intro: recipe.intro, end: recipe.end }
    );
    await mkdir(OUT, { recursive: true });
    await writeFile(new URL(`${name}.json`, OUT), text);
    await listInIndex(name, recipe.label);
    const steps = JSON.parse(text).steps;
    console.log(`data/tutorials/${name}.json: ${steps.length} steps`);
    for (const s of steps) console.log(`  ${s.caption}`);
} finally {
    await browser.close();
}

/** One gesture, in the page's own widgets */
async function gesture(page, g) {
    if (g.camera) {
        // The view the steps are seen from (a camera move is no step)
        await page.evaluate(({ position, target }) => {
            const cam = window.APP.userCamera ?? window.APP.camera;
            cam.position.set(...position);
            window.APP.controls.target.set(...target);
            cam.lookAt(window.APP.controls.target);
            window.APP.controls.update();
            window.APP.requestRender?.(4);
        }, g.camera);
    } else if (g.eye) {
        await outlinerNode(page, g.eye).locator('.outliner-visibility-toggle').click();
    } else if (g.row) {
        await outlinerNode(page, g.row).locator('.fancytree-title').click();
    } else if (g.folder) {
        const header = page
            .locator('.prism-control-panel .prism-folder-header')
            .filter({ has: page.locator('.prism-folder-title').getByText(g.folder, { exact: true }) })
            .first();
        if (!(await header.evaluate((el) => el.classList.contains('open')))) await header.click();
    } else if (g.slider) {
        // A drag let go: its input events, then its change (the gesture's end: the history's step)
        const slider = page
            .locator('.prism-control-panel .prism-control-row')
            .filter({ has: page.locator('.prism-control-label').getByText(g.slider, { exact: true }) })
            .locator('input[type="range"]')
            .first();
        await slider.scrollIntoViewIfNeeded();
        await slider.evaluate((el, value) => {
            const from = Number(el.value);
            for (let i = 1; i <= 10; i++) {
                el.value = String(from + ((value - from) * i) / 10);
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }
            el.value = String(value);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }, g.value);
    } else if (g.ramp) {
        // Windows > Gradient Editor, then its Color Ramp
        await page.evaluate(() => window.APP._gradientEditorVisible || window.APP.restoreVolumeGradient());
        await page.locator('#gradient-color-ramp').selectOption(g.ramp);
    }
    // The page answering, the next gesture over 1.2 s later (no nudge joined to the last step)
    await page.waitForTimeout(1500);
}

/** An Outliner row by its dataset's name, shown */
function outlinerNode(page, name) {
    return page
        .locator('#outliner-tree span.fancytree-node')
        .filter({ has: page.locator('.fancytree-title').getByText(name, { exact: true }) })
        .first();
}

/** The tutorial in data/tutorials/index.json (prism-tutorials/v1), its entry replaced */
async function listInIndex(name, label) {
    const file = new URL('index.json', OUT);
    let index = { format: 'prism-tutorials/v1', items: [] };
    try {
        index = JSON.parse(await readFile(file, 'utf8'));
    } catch {
        // A first tutorial: a new index
    }
    const entry = { id: `tutorials-${name}`, label, name };
    const at = index.items.findIndex((e) => e.name === name);
    if (at >= 0) index.items[at] = entry;
    else index.items.push(entry);
    await writeFile(file, `${JSON.stringify(index, null, 2)}\n`);
}
