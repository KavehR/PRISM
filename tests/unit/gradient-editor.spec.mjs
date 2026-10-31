/**
 * The gradient editor every page makes at start (src/app/GradientManager.js
 * createGradientEditor, step 5 piece 6): on a page without its markup the
 * markup is made; a page's own is kept; it starts hidden, on the default
 * ramp, docks as 'gradient-editor', and the Windows menu's toggle opens and
 * closes it; a cleared scene puts it back on the default ramp, tied to no
 * dataset. Each stop's colour picker shows its colour as #rrggbb (a colour
 * input refuses rgb(), with a console warning).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__gradient-editor-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body:
                '<!doctype html><meta charset="utf-8">' +
                '<link rel="stylesheet" href="../../libs/grapick-master/dist/grapick.min.css">' +
                '<script src="../../libs/grapick-master/dist/grapick.min.js"></script>' +
                `<script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('made where the page has no markup: hidden, on the default ramp, the Windows toggle opens and closes it', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { GradientManager, createGradientEditor } = await import('../../src/app/GradientManager.js');
        const app = {};
        const gm = createGradientEditor(app);
        const box = document.getElementById('gradient-editor-container');
        const made = {
            manager: gm instanceof GradientManager && app.gradientManager === gm,
            markup:
                !!box &&
                !!document.getElementById('gradient-editor-title') &&
                !!document.getElementById('gradient-editor'),
            hidden: box.style.display,
            dock: gm.panelId,
        };
        // The default ramp, end to end: its first and last stops (texels hold linear colour)
        const THREE = await import('three');
        const linear = (css) => {
            const c = new THREE.Color(css);
            return [c.r, c.g, c.b].map((v) => Math.floor(v * 255));
        };
        const { data, width } = app.gradientTexture.image;
        const texel = (i) => Array.from(data.slice(i * 4, i * 4 + 3));
        const ramp = { first: texel(0), last: texel(width - 1) };
        const ends = { first: linear('rgb(0,0,179)'), last: linear('rgb(255,26,0)') };
        app.restoreVolumeGradient();
        const opened = box.style.display;
        app.restoreVolumeGradient();
        return { made, ramp, ends, opened, closed: box.style.display };
    });
    expect(r.made).toEqual({ manager: true, markup: true, hidden: 'none', dock: 'gradient-editor' });
    expect(r.ramp).toEqual(r.ends);
    expect(r.opened).toBe('flex');
    expect(r.closed).toBe('none');
});

test("a page's own markup is kept", async ({ page }) => {
    const r = await page.evaluate(async () => {
        document.body.insertAdjacentHTML(
            'beforeend',
            '<div id="gradient-editor-container" data-own="yes" style="display:none">' +
                '<div id="gradient-editor-title">Gradient Color Editor</div><div id="gradient-editor"></div></div>'
        );
        const { createGradientEditor } = await import('../../src/app/GradientManager.js');
        createGradientEditor({});
        return {
            boxes: document.querySelectorAll('#gradient-editor-container').length,
            own: document.getElementById('gradient-editor-container').dataset.own,
        };
    });
    expect(r).toEqual({ boxes: 1, own: 'yes' });
});

test('a cleared scene puts it back on the default ramp, tied to no dataset', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { createGradientEditor } = await import('../../src/app/GradientManager.js');
        const app = {};
        const gm = createGradientEditor(app);
        // Another ramp, tied to datasets since removed
        gm.grapick.setValue('linear-gradient(90deg, rgb(0,255,0) 0%, rgb(0,0,255) 100%)');
        app._activeVolumeDataset = { name: 'removed volume', dataMetadata: {} };
        app.activeGradientMode = 'dem';
        app.activeDEMRenderer = {};
        gm.resetToDefaults();
        return {
            volume: app._activeVolumeDataset,
            mode: app.activeGradientMode,
            dem: app.activeDEMRenderer,
            defaultRamp: gm.grapick.getValue() === app.defaultVolumeGradient,
        };
    });
    expect(r).toEqual({ volume: null, mode: 'volume', dem: null, defaultRamp: true });
});

test("each stop's colour picker shows its colour as #rrggbb, the stop keeps its own; no console warning", async ({
    page,
}) => {
    const warnings = [];
    page.on('console', (m) => m.type() === 'warning' && warnings.push(m.text()));
    const r = await page.evaluate(async () => {
        const { createGradientEditor } = await import('../../src/app/GradientManager.js');
        const gm = createGradientEditor({});
        const picker = (h, part) => h.getEl().querySelector(`[data-toggle="handler-color${part}"]`);
        const first = gm.grapick.getHandlers().map((h) => [h.getColor(), picker(h, '').value]);
        // A colour picked: the stop takes it, its swatch too
        const handler = gm.grapick.getHandlers()[0];
        picker(handler, '').value = '#00ff00';
        picker(handler, '').dispatchEvent(new Event('change'));
        return { first, picked: [handler.getColor(), picker(handler, '-wrap').style.backgroundColor] };
    });
    expect(r.first).toEqual([
        ['rgb(0,0,179)', '#0000b3'],
        ['rgb(128,102,255)', '#8066ff'],
        ['rgb(102,204,230)', '#66cce6'],
        ['rgb(179,255,230)', '#b3ffe6'],
        ['rgb(255,242,153)', '#fff299'],
        ['rgb(255,153,77)', '#ff994d'],
        ['rgb(255,26,0)', '#ff1a00'],
    ]);
    expect(r.picked).toEqual(['#00ff00', 'rgb(0, 255, 0)']);
    expect(warnings.filter((w) => w.includes('does not conform'))).toEqual([]);
});
