/**
 * The Gradient Editor's "Color Ramp" drop-down beside its title (Kaveh
 * 2026-11-28): the selected layer's ramp by name (UU-P07 starts on Rainbow
 * PRISM, GEBCO on its own Preset); a picked ramp recolours the layer at once,
 * its stops kept (how many, where); Rainbow PRISM and Preset bring theirs
 * back; a stop edited by hand makes the ramp "custom"; a project file keeps
 * each layer's choice with its Preset and custom stops.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

test.setTimeout(240000);

/** The lean start (Coastlines, GEBCO) and UU-P07 beside it */
async function boot(page) {
    await installBundledIds(page);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            !!APP.datasetEventRouter &&
            bundledId('gebco') != null &&
            !document.querySelector('.prism-splash'),
        null,
        { timeout: 180000 }
    );
    await page.evaluate(() => APP.bundles.step('uup07'));
    await page.waitForFunction(() => bundledId('uup07') != null, null, { timeout: 120000 });
}

/** Select a bundled dataset; resolves once the editor shows its ramp */
async function select(page, key) {
    await page.evaluate((k) => projectManager.setActiveDataset(bundledId(k)), key);
    await page.waitForFunction((k) => APP.gradientManager._rampDataset?.id === bundledId(k), key, { timeout: 30000 });
}

/** The drop-down and the editor's stops as they are */
const read = (page) =>
    page.evaluate(() => {
        const s = document.getElementById('gradient-color-ramp');
        return {
            value: s.value,
            disabled: s.disabled,
            own: [...s.children].filter((c) => c.tagName === 'OPTION').map((o) => o.value),
            groups: [...s.querySelectorAll('optgroup')].map((g) => [g.label, g.children.length]),
            stops: APP.gradientManager._currentStops(),
        };
    });

/** A library ramp's colours at these stops' places */
const recoloured = (page, name, stops) =>
    page.evaluate(
        async ({ name, stops }) => {
            const { libraryRamp, resampleStops } = await import('./src/utils/colorRamps.js');
            return resampleStops(stops, libraryRamp(name).stops);
        },
        { name, stops }
    );

test('UU-P07 starts on Rainbow PRISM; a pick recolours it live, its stops kept; an edit makes it custom', async ({
    page,
}) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await boot(page);
    await select(page, 'uup07');
    const start = await read(page);
    expect(start).toMatchObject({
        value: 'Rainbow PRISM',
        disabled: false,
        own: [],
        groups: [
            ['PRISM', 1],
            ['QGIS', 35],
            ['cmocean', 22],
        ],
    });
    expect(start.stops).toHaveLength(7);
    const texel = () =>
        page.evaluate(() => {
            const tex = APP.layers.get(bundledId('uup07'))?.gradientTexture ?? APP.gradientTexture;
            return Array.from(tex.image.data.slice(0, 3));
        });
    const rainbowTexel = await texel();

    // Viridis, live: the same 7 stops at the same places, Viridis's colours there; the volume's own ramp too
    await page.selectOption('#gradient-color-ramp', 'Viridis');
    const viridis = await read(page);
    expect(viridis.value).toBe('Viridis');
    expect(viridis.stops).toEqual(await recoloured(page, 'Viridis', start.stops));
    const saved = await page.evaluate(async () => {
        const { cssToStops } = await import('./src/utils/colorRamps.js');
        return cssToStops(projectManager.getDataset(bundledId('uup07')).getGradientStopsCss());
    });
    expect(saved).toEqual(viridis.stops);
    expect(await texel()).not.toEqual(rainbowTexel);

    // Back to Rainbow PRISM: the rainbow as it started
    await page.selectOption('#gradient-color-ramp', 'Rainbow PRISM');
    expect((await read(page)).stops).toEqual(start.stops);
    expect(await texel()).toEqual(rainbowTexel);

    // A stop's colour changed by hand: "custom", its stops kept with the dataset
    await page.evaluate(() => APP.grapick.getHandlers()[2].setColor('rgb(0,255,0)'));
    const custom = await read(page);
    expect(custom.value).toBe('custom');
    expect(custom.own).toEqual(['custom']);
    expect(custom.stops[2].color).toBe('#00ff00');
    const kept = await page.evaluate(() => projectManager.getDataset(bundledId('uup07')).colorRamp);
    expect(kept).toEqual({ name: 'custom', custom: custom.stops });

    // Another ramp, then custom again: the custom stops come back
    await page.selectOption('#gradient-color-ramp', 'Spectral');
    expect((await read(page)).stops).toEqual(await recoloured(page, 'Spectral', custom.stops));
    await page.selectOption('#gradient-color-ramp', 'custom');
    expect((await read(page)).stops).toEqual(custom.stops);
    expect(errors).toEqual([]);
});

test('GEBCO starts on its own Preset; a pick recolours its stops; Preset brings its own back', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await boot(page);
    await select(page, 'gebco');
    const start = await read(page);
    expect(start).toMatchObject({ value: 'Preset', disabled: false, own: ['Preset'] });
    const own = await page.evaluate(() => APP.layers.get(bundledId('gebco')).gradient.gradientStops);

    await page.selectOption('#gradient-color-ramp', 'Spectral');
    const spectral = await read(page);
    expect(spectral.value).toBe('Spectral');
    expect(spectral.stops).toEqual(await recoloured(page, 'Spectral', start.stops));
    // The terrain's own ramp, live: its renderer's stops
    const drawn = await page.evaluate(() => APP.layers.get(bundledId('gebco')).gradient.gradientStops);
    expect(drawn.map((s) => s.color)).toEqual(spectral.stops.map((s) => s.color));

    await page.selectOption('#gradient-color-ramp', 'Preset');
    expect((await read(page)).stops).toEqual(start.stops);
    expect(await page.evaluate(() => APP.layers.get(bundledId('gebco')).gradient.gradientStops)).toEqual(own);
    expect(errors).toEqual([]);
});

test('a project file keeps each layer choice, its Preset and its custom stops', async ({ page }) => {
    await boot(page);
    await select(page, 'gebco');
    const gebcoStart = await read(page);
    await page.selectOption('#gradient-color-ramp', 'Turbo');
    const gebcoTurbo = await read(page);
    await select(page, 'uup07');
    await page.evaluate(() => APP.grapick.getHandlers()[1].setColor('rgb(255,0,255)'));
    const uupCustom = await read(page);
    expect(uupCustom.value).toBe('custom');

    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('ramps', { portable: false });
    });
    const file = fs.readFileSync(await (await download).path());
    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'ramps.prism', mimeType: 'application/zip', buffer: file });
    await page.waitForFunction(() => bundledId('uup07') != null && bundledId('gebco') != null, null, {
        timeout: 120000,
    });

    await select(page, 'gebco');
    const gebco = await read(page);
    expect(gebco).toMatchObject({ value: 'Turbo', own: ['Preset'] });
    expect(gebco.stops).toEqual(gebcoTurbo.stops);
    await page.selectOption('#gradient-color-ramp', 'Preset');
    expect((await read(page)).stops).toEqual(gebcoStart.stops);

    await select(page, 'uup07');
    const uup = await read(page);
    expect(uup).toMatchObject({ value: 'custom', own: ['custom'] });
    expect(uup.stops).toEqual(uupCustom.stops);
});
