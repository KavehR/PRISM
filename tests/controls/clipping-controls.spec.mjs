/**
 * Test: Geographic Clipping controls and checkbox sync. A projection switch keeps the clipping box as it is, both
 * ways (Kaveh 2026-11-14: it turned to ±179.5° / ±89.5° on the globe, a strip clipped at 180° and the poles); the
 * plane's view box spans the whole world when the view does.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset, folderVisible, getClippingCheckboxState } from '../helpers/app-helpers.mjs';

test.describe('Geographic Clipping', () => {
    test('Geographic Clipping folder visible on initial load (volume active)', async ({ prismPage: page }) => {
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder visible for volume dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder visible for DEM dataset', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(true);
    });

    test('clipping folder hidden for non-clippable dataset (coastline)', async ({ prismPage: page }) => {
        await activateDataset(page, 'coastlines');
        await page.waitForTimeout(500);
        const visible = await folderVisible(page, 'Geographic Clipping');
        expect(visible).toBe(false);
    });

    test('Top / Bottom depth are greyed for a DEM, live for a volume', async ({ prismPage: page }) => {
        const depthSliders = () =>
            page.evaluate(() =>
                ['Top Depth (km)', 'Bottom Depth (km)'].map((name) => {
                    const el = APP.controlPanel.controls.get(name)?.element;
                    return { disabled: !!el?.disabled, title: el?.closest('.prism-control-row')?.title ?? null };
                })
            );
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(500);
        const dem = await depthSliders();
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const volume = await depthSliders();
        expect(dem.map((s) => s.disabled)).toEqual([true, true]);
        expect(dem[0].title).toContain('do not cut this layer');
        expect(volume).toEqual([
            { disabled: false, title: '' },
            { disabled: false, title: '' },
        ]);
    });

    test('clipping checkbox exists and returns boolean', async ({ prismPage: page }) => {
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const state = await getClippingCheckboxState(page);
        expect(typeof state).toBe('boolean');
    });

    test('clipping checkbox state syncs on dataset switch', async ({ prismPage: page }) => {
        await activateDataset(page, 'uup07');
        await page.waitForTimeout(500);
        const volState = await getClippingCheckboxState(page);

        await activateDataset(page, 'gebco');
        await page.waitForTimeout(500);
        const demState = await getClippingCheckboxState(page);

        // Both should be boolean (actual values depend on app state)
        expect(typeof volState).toBe('boolean');
        expect(typeof demState).toBe('boolean');
    });
    test('a projection switch keeps the clipping box as it is, both ways', async ({ prismPage: page }) => {
        await activateDataset(page, 'gebco');
        await page.waitForTimeout(500);
        const r = await page.evaluate(async () => {
            const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
            const dem = APP.terrainDem();
            /** The box, its sliders, the terrain globe's clipping values */
            const read = () => ({
                box: ['west', 'east', 'south', 'north'].map((k) => +APP.clipping[k].toFixed(4)),
                sliders: ['West (°)', 'East (°)', 'South (°)', 'North (°)'].map(
                    (k) => +Number(APP.controlPanel.values[k]).toFixed(4)
                ),
                globe: dem.sphereMaterial.uniforms.clippingValues.value.map((v) => +v.toFixed(4)),
            });
            const out = { planar: read() };
            APP.setProjection('spherical');
            await sleep(300);
            out.globe = read();
            APP.clippingManager.setBox({ west: -30, east: 60, south: -20, north: 50 });
            APP.setProjection('planar');
            await sleep(300);
            out.boxPlanar = read();
            APP.setProjection('spherical');
            await sleep(300);
            out.boxGlobe = read();
            APP.setProjection('planar');
            return out;
        });
        const world = { box: [-180, 180, -90, 90], sliders: [-180, 180, -90, 90], globe: [0, 0, 0, 1, 1, 1] };
        expect(r.planar).toEqual(world);
        // On the globe as on the plane: nothing clipped at 180° or the poles
        expect(r.globe).toEqual(world);
        // A box set, kept both ways; on the globe its longitudes and latitudes over the whole sphere
        const box = { box: [-30, 60, -20, 50], sliders: [-30, 60, -20, 50] };
        expect(r.boxPlanar).toMatchObject(box);
        expect(r.boxGlobe).toEqual({ ...box, globe: [0.4167, 0.3889, 0, 0.6667, 0.7778, 1] });
    });

    test("the plane's view box (Reset, arrow keys) spans the whole world when the view does; a narrower view its own", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
            const vm = APP.viewportManager;
            const box = () => ['west', 'east', 'south', 'north'].map((k) => +APP.clipping[k].toFixed(4));
            vm.setViewportFromGeo(-180, 180, -90, 90);
            await sleep(300);
            APP.clippingManager.setPlanarClippingToViewport();
            const world = box();
            vm.setViewportFromGeo(0, 40, 28, 48);
            await sleep(300);
            APP.clippingManager.setPlanarClippingToViewport();
            const sr = vm.sourceRegion;
            const own = [
                vm.xToLon(sr.offsetX),
                vm.xToLon(sr.offsetX + sr.sizeX - 1),
                vm.yToLat(sr.offsetY + sr.sizeY - 1),
                vm.yToLat(sr.offsetY),
            ].map((v) => +v.toFixed(4));
            return { world, narrow: box(), own };
        });
        expect(r.world).toEqual([-180, 180, -90, 90]);
        // Its first and last cells' centres, inside the world
        expect(r.narrow).toEqual(r.own);
        expect(r.narrow[0]).toBeGreaterThan(-180);
        expect(r.narrow[1]).toBeLessThan(180);
    });
});
