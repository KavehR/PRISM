#!/usr/bin/env node
/**
 * record-tutorial.mjs - Records tutorials of data/tutorials/ as a user makes them: a headless Chromium opens each
 * one's example in prism-app, does its gestures in the page's own widgets (an Outliner row or eye clicked, a folder
 * opened, a slider let go, a drop-down or a colour ramp picked), then converts the project's history
 * (src/tutorial/Tutorial.js, as File > Convert to Tutorial does) and writes data/tutorials/<name>.json, listing it in
 * data/tutorials/index.json.
 *
 *   node tools/record-tutorial.mjs [name ...] [--base http://localhost/prism/]
 *
 * Without a name: every tutorial below. Needs the app served (XAMPP's Apache) and Playwright's Chromium
 * (npx playwright install chromium).
 *
 * @license MIT
 */
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const ROOT = new URL('../', import.meta.url);
const OUT = new URL('data/tutorials/', ROOT);

/**
 * The tutorials this script records: their example, texts and gestures, in order. A gesture changing something is a
 * step of the history (its `caption` replaces the one made from its label); `view` (the camera, the data viewport)
 * and selecting a row (`row`) are none, but each step keeps the view of its moment. A row is found by its name, in
 * its Outliner `group` when two rows share it.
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
            { view: { camera: { position: [0, 1.02, 1.12], target: [0, -0.06, 0.06] } } },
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
    'geotraces-ga04n': {
        label: 'GEOTRACES GA04N: stations along a section',
        example: 'geotraces-ga04n',
        title: 'GEOTRACES GA04N: what the stations measured',
        intro:
            'The GEOTRACES GA04N section of 2013: 68 stations from Lisbon to the Black Sea and back, each a water ' +
            'column of bottle samples. Where to choose what the columns show and how.',
        end:
            'Parameter, Interpolation and Size on screen are shared by every station. The timeline replays the ' +
            'cruise, station by station.',
        gestures: [
            { row: 'Station 05 · 64PE373' },
            { folder: 'Rendering' },
            {
                dropdown: 'Parameter',
                value: 'CTDOXY',
                caption: "Set the stations' Parameter to Oxygen: the deep Black Sea has none",
            },
            {
                dropdown: 'Interpolation',
                value: 'nearest',
                caption: 'Set Interpolation to Nearest: each bottle keeps its own value',
            },
            { slider: 'Size on screen', value: 26, caption: "Set the stations' Size on screen to 26 px" },
        ],
    },
    'tsunami-world': {
        label: 'World Tsunami Risk: layers and the globe',
        example: 'tsunami-world',
        title: 'World Tsunami Risk: its layers, then the globe',
        intro:
            "The tsunami flood risk of the world's coasts, from 51 recorded and 53 potential earthquakes. Where to " +
            'hide a group of layers, fade a layer, widen its outlines and turn the map into a globe.',
        end: "A group's eye shows or hides all its rows. Projection turns the map into a globe and back at any time.",
        gestures: [
            {
                view: {
                    viewport: { lonMin: 122, lonMax: 150, latMin: 26, latMax: 46 },
                    camera: { position: [0, 1.05, 1.2], target: [0, -0.04, 0.05] },
                },
            },
            { groupEye: 'Recorded tsunamis', caption: 'Hide the recorded tsunamis: the potential ones stay' },
            { row: 'Depth colours', group: 'Potential tsunamis' },
            { folder: 'Rendering' },
            { slider: 'Opacity', value: 0.6, caption: "Set the potential flood colours' Opacity to 60 %" },
            { row: 'Outlines', group: 'Potential tsunamis' },
            { slider: 'Line Width', value: 4, caption: "Set the potential flood outlines' Line Width to 4 px" },
            { folder: 'Projection' },
            { dropdown: 'Projection', value: 'Spherical', wait: 3500 },
        ],
    },
    'earthquakes-uup07': {
        label: 'UU-P07: the mantle under Italy',
        example: 'earthquakes-uup07',
        title: 'UU-P07: the mantle under Italy',
        intro:
            "The UU-P07 tomography model of the mantle's temperature anomalies, with 38,677 earthquakes. Where to " +
            'change how a volume is drawn, light it and cut it at a depth.',
        end: 'Render Mode, Lighting and the clipping depths belong to the selected volume: each volume keeps its own.',
        gestures: [
            { folder: 'Rendering' },
            { dropdown: 'Render Mode', value: 'iso', caption: "Set the volume's Render Mode to ISO Surface" },
            { slider: 'Lighting', value: 1.2, caption: 'Set its Lighting to 1.20: the surfaces shaded' },
            { folder: 'Geographic Clipping' },
            { slider: 'Top Depth (km)', value: 120, caption: 'Cut its top 125 km away: clipping Top Depth' },
        ],
    },
};

const args = process.argv.slice(2);
const baseAt = args.indexOf('--base');
const base = baseAt >= 0 ? args[baseAt + 1] : 'http://localhost/prism/';
const names = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--base');
for (const name of names.length ? names : Object.keys(TUTORIALS)) {
    if (!TUTORIALS[name]) {
        console.error(`No tutorial "${name}" here: ${Object.keys(TUTORIALS).join(', ')}`);
        process.exit(1);
    }
}

// WebGL on the graphics card off CI on Windows, as the tests (playwright.config.mjs)
const gpu = process.platform === 'win32' ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] : [];
const browser = await chromium.launch({ headless: true, args: gpu });
try {
    for (const name of names.length ? names : Object.keys(TUTORIALS)) await record(name, TUTORIALS[name]);
} finally {
    await browser.close();
}

/** One tutorial: its example opened, its gestures made, the history converted and written */
async function record(name, recipe) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (err) => console.error('page error:', err.message));
    await page.goto(`${base}prism-app.html?example=${recipe.example}`);
    // Opened: a JSON example names itself (projectManager.example), a zipped one (a project) has its rows
    await page.waitForFunction(
        () =>
            window.APP?.booted &&
            (window.projectManager?.example || window.projectManager?.getAllDatasets().length > 3) &&
            !document.querySelector('.prism-splash') &&
            !document.querySelector('.prism-loading-overlay.visible'),
        null,
        { timeout: 240000 }
    );
    // The page settled: its layers drawn once
    await page.waitForTimeout(2500);

    // Each step's caption where its gesture gives one: step id -> caption
    const captions = {};
    for (const g of recipe.gestures) {
        const before = await stepIds(page);
        await gesture(page, g);
        const made = (await stepIds(page)).filter((id) => !before.includes(id));
        if (!made.length && !g.view && !g.row && !g.folder) console.warn(`  (no step from ${JSON.stringify(g)})`);
        if (g.caption && made.length) captions[made.at(-1)] = g.caption;
    }
    await page.waitForTimeout(500);

    const text = await page.evaluate(
        async ({ example, title, intro, end, captions }) => {
            const { tutorialFile, tutorialSteps } = await import('./src/tutorial/Tutorial.js');
            const { formatJson } = await import('./src/project/ExampleFile.js');
            const { projectHistory } = await import('./src/history/ProjectHistory.js');
            const steps = tutorialSteps(projectHistory.state()).steps.map((s) =>
                captions[s.id] ? { ...s, caption: captions[s.id] } : s
            );
            return formatJson(tutorialFile({ title, start: { example }, intro, end, steps }));
        },
        { example: recipe.example, title: recipe.title, intro: recipe.intro, end: recipe.end, captions }
    );
    await mkdir(OUT, { recursive: true });
    await writeFile(new URL(`${name}.json`, OUT), text);
    await listInIndex(name, recipe.label);
    const steps = JSON.parse(text).steps;
    console.log(`data/tutorials/${name}.json: ${steps.length} steps`);
    for (const s of steps) console.log(`  ${s.caption}`);
    await page.close();
}

/** The ids of the history's steps done */
function stepIds(page) {
    return page.evaluate(async () => {
        const { projectHistory } = await import('./src/history/ProjectHistory.js');
        const s = projectHistory.state();
        return s.steps.slice(0, s.index + 1).map((step) => step.id);
    });
}

/** One gesture, in the page's own widgets */
async function gesture(page, g) {
    if (g.view) {
        // The view the steps are seen from: the data viewport, then the camera (no step)
        await page.evaluate(async (view) => {
            const { applyView } = await import('./src/app/Prism.js');
            const camera = view.camera && { up: [0, 1, 0], ...view.camera };
            applyView(window.APP, { ...view, ...(camera && { camera }) });
            if (view.viewport) window.APP.clippingManager?.setPlanarClippingToViewport();
            window.APP.requestRender?.(4);
        }, g.view);
    } else if (g.eye || g.row) {
        const node = await markRow(page, g.eye ?? g.row, g.group);
        await node
            .locator(g.eye ? '.outliner-visibility-toggle' : '.fancytree-title')
            .first()
            .click();
    } else if (g.groupEye) {
        const node = await markFolder(page, g.groupEye);
        await node.locator('.outliner-visibility-toggle').first().click();
    } else if (g.folder) {
        const header = page
            .locator('.prism-control-panel .prism-folder-header')
            .filter({ has: page.locator('.prism-folder-title').getByText(g.folder, { exact: true }) })
            .first();
        if (!(await header.evaluate((el) => el.classList.contains('open')))) await header.click();
    } else if (g.slider) {
        // A drag let go: its input events, then its change (the gesture's end: the history's step)
        const slider = controlRow(page, g.slider).locator('input[type="range"]').first();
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
    } else if (g.dropdown) {
        const select = controlRow(page, g.dropdown).locator('select').first();
        await select.scrollIntoViewIfNeeded();
        await select.selectOption(g.value);
    } else if (g.ramp) {
        // Windows > Gradient Editor, then its Color Ramp
        await page.evaluate(() => window.APP._gradientEditorVisible || window.APP.restoreVolumeGradient());
        await page.locator('#gradient-color-ramp').selectOption(g.ramp);
    }
    // The page answering, the next gesture over 1.2 s later (no nudge joined to the last step)
    await page.waitForTimeout(g.wait ?? 1500);
}

/** A control's row in Visualization Controls, by its label */
function controlRow(page, label) {
    return page
        .locator('.prism-control-panel .prism-control-row')
        .filter({ has: page.locator('.prism-control-label').getByText(label, { exact: true }) })
        .first();
}

/** An Outliner row by its dataset's name (in its group), shown and marked for the click */
async function markRow(page, name, group = null) {
    await page.evaluate(
        async ({ name, group }) => {
            document.querySelectorAll('[data-rec-target]').forEach((el) => el.removeAttribute('data-rec-target'));
            const ds = window.projectManager
                .getAllDatasets()
                .find((d) => d.name === name && (!group || d.dataMetadata?.group === group));
            if (!ds) throw new Error(`No row "${name}"${group ? ` in ${group}` : ''}`);
            const node = window.APP.outlinerPanel.fancytree.getNodeByKey(ds.id);
            await node.makeVisible({ scrollIntoView: true, noAnimation: true });
            node.span.setAttribute('data-rec-target', '1');
        },
        { name, group }
    );
    return page.locator('#outliner-tree [data-rec-target]');
}

/** An Outliner folder (a group, a sub-folder) by its title, shown and marked for the click */
async function markFolder(page, title) {
    await page.evaluate(async (title) => {
        document.querySelectorAll('[data-rec-target]').forEach((el) => el.removeAttribute('data-rec-target'));
        let found = null;
        window.APP.outlinerPanel.fancytree.visit((n) => {
            const d = n.data;
            if ((d.isGroup || d.isSubgroup || d.isCountryFolder) && n.title === title) {
                found = n;
                return false;
            }
            return undefined;
        });
        if (!found) throw new Error(`No folder "${title}"`);
        await found.makeVisible({ scrollIntoView: true, noAnimation: true });
        found.span.setAttribute('data-rec-target', '1');
    }, title);
    return page.locator('#outliner-tree [data-rec-target]');
}

/** The tutorial in data/tutorials/index.json (prism-tutorials/v1), its entry replaced, else added */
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
