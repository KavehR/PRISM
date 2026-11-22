/**
 * The terrain's mesh heights baked at each atlas commit (DEMTileRenderer
 * _bakeMeshHeights, Kaveh 2026-11-13 "Bake the heights"): the atlas vertex
 * shader reads each mesh point's height and its four neighbours from a
 * mesh-sized texture instead of five scattered atlas lookups every frame (17 ms
 * a frame on the world's 8192 plane, 2.4 ms baked, on the GPU). The bake is in
 * use, its grid the mesh's own, and the image is the one looking them up gives,
 * at the start view and after a jump that commits other tiles.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { usePlaneStructure } from '../helpers/app-helpers.mjs';

test('the atlas reads the mesh heights baked at each commit: the image looking them up gives, at the start and after a jump', async ({
    prismPage: page,
}) => {
    // The plane's one-level window and its bake under test (the plane's default is the Quadtree from 2026-11-22)
    await usePlaneStructure(page, 'patch');
    await page.waitForFunction(() => (APP.layers?.terrain?.layer()?.renderer?._bake?.size ?? 0) > 0, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const dem = APP.layers.terrain.layer().renderer;
        const u = dem._atlasMaterial.uniforms;
        const webgl = APP.renderer;
        const gl = webgl.getContext();
        const width = webgl.domElement.width;
        const height = webgl.domElement.height;
        const frame = () => {
            webgl.render(APP.scene, APP.camera);
            const px = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
            return px;
        };
        // Pixels whose colour differs by more than 2 levels between the baked heights and the looked-up ones
        const differing = () => {
            const baked = frame();
            u.useBake.value = 0;
            const looked = frame();
            u.useBake.value = 1;
            let n = 0;
            for (let i = 0; i < baked.length; i += 4) {
                const d = Math.max(
                    Math.abs(baked[i] - looked[i]),
                    Math.abs(baked[i + 1] - looked[i + 1]),
                    Math.abs(baked[i + 2] - looked[i + 2])
                );
                if (d > 2) n++;
            }
            return n;
        };
        const state = () => ({
            grid: dem._meshGrid,
            size: dem._bake?.size,
            used: u.useBake.value,
            differing: differing(),
        });
        const out = { pixels: width * height, start: state() };
        // A jump: other tiles committed, baked again
        const bakes = [];
        const bake = dem._bakeMeshHeights.bind(dem);
        dem._bakeMeshHeights = () => {
            bakes.push(dem.zoom);
            return bake();
        };
        const vm = APP.viewportManager;
        vm.setViewportFromGeo(0, 40, 30, 50);
        vm.recreateTexture();
        vm.onViewportChanged?.();
        for (let i = 0; i < 100 && !bakes.length; i++) await wait(100);
        await wait(1500);
        dem._bakeMeshHeights = bake;
        out.jump = { baked: bakes.length > 0, ...state() };
        return out;
    });
    // At most one pixel in ten thousand differs (rounding), none at all in the usual case
    const few = Math.ceil(r.pixels / 10000);
    expect(r.start).toEqual({ grid: 2048, size: 2049, used: 1, differing: expect.any(Number) });
    expect(r.start.differing).toBeLessThanOrEqual(few);
    expect(r.jump).toEqual({ baked: true, grid: 2048, size: 2049, used: 1, differing: expect.any(Number) });
    expect(r.jump.differing).toBeLessThanOrEqual(few);
});
