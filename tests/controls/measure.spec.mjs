/**
 * Test: the scale ruler and the Measure tool at the 3-D view's bottom right (Kaveh 2026-11-27: "a progressive small
 * 3-steps ruler at the bottom-right of both projection views ... the value should always correspond to the area
 * directly beneath the ruler. Next the ruler, add a "measure" button ... Escape, should erase the placed vertices and
 * the segment between them"; his choices "Map distance", "On the ground", "Stays, next click restarts"). The ruler, on
 * both projections, reads the great-circle distance between the ground under its two ends, a 1-2-5 length, its labels
 * apart; closer in, a shorter length. Measure: a click places a vertex on the ground, the second follows the pointer
 * with its distance beside it, a second click fixes it (the great-circle distance between the two), the path drawn on
 * the ground; a click after starts again; a drag turns the view and places nothing; Escape erases, Escape again turns
 * it off.
 */
/* global G */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(180000);

/** In the page (window.G): the plane's view, the camera's pose, frames, the ruler as shown */
const HELPERS = () => {
    const vm = APP.viewportManager;
    window.G = {
        frames(n = 3) {
            return new Promise((done) => {
                const step = () => (--n <= 0 ? done() : requestAnimationFrame(step));
                requestAnimationFrame(step);
            });
        },
        view(lonMin, lonMax, latMin, latMax) {
            vm.setViewportFromGeo(lonMin, lonMax, latMin, latMax);
            vm.recreateTexture?.();
            vm.onViewportChanged?.();
        },
        pose(position, target) {
            const c = APP.controls;
            c.target.set(...target);
            c.object.position.set(...position);
            c.object.up.set(0, 1, 0);
            c.object.lookAt(c.target);
            c.syncFromCamera?.();
            c.update();
            APP.syncCamera();
        },
        /** Until the terrain's quadtree has shown every tile it wants (its heights then stand) */
        async settle(timeout = 60000) {
            const t0 = performance.now();
            while (performance.now() - t0 < timeout) {
                await new Promise((done) => setTimeout(done, 300));
                const q = APP.terrainDem()._globeQuadtree;
                if (!q?._active) continue;
                const c = q.coverage();
                if (c.inFlight === 0 && c.queued === 0 && !q._pagesDirty && !q._commitTimer && c.withData === c.nodes) {
                    if (c.nodes > 0) return true;
                }
            }
            return false;
        },
        /** The ruler as shown, and as its arithmetic reads the ground under its ends now */
        async ruler() {
            await new Promise((done) => setTimeout(done, 500));
            await G.frames(4);
            const { greatCircleMetres, rulerFor, RULER_MAX_PX } = await import('./src/app/Measure.js');
            const el = document.querySelector('.scale-ruler');
            const inner = el.querySelector('.scale-inner').getBoundingClientRect();
            const bar = el.querySelector('.scale-bar').getBoundingClientRect();
            const spans = [...el.querySelectorAll('.scale-label')].map((s) => s.getBoundingClientRect());
            const y = bar.top + bar.height / 2;
            const left = APP.measure.groundUnder(inner.right - RULER_MAX_PX, y, true);
            const right = APP.measure.groundUnder(inner.right, y, true);
            const expected = left && right ? rulerFor(greatCircleMetres(left, right)) : null;
            return {
                shown: !el.classList.contains('scale-ruler-none'),
                labels: [...el.querySelectorAll('.scale-label')].map((s) => s.textContent),
                width: inner.width,
                expected,
                apart: spans[0].right <= spans[1].left && spans[1].right <= spans[2].left,
                corner: { right: inner.right, bottom: bar.bottom },
            };
        },
    };
};

test.describe('Scale ruler and Measure', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await page.evaluate(HELPERS);
        await page.waitForFunction(() => !!APP.measure && !!APP.terrainDem?.()?._tileAtlas, null, { timeout: 60000 });
    });

    test.afterEach(async ({ prismPage: page }) => {
        await page.evaluate(() => {
            APP.measure.toggle(false);
            APP.setProjection('planar');
        });
    });

    test('the ruler at the corner reads the ground beneath it, both projections: a 1-2-5 length, its labels apart; closer in, shorter', async ({
        prismPage: page,
    }) => {
        const r = await page.evaluate(async () => {
            // The plane's smallest view over the Ligurian Sea, looked at from above and a little south
            G.view(7, 11, 41.5, 45.5);
            G.pose([0, 1.2, 1.0], [0, 0, 0]);
            const far = await G.ruler();
            G.pose([0, 0.3, 0.25], [0, 0, 0]);
            const near = await G.ruler();
            APP.setProjection('spherical', { user: true });
            await new Promise((done) => setTimeout(done, 1500));
            const globe = await G.ruler();
            const rect = APP.renderer.domElement.getBoundingClientRect();
            return { far, near, globe, canvas: { right: rect.right, bottom: rect.bottom } };
        });
        for (const s of [r.far, r.near, r.globe]) {
            expect(s.shown).toBe(true);
            expect(s.expected).not.toBeNull();
            // What it shows is what the ground under its ends gives
            expect(s.labels).toEqual(s.expected.labels);
            expect(Math.abs(s.width - Math.round(s.expected.width))).toBeLessThanOrEqual(1);
            expect(s.apart).toBe(true);
            // At the view's bottom right
            expect(r.canvas.right - s.corner.right).toBeLessThan(260);
            expect(r.canvas.bottom - s.corner.bottom).toBeLessThan(40);
        }
        // Closer, a shorter length
        expect(r.near.expected.total).toBeLessThan(r.far.expected.total);
    });

    test('Measure: a click on the ground, the second vertex follows the pointer with its distance, a second click fixes it on the ground; a click after starts again; a drag places nothing; Escape erases, again turns it off', async ({
        prismPage: page,
    }) => {
        await page.evaluate(async () => {
            G.view(7, 11, 41.5, 45.5);
            G.pose([0, 1.4, 0.0001], [0, 0, 0]);
            await G.settle();
        });
        await page.evaluate(() => G.frames(4));
        const box = await page.evaluate(() => {
            const r = APP.renderer.domElement.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height };
        });
        const at = (fx, fy) => [box.x + box.w * fx, box.y + box.h * fy];
        await page.click('.nav-measure-btn');
        const on = await page.evaluate(() => ({
            active: APP.measure.state.active,
            button: document.querySelector('.nav-measure-btn').classList.contains('active'),
        }));
        // First vertex
        await page.mouse.move(...at(0.4, 0.45));
        await page.mouse.click(...at(0.4, 0.45));
        // The second following the pointer
        await page.mouse.move(...at(0.55, 0.5), { steps: 4 });
        await page.evaluate(() => G.frames(3));
        const moving = await page.evaluate(async () => {
            const { greatCircleMetres, formatDistance } = await import('./src/app/Measure.js');
            const s = APP.measure.state;
            const el = document.querySelector('.measure-label');
            return {
                fixed: s.fixed,
                text: s.text,
                expected: s.a && s.b ? formatDistance(greatCircleMetres(s.a, s.b)) : null,
                shown: el.style.display === 'block',
                labelAt: [parseFloat(el.style.left), parseFloat(el.style.top)],
            };
        });
        // Fixed
        await page.mouse.click(...at(0.6, 0.55));
        await page.evaluate(() => G.frames(4));
        const fixed = await page.evaluate(async () => {
            const { greatCircleMetres, formatDistance } = await import('./src/app/Measure.js');
            const s = APP.measure.state;
            const path = APP.scene.getObjectByName('measure-path');
            const root = APP.scene.getObjectByName('measure');
            // The path's ends on the ground under the two vertices: the drawn terrain there
            const g = await import('./src/app/CameraGround.js');
            const ground = g.drawnGround(APP);
            const pos = path.geometry.attributes.instanceStart.data.array;
            const n = path.geometry.instanceCount;
            const start = [pos[0], pos[1], pos[2]];
            const end = [pos[(n - 1) * 6 + 3], pos[(n - 1) * 6 + 4], pos[(n - 1) * 6 + 5]];
            const placeStart = g.placeOf(ground, ...start);
            return {
                fixed: s.fixed,
                text: s.text,
                expected: formatDistance(greatCircleMetres(s.a, s.b)),
                shown: root.visible && path.visible,
                segments: n,
                startOnA: Math.hypot(placeStart.lon - s.a.lon, placeStart.lat - s.a.lat),
                startOnGround: Math.abs(start[1] - g.planeGroundY(ground, start[0], start[2])),
                endOnGround: Math.abs(end[1] - g.planeGroundY(ground, end[0], end[2])),
            };
        });
        // A drag turns the view, places nothing
        const before = await page.evaluate(() => APP.userCamera.position.toArray());
        await page.mouse.move(...at(0.3, 0.3));
        await page.mouse.down();
        await page.mouse.move(...at(0.45, 0.35), { steps: 6 });
        await page.mouse.up();
        const dragged = await page.evaluate((b) => {
            const s = APP.measure.state;
            return { fixed: s.fixed, kept: !!s.a, moved: APP.userCamera.position.toArray().some((v, i) => v !== b[i]) };
        }, before);
        // A click after starts a new measure
        await page.mouse.click(...at(0.5, 0.5));
        const again = await page.evaluate(() => ({ fixed: APP.measure.state.fixed, a: APP.measure.state.a }));
        // Escape erases; again, Measure off
        await page.keyboard.press('Escape');
        const erased = await page.evaluate(() => ({
            ...APP.measure.state,
            visible: APP.scene.getObjectByName('measure')?.visible,
            label: document.querySelector('.measure-label').style.display,
        }));
        await page.keyboard.press('Escape');
        const off = await page.evaluate(() => ({
            active: APP.measure.state.active,
            button: document.querySelector('.nav-measure-btn').classList.contains('active'),
        }));

        expect(on).toEqual({ active: true, button: true });
        expect(moving.fixed).toBe(false);
        expect(moving.text).toBe(moving.expected);
        expect(moving.text).toMatch(/km$/);
        expect(moving.shown).toBe(true);
        expect(fixed.fixed).toBe(true);
        expect(fixed.text).toBe(fixed.expected);
        expect(fixed.shown).toBe(true);
        expect(fixed.segments).toBeGreaterThan(0);
        expect(fixed.startOnA).toBeLessThan(1e-6);
        // (its points kept in single precision)
        expect(fixed.startOnGround).toBeLessThan(1e-6);
        expect(fixed.endOnGround).toBeLessThan(1e-6);
        expect(dragged).toEqual({ fixed: true, kept: true, moved: true });
        expect(again.fixed).toBe(false);
        expect(again.a).not.toBeNull();
        expect(erased).toMatchObject({ active: true, a: null, b: null, visible: false, label: 'none' });
        expect(off).toEqual({ active: false, button: false });
    });

    test('Measure on the globe: two clicks on the ground, their great-circle distance', async ({ prismPage: page }) => {
        await page.evaluate(async () => {
            APP.setProjection('spherical', { user: true });
            await new Promise((done) => setTimeout(done, 1500));
            const g = APP.viewportManager.globe;
            g.setCentre(10, 43);
            APP.syncCamera();
            G.pose([0, 0, 1.25], [0, 0, 0]);
        });
        await page.evaluate(() => G.frames(4));
        const box = await page.evaluate(() => {
            const r = APP.renderer.domElement.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height };
        });
        await page.click('.nav-measure-btn');
        await page.mouse.click(box.x + box.w * 0.45, box.y + box.h * 0.5);
        await page.mouse.move(box.x + box.w * 0.55, box.y + box.h * 0.45, { steps: 3 });
        await page.mouse.click(box.x + box.w * 0.55, box.y + box.h * 0.45);
        await page.evaluate(() => G.frames(4));
        const r = await page.evaluate(async () => {
            const { greatCircleMetres, formatDistance } = await import('./src/app/Measure.js');
            const s = APP.measure.state;
            const path = APP.scene.getObjectByName('measure-path');
            return {
                fixed: s.fixed,
                text: s.text,
                expected: s.a && s.b ? formatDistance(greatCircleMetres(s.a, s.b)) : null,
                a: s.a,
                b: s.b,
                segments: path?.geometry.instanceCount ?? 0,
            };
        });
        expect(r.fixed).toBe(true);
        expect(r.text).toBe(r.expected);
        expect(r.segments).toBeGreaterThan(0);
        // Both near the globe's centre (10°E 43°N), to its west and east
        expect(Math.abs(r.a.lat - 43)).toBeLessThan(15);
        expect(r.a.lon).toBeLessThan(r.b.lon);
    });
});
