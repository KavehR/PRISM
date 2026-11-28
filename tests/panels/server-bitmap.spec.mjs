/**
 * The Gradient Editor's "Server Bitmap" for picture layers (Kaveh 2026-11-28, his choices "Legend, else brightness",
 * "Its own legend", "Kept as drawn"): a picture layer opens on Server Bitmap, its legend's colours as stops (the
 * tsunami depth colours' declared three bands; a server's LegendURL; else brightness, black to white); a ramp picked
 * recolours it in the shader where it is drawn (the terrain's tiles, its own grid), Server Bitmap draws it as served;
 * an edit makes it "custom"; a style's own legend is read again; a project file keeps the choice and its stops.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';
import { encodePNG } from '../../tools/tsunami/tiles.mjs';

test.setTimeout(300000);

const BANDS = ['#22a342', '#f7d117', '#d62020'];

/** The lean start (Coastlines, GEBCO), then Blue Marble and the tsunami layers */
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
}

async function addBundles(page) {
    await page.evaluate(async () => {
        await APP.bundles.step('blueMarble');
        await APP.bundles.step('tsunami');
    });
    await page.waitForFunction(
        () => bundledId('blueMarble') != null && !!APP.layers.get('tsunami-risk')?.paintsTerrain,
        null,
        { timeout: 120000 }
    );
}

/** Select a dataset; resolves once the editor shows its ramp, its scale read */
async function select(page, id) {
    await page.evaluate((i) => projectManager.setActiveDataset(i), id);
    await page.waitForFunction(
        (i) => APP.gradientManager._rampDataset?.id === i && !!APP.layers.get(i)?.colours?.scale,
        id,
        { timeout: 30000 }
    );
}

/** The drop-down, the editor's stops and labels as they are */
const read = (page) =>
    page.evaluate(() => {
        const s = document.getElementById('gradient-color-ramp');
        return {
            value: s.value,
            own: [...s.children].filter((c) => c.tagName === 'OPTION').map((o) => o.value),
            stops: APP.gradientManager._currentStops(),
            labels: [...document.querySelectorAll('.temp-label')].map((l) => l.textContent),
            title: document.getElementById('gradient-editor-title-text').textContent,
        };
    });

/**
 * A layer's recolouring: its rc, the terrain's drape uniform for it (its quadtree's, once its drape is planned), its
 * slot's ramp at 0, the middle and 1 (the shared texture every material reads)
 */
const drawn = (page, id) =>
    page.evaluate(async (i) => {
        const { PICTURE_SCALE_UNIFORMS } = await import('./src/rendering/pictureScale.js');
        const layer = APP.layers.get(i);
        const rc = layer.colours.recolour();
        const tiles = layer.drapeTiles;
        const index = tiles ? tiles.layers.indexOf(layer) : -1;
        const u = layer.drapeTerrain?._globeQuadtree?.material?.uniforms;
        const uniform = index >= 0 && u ? u.drapeRecolour.value[index].toArray() : null;
        const ramps = PICTURE_SCALE_UNIFORMS.scaleRamps.value?.image?.data;
        const texel = (t) => (ramps ? Array.from(ramps.slice((rc[1] * 256 + t) * 4, (rc[1] * 256 + t) * 4 + 3)) : null);
        return { rc, uniform, ramp: [texel(0), texel(128), texel(255)] };
    }, id);

const hexRgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
const near = (a, b, tol = 3) => a.every((v, k) => Math.abs(v - b[k]) <= tol);

test('the tsunami depth colours: Server Bitmap is their three bands; a ramp recolours their tiles, Server Bitmap draws them as made, an edit makes custom', async ({
    page,
}) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await boot(page);
    await addBundles(page);
    await select(page, 'tsunami-risk');
    const start = await read(page);
    expect(start.value).toBe('Server Bitmap');
    expect(start.own).toEqual(['Server Bitmap']);
    expect(start.stops).toEqual(BANDS.map((color, i) => ({ position: i / 2, color })));
    expect(start.labels).toEqual(['0 %', '50 %', '100 %']);
    expect(start.title).toContain('Depth colours');
    expect((await drawn(page, 'tsunami-risk')).rc[0]).toBe(0);
    await expect.poll(async () => (await drawn(page, 'tsunami-risk')).uniform).toEqual([0, 0]);

    // Viridis: its colours at the three bands' places, the terrain's shader recolouring the layer's tiles
    await page.selectOption('#gradient-color-ramp', 'Viridis');
    await page.waitForFunction(() => APP.layers.get('tsunami-risk').colours.recolour()[0] === 1);
    const viridis = await read(page);
    const want = await page.evaluate(async (stops) => {
        const { libraryRamp, resampleStops } = await import('./src/utils/colorRamps.js');
        return resampleStops(stops, libraryRamp('Viridis').stops);
    }, start.stops);
    expect(viridis.value).toBe('Viridis');
    expect(viridis.stops).toEqual(want);
    const on = await drawn(page, 'tsunami-risk');
    await expect.poll(async () => (await drawn(page, 'tsunami-risk')).uniform).toEqual([1, on.rc[1]]);
    on.ramp.forEach((texel, i) => expect(near(texel, hexRgb(want[i].color))).toBe(true));
    // The choice and its stops kept with the dataset (saved with it)
    expect(await page.evaluate(() => projectManager.getDataset('tsunami-risk').colorRamp)).toEqual({
        name: 'Viridis',
        stops: want,
    });

    // Server Bitmap: drawn as made again, its three bands as stops, nothing kept to recolour it
    await page.selectOption('#gradient-color-ramp', 'Server Bitmap');
    await page.waitForFunction(() => APP.layers.get('tsunami-risk').colours.recolour()[0] === 0);
    expect((await read(page)).stops).toEqual(start.stops);
    await expect.poll(async () => (await drawn(page, 'tsunami-risk')).uniform).toEqual([0, 0]);
    expect(await page.evaluate(() => projectManager.getDataset('tsunami-risk').colorRamp)).toEqual({
        name: 'Server Bitmap',
    });

    // A stop recoloured by hand on Server Bitmap: custom, the tiles recoloured on it
    await page.evaluate(() => APP.grapick.getHandlers()[1].setColor('rgb(0,0,255)'));
    await page.waitForFunction(() => APP.layers.get('tsunami-risk').colours.recolour()[0] === 1);
    const custom = await read(page);
    expect(custom.value).toBe('custom');
    expect(custom.own).toEqual(['Server Bitmap', 'custom']);
    expect(custom.stops[1].color).toBe('#0000ff');
    const customDrawn = await drawn(page, 'tsunami-risk');
    expect(near(customDrawn.ramp[1], [0, 0, 255])).toBe(true);
    expect(await page.evaluate(() => projectManager.getDataset('tsunami-risk').colorRamp)).toEqual({
        name: 'custom',
        custom: custom.stops,
        stops: custom.stops,
    });
    expect(errors).toEqual([]);
});

test('Blue Marble has no legend: Server Bitmap is its brightness, black to white; a ramp recolours it by brightness', async ({
    page,
}) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await boot(page);
    await addBundles(page);
    const id = await page.evaluate(() => bundledId('blueMarble'));
    await select(page, id);
    const start = await read(page);
    expect(start.value).toBe('Server Bitmap');
    expect(start.title).toContain('(brightness)');
    expect(start.stops).toHaveLength(11);
    expect(start.stops[0]).toEqual({ position: 0, color: '#000000' });
    expect(start.stops[10]).toEqual({ position: 1, color: '#ffffff' });
    await page.selectOption('#gradient-color-ramp', 'deep');
    await page.waitForFunction((i) => APP.layers.get(i).colours.recolour()[0] === 2, id);
    const on = await drawn(page, id);
    await expect.poll(async () => (await drawn(page, id)).uniform).toEqual([2, on.rc[1]]);
    expect(errors).toEqual([]);
});

/** A legend image: a vertical bar 20 px wide, one band per colour (24 rows each), on white */
function legendPng(colours) {
    const w = 60;
    const h = colours.length * 24 + 4;
    const rgba = new Uint8Array(w * h * 4).fill(255);
    colours.forEach((hex, i) => {
        const [r, g, b] = hexRgb(hex);
        for (let y = 2 + i * 24; y < 2 + (i + 1) * 24; y++) {
            for (let x = 1; x < 21; x++) rgba.set([r, g, b, 255], (y * w + x) * 4);
        }
    });
    return encodePNG(rgba, w, h);
}

const STYLE_A = ['#3b0f70', '#8c2981', '#de4968', '#fe9f6d'];
const STYLE_B = ['#000080', '#00cc66', '#ffcc00'];

test('a server’s legend: Server Bitmap is its colour bar; a ramp recolours the layer’s own grid; another style’s legend is read again', async ({
    page,
}) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    const cors = { 'Access-Control-Allow-Origin': '*' };
    await page.route('https://legend.prism.test/**', (route) => {
        const style = new URL(route.request().url()).searchParams.get('style');
        route.fulfill({ contentType: 'image/png', headers: cors, body: legendPng(style === 'b' ? STYLE_B : STYLE_A) });
    });
    // Its maps: one tile of its first colour, whatever is asked
    const tile = encodePNG(
        new Uint8Array(256 * 256 * 4).map((_, i) => [59, 15, 112, 255][i % 4]),
        256,
        256
    );
    await page.route('https://wms.prism.test/**', (route) =>
        route.fulfill({ contentType: 'image/png', headers: cors, body: tile })
    );
    await boot(page);
    const id = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const legend = (s) => `https://legend.prism.test/legend?style=${s}`;
        const ds = new Dataset({
            name: 'Test server layer',
            dataSpec: 'wms',
            dataSource: { type: 'wms', path: 'https://wms.prism.test/wms', format: 'wms' },
            dataMetadata: { bounds: { lon: [-20, 40], lat: [20, 60], depth: [0, 0] } },
            wmsMetadata: {
                serverUrl: 'https://wms.prism.test/wms',
                layerName: 'test',
                version: '1.3.0',
                styles: [
                    { name: 'a', title: 'A', legendUrl: legend('a') },
                    { name: 'b', title: 'B', legendUrl: legend('b') },
                ],
                formats: ['image/png'],
                activeStyle: 'a',
            },
            visualization: { visible: true, projection: 'planar', opacity: 1 },
        });
        APP.layers.create(ds);
        projectManager.addDataset(ds);
        return ds.id;
    });
    await select(page, id);
    const start = await read(page);
    expect(start.value).toBe('Server Bitmap');
    expect(start.stops.map((s) => s.color)).toEqual(STYLE_A);
    expect(start.stops.map((s) => +s.position.toFixed(3))).toEqual([0, 0.333, 0.667, 1]);
    expect(start.title).not.toContain('(brightness)');

    // Turbo: its own plane and sphere segment recoloured by the legend's scale
    await page.selectOption('#gradient-color-ramp', 'Turbo');
    await page.waitForFunction((i) => APP.layers.get(i).colours.recolour()[0] === 1, id);
    const own = await page.evaluate((i) => {
        const layer = APP.layers.get(i);
        return {
            rc: layer.colours.recolour(),
            meshes: layer.renderer._recolours.map(([, u]) => u.pictureRc.value.toArray()),
        };
    }, id);
    expect(own.meshes).toEqual([own.rc, own.rc]);

    // Style B (Rendering › Style, as its menu sets it): its own legend read, recoloured on it; Server Bitmap is its bar
    await page.evaluate(async (i) => {
        const { createWmsBridge } = await import('./src/ui/bridges/ControlBridges.js');
        projectManager.getDataset(i).wmsMetadata.activeStyle = 'b';
        createWmsBridge(APP, i).applyValue('wms_style', 'b');
    }, id);
    await page.waitForFunction(
        (i) => APP.layers.get(i).colours.scale?.stops?.length === 3 && APP.layers.get(i).colours.recolour()[0] === 1,
        id
    );
    await page.selectOption('#gradient-color-ramp', 'Server Bitmap');
    expect((await read(page)).stops.map((s) => s.color)).toEqual(STYLE_B);
    await page.waitForFunction((i) => APP.layers.get(i).colours.recolour()[0] === 0, id);
    expect(errors).toEqual([]);
});

test('a project file keeps a picture layer’s custom stops: recoloured again once loaded', async ({ page }) => {
    await boot(page);
    await addBundles(page);
    await select(page, 'tsunami-risk');
    await page.evaluate(() => APP.grapick.getHandlers()[2].setColor('rgb(255,0,255)'));
    await page.waitForFunction(() => APP.layers.get('tsunami-risk').colours.recolour()[0] === 1);
    const custom = await read(page);
    expect(custom.value).toBe('custom');

    const download = page.waitForEvent('download');
    await page.evaluate(() => {
        window.showSaveFilePicker = undefined;
        return projectManager.saveProject('server-bitmap', { portable: false });
    });
    const file = fs.readFileSync(await (await download).path());
    await page.evaluate(() => {
        projectManager.newProject();
        projectManager.isDirty = false;
    });
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles({ name: 'server-bitmap.prism', mimeType: 'application/zip', buffer: file });
    // Recoloured as it loads, before the editor shows it
    await page.waitForFunction(() => APP.layers.get('tsunami-risk')?.colours?.recolour()[0] === 1, null, {
        timeout: 120000,
    });
    const back = await drawn(page, 'tsunami-risk');
    expect(near(back.ramp[2], [255, 0, 255])).toBe(true);
    await select(page, 'tsunami-risk');
    const restored = await read(page);
    expect(restored.value).toBe('custom');
    expect(restored.own).toEqual(['Server Bitmap', 'custom']);
    expect(restored.stops).toEqual(custom.stops);
});
