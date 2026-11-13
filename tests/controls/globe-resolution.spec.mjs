/**
 * Data Resolution on the globe (Kaveh, globe-drape pass [4/4]): the terrain's
 * globe (GEBCO) and the overlay draped on it (Blue Marble) take the same
 * level. A level picked in planar reaches the globe when it shows; Auto
 * brings both back to the best whole-world level (Level 4); a level past it
 * keeps Level 4. GEBCO's globe loads are recorded, not run: the level is
 * under test, not the load. Blue Marble's server is not reached: the drape
 * asks for its level's tiles, and keeps the image it shows until they land.
 * The bottom bar's Data Res reads the globe's level on the globe.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('the globe and its drape follow Data Resolution: a level picked in planar, Auto, a level past 4', async ({
    prismPage: page,
}) => {
    await page.route('**/gibs.earthdata.nasa.gov/**', (route) => route.abort());
    // Nor PRISM's own copy of its tiles (its tiles.json read, the images not)
    await page.route('**/data/BlueMarble/500m/**', (route) => route.abort());
    await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { bundledDataset } = await import('./src/app/BundledData.js');
        await APP.bundles.load('blueMarble');
        const marble = bundledDataset(APP.projectManager, 'blueMarble');
        const drape = APP.layers.get(marble.id);
        const gebco = APP.terrainDem();
        // GEBCO's globe loads recorded at the level asked (a texture stands for the load); the globe light
        const loads = [];
        gebco._loadGlobeTiles = () => {
            loads.push(gebco._globeZoom);
            gebco._globeDisplacementTexture = new THREE.Texture();
        };
        gebco.setSphereTessellation(3);
        // Data Resolution as a click sets it, Blue Marble selected
        APP.projectManager.setActiveDataset(marble.id);
        await new Promise((resolve) => setTimeout(resolve, 200));
        const pick = (value) => {
            const select = APP.controlPanel.controls.get('Data Resolution').element;
            select.value = value;
            select.dispatchEvent(new Event('change'));
        };
        // The tiles the drape asks for last: their levels, how many
        const asked = () => {
            const keys = [...(drape.renderer._lastDemandKeys ?? [])];
            return [[...new Set(keys.map((k) => Number(k.split(':')[0])))], keys.length];
        };
        // The bottom bar's Data Res, once it has been written again (each second)
        const bar = async () => {
            const since = performance.now();
            for (let i = 0; i < 50 && !(APP.lastFpsUpdate > since); i++) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            return document.getElementById('datares-value').textContent;
        };
        const state = async () => ({
            globe: gebco._globeZoom,
            drape: drape.renderer._globeLevel,
            asked: asked(),
            painted:
                !!drape.renderer._globeTexture &&
                gebco.sphereMaterial.uniforms.overlayTexture.value === drape.renderer._globeTexture,
            width: drape.renderer._globeTexture?.image?.width ?? null,
            loads: [...loads],
            bar: await bar(),
        });
        pick('2'); // in planar
        APP.setProjection('spherical');
        const out = { planarPick: await state() };
        pick('auto');
        out.auto = await state();
        pick('7');
        out.past4 = await state();
        APP.setProjection('planar');
        pick('auto');
        return out;
    });
    // Level 2 picked in planar: the globe at 2; the drape one 1024-pixel image of the world, from Level 2's 8 tiles
    expect(r.planarPick).toEqual({
        globe: 2,
        drape: 2,
        asked: [[2], 8],
        painted: true,
        width: 1024,
        loads: [2],
        bar: 'L2 tex:1024',
    });
    // Auto: both at Level 4, the drape asking for Level 4's 128 tiles (its 1024-pixel image kept until they land)
    expect(r.auto).toEqual({
        globe: 4,
        drape: 4,
        asked: [[4], 128],
        painted: true,
        width: 1024,
        loads: [2, 4],
        bar: 'Auto L4',
    });
    // Level 7 keeps Level 4's globe and tiles: nothing loaded again; the bar names the level picked
    expect(r.past4).toEqual({
        globe: 4,
        drape: 4,
        asked: [[4], 128],
        painted: true,
        width: 1024,
        loads: [2, 4],
        bar: 'L4 (picked 7) tex:4096',
    });
});
