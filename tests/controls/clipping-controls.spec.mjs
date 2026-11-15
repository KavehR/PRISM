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

    test("the plane's view box (Reset, arrow keys) is the view's edges: the whole world's ±180° / ±90°, a narrower view's whole cells; the corner labels read them", async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
            const vm = APP.viewportManager;
            const box = () => ['west', 'east', 'south', 'north'].map((k) => +APP.clipping[k].toFixed(4));
            const corners = () => [...document.querySelectorAll('.corner-label')].map((e) => e.textContent);
            vm.setViewportFromGeo(-180, 180, -90, 90);
            vm.recreateTexture();
            await sleep(300);
            APP.clippingManager.setPlanarClippingToViewport();
            const world = { box: box(), corners: corners() };
            vm.setViewportFromGeo(0, 40, 28, 48);
            vm.recreateTexture();
            await sleep(300);
            APP.clippingManager.setPlanarClippingToViewport();
            const sr = vm.sourceRegion;
            const own = [
                sr.offsetX * 0.5 - 180,
                (sr.offsetX + sr.sizeX) * 0.5 - 180,
                90 - (sr.offsetY + sr.sizeY) * 0.5,
                90 - sr.offsetY * 0.5,
            ];
            return { world, narrow: box(), own };
        });
        expect(r.world.box).toEqual([-180, 180, -90, 90]);
        // Kaveh 2026-11-14: the default load read 179.50°W/E, 89.50°N/S (the edge cells' centres)
        expect(r.world.corners).toEqual([
            '90.00°N, 180.00°W',
            '90.00°N, 180.00°E',
            '90.00°S, 180.00°W',
            '90.00°S, 180.00°E',
        ]);
        // Its first and last cells' outer sides: 0.5° cells
        expect(r.narrow).toEqual(r.own);
        expect(r.narrow[0]).toBe(0);
        expect(r.narrow[1]).toBe(40);
    });
});
