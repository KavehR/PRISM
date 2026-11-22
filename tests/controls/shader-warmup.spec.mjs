/**
 * The full page's materials compiled while it rests (src/app/ShaderWarmup.js; Kaveh 2026-11-22, "Fix the four new
 * issues"): its first switch to the globe stood 1.66 s compiling four (UU-P07's spherical raymarcher, the geology's
 * globe lines, points and dots), its flight done at 1.87 s. Compiled ahead, the switch compiles none.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';

test('the full page: every material compiled ahead while it rests, the first switch to the globe compiles none', async ({
    prismPage: page,
}) => {
    await startupOver(page);
    await expect.poll(() => page.evaluate(() => APP.shaderWarmup.pending()), { timeout: 60000 }).toBe(0);
    const r = await page.evaluate(async () => {
        const programs = APP.renderer.info.programs.length;
        APP.setProjection('spherical');
        // Frames drawn on the globe
        APP.requestRender(10);
        await new Promise((done) => setTimeout(done, 1500));
        return { projection: APP.currentProjection, added: APP.renderer.info.programs.length - programs };
    });
    expect(r).toEqual({ projection: 'spherical', added: 0 });
});
