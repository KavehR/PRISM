/**
 * The overview coastlines (src/rendering/renderers/CoastlineRenderer.js) make their planar lines only while they can
 * show, once a view (Kaveh 2026-11-22, "Fix the issues you found": hidden, they were made again on every frame of a
 * pan, twice: the viewport, then the scale, about 45 % of the pan's CPU). Shown on the plane: one rebuild a view
 * change, its viewport and scale together (a zoom too), none for the same view; hidden or on the globe: none, then one
 * for the view of the moment once they show again.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__coastline-renderer-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('planar lines made once a view while shown on the plane; none while hidden or on the globe, then the view of the moment', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { CoastlineRenderer, CoastlineRendererEvents } =
            await import('../../src/rendering/renderers/CoastlineRenderer.js');
        const { eventBus } = await import('../../src/utils/EventBus.js');
        // A few coastlines round the Mediterranean (MultiLineStrings of [lon, lat])
        const data = [
            [
                [
                    [0, 36],
                    [10, 37],
                    [20, 35],
                    [30, 36],
                ],
            ],
            [
                [
                    [5, 43],
                    [12, 44],
                    [18, 42],
                ],
            ],
        ];
        const r = new CoastlineRenderer(new THREE.Scene(), { projection: 'planar' });
        r.setData(data);
        r.init(new THREE.PerspectiveCamera());
        let made = 0;
        const off = eventBus.on(CoastlineRendererEvents.REGENERATED, (e) => {
            if (e.mode === 'planar') made++;
        });
        const count = (fn) => {
            made = 0;
            fn();
            return made;
        };
        const view = (west, scale = 2) => r.setView(west, west + 40, 25, 45, scale, scale / 2);
        const out = {};
        out.first = count(() => view(0));
        // A pan frame, the same view again, a zoom frame
        out.pan = count(() => view(0.5));
        out.same = count(() => view(0.5));
        out.zoom = count(() => view(0.5, 2.2));
        // The two setters a layer may still call (setViewport, then setMeshScale with the same scale): one
        out.twoSetters = count(() => {
            r.setViewport(1, 41, 25, 45);
            r.setMeshScale(2.2, 1.1);
        });
        // Hidden: thirty pan frames make nothing; shown again, one for the view of the moment
        r.setVisible(false);
        out.hiddenPans = count(() => {
            for (let i = 1; i <= 30; i++) view(1 + i / 10, 2.2);
        });
        out.shown = count(() => r.setVisible(true));
        out.shownView = { ...r.cachedPlanarViewport };
        // On the globe: none; back on the plane, one
        r.setProjection('spherical');
        out.globePans = count(() => {
            for (let i = 1; i <= 10; i++) view(5 + i / 10, 2.2);
        });
        out.back = count(() => r.setProjection('planar'));
        out.backView = { ...r.cachedPlanarViewport };
        out.lines = r.groupPlanar.children.length;
        off?.();
        r.dispose();
        return out;
    });
    expect(r.first).toBe(1);
    expect(r.pan).toBe(1);
    expect(r.same).toBe(0);
    expect(r.zoom).toBe(1);
    expect(r.twoSetters).toBe(1);
    expect(r.hiddenPans).toBe(0);
    expect(r.shown).toBe(1);
    expect(r.shownView).toEqual({ lonMin: 4, lonMax: 44, latMin: 25, latMax: 45, scaleX: 2.2, scaleZ: 1.1 });
    expect(r.globePans).toBe(0);
    expect(r.back).toBe(1);
    expect(r.backView).toEqual({ lonMin: 6, lonMax: 46, latMin: 25, latMax: 45, scaleX: 2.2, scaleZ: 1.1 });
    expect(r.lines).toBeGreaterThan(0);
});
