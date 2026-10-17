/**
 * The camera's animated moves (src/app/CameraMotion.js, step 5 piece 1): a
 * move eases to its pose with the user's orbit off and gives it back at the
 * end; a named view keeps the orbit target and distance, only the
 * perspective view orbits, and an orthographic camera keeps its apparent size.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__camera-motion-harness.html`;
const IMPORTS = { three: '../../libs/three.js-master/build/three.module.min.js' };

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    // window.T.app(): a camera at (0, 0, 10) orbiting the origin
    await page.evaluate(async () => {
        const THREE = await import('three');
        window.T = {
            THREE,
            app() {
                const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
                camera.position.set(0, 0, 10);
                const controls = {
                    target: new THREE.Vector3(),
                    enabled: true,
                    enableRotate: true,
                    updates: 0,
                    update() {
                        this.updates++;
                    },
                };
                return { camera, controls, perspCamera: camera };
            },
            // Ticks until the move ends (or 2 s)
            async settle(motion) {
                const end = performance.now() + 2000;
                while (motion.busy && performance.now() < end) {
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                    motion.tick();
                }
            },
        };
    });
});

test('a move eases to its pose with the orbit off, then gives the orbit back', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { THREE, settle } = window.T;
        const { createCameraMotion } = await import('../../src/app/CameraMotion.js');
        const app = window.T.app();
        const motion = createCameraMotion(app);
        let completed = 0;
        motion.animateTo({
            position: new THREE.Vector3(10, 0, 0),
            target: new THREE.Vector3(1, 0, 0),
            duration: 150,
            enableRotate: false,
            onComplete: () => completed++,
        });
        const during = { busy: motion.busy, enabled: app.controls.enabled };
        await new Promise((resolve) => setTimeout(resolve, 60));
        motion.tick();
        const midway = app.camera.position.x;
        await settle(motion);
        return {
            during,
            midway,
            end: {
                position: app.camera.position.toArray(),
                target: app.controls.target.toArray(),
                up: app.camera.up.toArray(),
                busy: motion.busy,
                enabled: app.controls.enabled,
                rotate: app.controls.enableRotate,
                updates: app.controls.updates,
                completed,
            },
        };
    });
    expect(r.during).toEqual({ busy: true, enabled: false });
    expect(r.midway).toBeGreaterThan(0);
    expect(r.midway).toBeLessThan(10);
    // The pose exactly; the up vector kept
    expect(r.end).toEqual({
        position: [10, 0, 0],
        target: [1, 0, 0],
        up: [0, 1, 0],
        busy: false,
        enabled: true,
        rotate: false,
        updates: 1,
        completed: 1,
    });
});

test('a named view keeps target and distance; only persp orbits; an orthographic camera keeps its size', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { settle } = window.T;
        const { createCameraMotion, VIEWS } = await import('../../src/app/CameraMotion.js');
        const app = window.T.app();
        app.controls.target.set(1, 2, 3);
        app.camera.position.set(1, 2, 8);
        const views = [];
        const motion = createCameraMotion(app, { viewChanged: (view) => views.push(view) });
        motion.switchView('top');
        await settle(motion);
        const top = {
            position: app.camera.position.toArray(),
            up: app.camera.up.toArray(),
            rotate: app.controls.enableRotate,
            current: app.currentView,
        };
        // Orthographic: the frustum spans what the perspective camera saw at that distance
        const sizes = [];
        Object.assign(app, { isOrthographic: true, updateOrthoCameraFrustum: (size) => sizes.push(size) });
        motion.switchView('persp');
        await settle(motion);
        const dist = app.camera.position.distanceTo(app.controls.target);
        return { VIEWS, top, views, rotate: app.controls.enableRotate, sizes, dist };
    });
    expect(r.VIEWS).toEqual(['persp', 'top', 'bottom', 'front', 'rear', 'left', 'right']);
    expect(r.top).toEqual({ position: [1, 7, 3], up: [0, 0, -1], rotate: false, current: 'top' });
    expect(r.views).toEqual(['top', 'persp']);
    expect(r.rotate).toBe(true);
    expect(r.dist).toBeCloseTo(5, 6);
    expect(r.sizes).toHaveLength(1);
    expect(r.sizes[0]).toBeCloseTo(2 * 5 * Math.tan((25 * Math.PI) / 180), 6);
});
