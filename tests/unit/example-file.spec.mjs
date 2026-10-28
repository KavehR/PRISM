/**
 * An example saved again (src/project/ExampleFile.js): the file as read
 * (its recipes, name, description, author), the view and selection shown
 * (a clipping box only when it cuts something), and the control values
 * changed since it opened added to its settings, by bundle and entry name;
 * the bundles' datasets' values as they stand; the JSON as the example files
 * are written by hand.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__example-file-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('saved again: as read, with the view, the selection and the values changed since it opened, added to its settings', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { exampleFile } = await import('../../src/project/ExampleFile.js');
        const example = {
            file: 'demo.prism',
            data: {
                format: 'prism-project/v1',
                metadata: { name: 'Demo', description: 'A demo', author: 'Someone' },
                view: { viewport: { lonMin: 0, lonMax: 10, latMin: 30, latMax: 40 } },
                select: 'gebco',
                recipes: [{ step: 'bundle.demo' }],
                settings: { demo: { Dots: { point_size: 30 } } },
            },
            // As it ran: its own settings applied
            baseline: {
                demo: { Dots: { visible: true, point_size: 30, opacity: 1 }, Lines: { visible: true } },
            },
        };
        const now = {
            demo: { Dots: { visible: true, point_size: 30, opacity: 0.5 }, Lines: { visible: false } },
        };
        const view = {
            camera: { position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0] },
            elevationExaggerationSurface: 50,
        };
        const data = exampleFile(example, now, { view, select: 'jellywatch' });
        return { data, unchanged: example.data.settings.demo.Dots, baselineKept: example.baseline.demo.Dots.opacity };
    });
    expect(r.data).toEqual({
        format: 'prism-project/v1',
        metadata: { name: 'Demo', description: 'A demo', author: 'Someone' },
        view: { camera: { position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0] }, elevationExaggerationSurface: 50 },
        select: 'jellywatch',
        recipes: [{ step: 'bundle.demo' }],
        // Its point size stays; the opacity and the other eye changed
        settings: { demo: { Dots: { point_size: 30, opacity: 0.5 }, Lines: { visible: false } } },
    });
    // What was read stays as read
    expect(r.unchanged).toEqual({ point_size: 30 });
    expect(r.baselineKept).toBe(1);
});

test("the view's clipping box only when it cuts something: not on the frame's edges (the arrow keys leave it there) nor wider, nor the whole globe on it", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { exampleFile } = await import('../../src/project/ExampleFile.js');
        const example = { file: 'demo.prism', data: { recipes: [] }, baseline: {} };
        const viewport = { lonMin: -7.5, lonMax: 38.5, latMin: 14, latMax: 61 };
        const box = (west, east, south, north) => ({ west, east, south, north });
        const saved = (currentProjection, clipping) =>
            exampleFile(example, {}, { view: { viewport, currentProjection, clipping } }).view;
        return {
            onFrame: saved('planar', box(-7.5, 38.5, 14, 61)),
            wider: saved('planar', box(-180, 180, -90, 90)),
            cutting: saved('planar', box(-7.5, 20, 14, 61)).clipping,
            globe: saved('spherical', box(-180, 180, -90, 90)).clipping,
            globeCut: saved('spherical', box(-100, 180, -90, 90)).clipping,
        };
    });
    // The rest of the view stays
    expect(r.onFrame).toEqual({
        viewport: { lonMin: -7.5, lonMax: 38.5, latMin: 14, latMax: 61 },
        currentProjection: 'planar',
    });
    expect(r.wider.clipping).toBeUndefined();
    expect(r.cutting).toEqual({ west: -7.5, east: 20, south: 14, north: 61 });
    expect(r.globe).toBeUndefined();
    expect(r.globeCut).toEqual({ west: -100, east: 180, south: -90, north: 90 });
});

test("the bundles' datasets' values: each by its bundle and entry, its eye and the control values it has", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('../../src/project/Dataset.js');
        const { exampleStates } = await import('../../src/project/ExampleFile.js');
        const fromBundle = new Dataset({
            name: 'Pelagia noctiluca, winter 2016 (bloom sites)',
            dataSpec: 'particles',
            dataSource: { type: 'zarr', path: 'x.zarr' },
            particleMetadata: {},
            visualization: { visible: false, opacity: 1, pointSize: 30 },
        });
        fromBundle._bundleEntry = { bundle: 'jellywatch', name: 'Pelagia noctiluca, summer 2020 (source zones)' };
        // Not from a bundle (an import): not an example's
        const imported = new Dataset({ name: 'Imported', dataSpec: 'particles', particleMetadata: {} });
        return exampleStates({ getAllDatasets: () => [fromBundle, imported] });
    });
    expect(r).toEqual({
        jellywatch: { 'Pelagia noctiluca, summer 2020 (source zones)': { visible: false, point_size: 30, opacity: 1 } },
    });
});

test('the JSON as written by hand: two-space indents, what fits on one line on one line; it reads back the same', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { formatJson } = await import('../../src/project/ExampleFile.js');
        const value = {
            format: 'prism-project/v1',
            metadata: { name: 'Demo', description: 'x'.repeat(120) },
            recipes: [{ step: 'loading.show', message: 'Loading...' }, { step: 'bundle.demo' }],
            empty: {},
            list: [],
            none: undefined,
        };
        const text = formatJson(value);
        return { text, back: JSON.parse(text) };
    });
    expect(r.text).toBe(
        [
            '{',
            '  "format": "prism-project/v1",',
            '  "metadata": {',
            '    "name": "Demo",',
            `    "description": "${'x'.repeat(120)}"`,
            '  },',
            '  "recipes": [{ "step": "loading.show", "message": "Loading..." }, { "step": "bundle.demo" }],',
            '  "empty": {},',
            '  "list": []',
            '}',
            '',
        ].join('\n')
    );
    expect(r.back).toEqual({
        format: 'prism-project/v1',
        metadata: { name: 'Demo', description: 'x'.repeat(120) },
        recipes: [{ step: 'loading.show', message: 'Loading...' }, { step: 'bundle.demo' }],
        empty: {},
        list: [],
    });
});
