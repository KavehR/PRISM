/**
 * Data Resolution on the globe (Kaveh, globe-drape pass [4/4]; per-tile drape
 * 2026-11-14, "Globe too, after the plane"): the terrain's globe (GEBCO) takes
 * the level picked, at most its best whole-world level (Level 4); the overlay
 * draped on it (Blue Marble), read tile by tile in the globe's shader, takes
 * the level picked too, else one finer than the globe's (Auto: Level 5), as
 * far as the drape's atlas holds the whole world (a level past it: Level 5),
 * a coarse level's tiles asked for first when there are many. A level picked
 * in planar reaches the globe when it shows. GEBCO's globe loads are recorded,
 * not run: the level is under test, not the load. Blue Marble's tiles are not
 * reached: the drape asks for them. No globe picture is made. The bottom bar's
 * Data Res reads the globe's level on the globe. The whole sphere draws the
 * globe without GEBCO's GPU atlas (with it, the globe's patch takes levels as
 * the plane: globe-patch.spec.mjs).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('the globe and its drape follow Data Resolution: a level picked in planar, Auto, a level past 4', async ({
    prismPage: page,
}) => {
    await page.route('**/gibs.earthdata.nasa.gov/**', (route) => route.abort());
    // Nor PRISM's own copy of its tiles (its tiles.json read, the images not)
    await page.route('**/data/BlueMarble/500m/**', (route) => route.abort());
    await page.waitForFunction(() => !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { bundledDataset } = await import('./src/app/BundledData.js');
        await APP.bundles.load('blueMarble');
        const marble = bundledDataset(APP.projectManager, 'blueMarble');
        const drape = APP.layers.get(marble.id);
        const gebco = APP.terrainDem();
        // The whole sphere (its own globe texture and levels): GEBCO without its GPU atlas
        gebco.setUseAtlas(false);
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
        // Read once the bar is written again: the drape plans at the end of the task that switched (before the
        // next frame), not within it
        const state = async () => {
            const text = await bar();
            return {
                globe: gebco._globeZoom,
                drape: drape.drapeTiles?.levels ?? [],
                asked: asked(),
                // Read tile by tile in the globe's shader, no picture
                perTile:
                    gebco.sphereMaterial.uniforms.drapeCount.value === 1 &&
                    !drape.renderer._globeTexture &&
                    gebco.sphereMaterial.uniforms.overlayOpacity.value === 0,
                loads: [...loads],
                bar: text,
            };
        };
        pick('2'); // in planar
        APP.setProjection('spherical');
        const out = { planarPick: await state() };
        pick('auto');
        out.auto = await state();
        pick('7');
        out.past4 = await state();
        APP.setProjection('planar');
        pick('auto');
        gebco.setUseAtlas(true);
        return out;
    });
    // Level 2 picked in planar: the globe at 2; the drape at 2 too, Level 2's 8 tiles asked for
    expect(r.planarPick).toEqual({
        globe: 2,
        drape: [2],
        asked: [[2], 8],
        perTile: true,
        loads: [2],
        bar: 'L2 tex:1024',
    });
    // Auto: the globe at Level 4, the drape one finer: Level 3's 32 tiles first, then Level 5's 512
    expect(r.auto).toEqual({
        globe: 4,
        drape: [5],
        asked: [[3, 5], 544],
        perTile: true,
        loads: [2, 4],
        bar: 'Auto L4',
    });
    // Level 7 keeps Level 4's globe (nothing loaded again; the bar names the level picked); the drape as far as
    // its atlas holds the whole world: Level 5
    expect(r.past4).toEqual({
        globe: 4,
        drape: [5],
        asked: [[3, 5], 544],
        perTile: true,
        loads: [2, 4],
        bar: 'L4 (picked 7) tex:4096',
    });
});
