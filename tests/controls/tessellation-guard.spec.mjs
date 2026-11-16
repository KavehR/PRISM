/**
 * Test: R19 tessellation guard regression — DEMTileRenderer.setSphereTessellation
 * uses allocate-then-commit so a JS-side OOM (Firefox throws RangeError when
 * the index buffer alloc exceeds heap headroom) leaves the renderer in its
 * previous valid state instead of a half-applied one where _sphereTessellation
 * no longer matches the actual sphereGeometry.
 *
 * R19 also verified via Playwright MCP that the WEBGL_lose_context.loseContext()
 * extension fires the C2 webglcontextlost handler correctly on both Chromium and
 * Firefox — that path is browser-only and not unit-testable in the headless suite.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('R19 — Tessellation Guard', () => {
    test('static helpers report correct safe level under the 25M index budget', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            // Relative to the page URL so it resolves under any checkout base path
            const mod = await import('./src/rendering/renderers/DEMTileRenderer.js');
            const D = mod.DEMTileRenderer;
            return {
                cap: D.MAX_SAFE_INDEX_COUNT,
                level5: D.getTessellationIndexCount(5),
                level6: D.getTessellationIndexCount(6),
                level7: D.getTessellationIndexCount(7),
                safeMax: D.getMaxSafeTessellationLevel(),
            };
        });
        // 25M budget; levels 1-6 fit (12.5M for level 6), level 7 = 50M
        expect(result.cap).toBe(25_000_000);
        expect(result.level5).toBeLessThanOrEqual(result.cap);
        expect(result.level6).toBeLessThanOrEqual(result.cap);
        expect(result.level7).toBeGreaterThan(result.cap);
        expect(result.safeMax).toBe(6);
    });

    test('setSphereTessellation success returns true and commits new geometry', async ({ prismPage: page }) => {
        await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });
        const result = await page.evaluate(() => {
            const r = APP.terrainDem();
            const before = r._sphereTessellation;
            // Pick a level different from current (init default is 3)
            const target = before === 5 ? 4 : 5;
            const ok = r.setSphereTessellation(target);
            return {
                returnedTrue: ok === true,
                tessFlag: r._sphereTessellation,
                target,
            };
        });
        expect(result.returnedTrue).toBe(true);
        expect(result.tessFlag).toBe(result.target);
    });

    test('setSphereTessellation failure returns false and preserves prior state', async ({ prismPage: page }) => {
        await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });
        const result = await page.evaluate(() => {
            const r = APP.terrainDem();
            // Establish a known starting state
            r.setSphereTessellation(4);
            const pre = {
                tessFlag: r._sphereTessellation,
                indexCount: r.sphereGeometry.index?.count,
            };
            // Stub the per-instance allocation hook to simulate Firefox's JS-OOM
            // when SphereGeometry tries to allocate a multi-GB index buffer at
            // tessellation level 9. The THREE module namespace is frozen, so the
            // renderer exposes _allocSphereGeometry as the testable choke point.
            const orig = r._allocSphereGeometry;
            let allocInvoked = false;
            r._allocSphereGeometry = () => {
                allocInvoked = true;
                throw new RangeError('synthetic out of memory');
            };
            let returned;
            try {
                returned = r.setSphereTessellation(5);
            } finally {
                r._allocSphereGeometry = orig;
            }
            return {
                returnedFalse: returned === false,
                allocInvoked,
                preserved: r._sphereTessellation === pre.tessFlag && r.sphereGeometry.index?.count === pre.indexCount,
            };
        });
        expect(result.returnedFalse).toBe(true);
        expect(result.allocInvoked).toBe(true);
        expect(result.preserved).toBe(true);
    });

    test('the whole sphere shows at level 6 the first time, the menu saying so; a level set before stays', async ({
        prismPage: page,
    }) => {
        await page.waitForFunction(() => !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
        const result = await page.evaluate(() => {
            const r = APP.terrainDem();
            // The whole sphere draws the globe without the GPU atlas (with it, the globe's patch: the plane's mesh,
            // Kaveh 2026-11-15, "A: patch over the box")
            r.setUseAtlas(false);
            const segments = () => r.sphereGeometry.parameters.widthSegments;
            const planar = [r._sphereTessellation, segments()];
            APP.setProjection('spherical');
            const globe = [r._sphereTessellation, segments(), APP.controlPanel.values['Sphere Detail']];
            APP.setProjection('planar');
            // A level set by hand stays when the globe shows again
            r.setSphereTessellation(4);
            APP.setProjection('spherical');
            const kept = [r._sphereTessellation, segments()];
            APP.setProjection('planar');
            r.setUseAtlas(true);
            return { planar, globe, kept };
        });
        // Planar boots keep the light level 3 (256 × 128 segments); the globe 2048 × 1024 (Kaveh 2026-10-24)
        expect(result).toEqual({ planar: [3, 256], globe: [6, 2048, '6'], kept: [4, 512] });
    });

    test('Sphere Detail dropdown labels mark over-budget levels with ⚠', async ({ prismPage: page }) => {
        const labels = await page.evaluate(() => {
            const ctrl = APP.controlPanel.controls.get('Sphere Detail');
            if (!ctrl) return null;
            return Array.from(ctrl.element.options).map((o) => ({
                value: o.value,
                label: o.textContent,
            }));
        });
        expect(labels).not.toBeNull();
        const level6 = labels.find((o) => o.value === '6');
        const level7 = labels.find((o) => o.value === '7');
        const level9 = labels.find((o) => o.value === '9');
        expect(level6.label).not.toMatch(/⚠/);
        expect(level7.label).toMatch(/⚠/);
        expect(level9.label).toMatch(/⚠/);
    });
});
