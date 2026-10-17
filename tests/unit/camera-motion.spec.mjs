/**
 * The camera's animated moves (src/app/CameraMotion.js, step 5 piece 1): a
 * move eases to its pose with the user's orbit off and gives it back at the
 * end; a named view keeps the orbit target and distance, only the
 * perspective view orbits, and an orthographic camera keeps its apparent
 * size. The switch to the orthographic camera and back keeps it too (piece 2).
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
        Object.assign(app, { isOrthographic: true, orthoCamera: new window.T.THREE.OrthographicCamera() });
        motion.switchView('persp');
        await settle(motion);
        const dist = app.camera.position.distanceTo(app.controls.target);
        const frustum = app.orthoCamera.top - app.orthoCamera.bottom;
        return { VIEWS, top, views, rotate: app.controls.enableRotate, frustum, dist };
    });
    expect(r.VIEWS).toEqual(['persp', 'top', 'bottom', 'front', 'rear', 'left', 'right']);
    expect(r.top).toEqual({ position: [1, 7, 3], up: [0, 0, -1], rotate: false, current: 'top' });
    expect(r.views).toEqual(['top', 'persp']);
    expect(r.rotate).toBe(true);
    expect(r.dist).toBeCloseTo(5, 6);
    expect(r.frustum).toBeCloseTo(2 * 5 * Math.tan((25 * Math.PI) / 180), 6);
});

test('the orthographic camera shows what the perspective one did, and back with its zoom', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { THREE } = window.T;
        const { createCameraMotion } = await import('../../src/app/CameraMotion.js');
        const app = window.T.app();
        app.perspCamera.aspect = 2;
        app.orthoCamera = new THREE.OrthographicCamera();
        const motion = createCameraMotion(app);
        motion.setOrthographic(true);
        const ortho = app.orthoCamera;
        const on = {
            isOrtho: app.camera === ortho,
            flag: app.isOrthographic,
            driven: app.controls.object === ortho,
            position: ortho.position.toArray(),
            height: ortho.top - ortho.bottom,
            width: ortho.right - ortho.left,
            zoom: ortho.zoom,
        };
        // Zoomed in twice by the orbit: the perspective camera comes back at half the distance
        ortho.zoom = 2;
        motion.setOrthographic(false);
        return {
            on,
            off: {
                isPersp: app.camera === app.perspCamera,
                flag: app.isOrthographic,
                driven: app.controls.object === app.perspCamera,
                position: app.perspCamera.position.toArray(),
            },
        };
    });
    const height = 2 * 10 * Math.tan((25 * Math.PI) / 180);
    expect(r.on).toMatchObject({ isOrtho: true, flag: true, driven: true, position: [0, 0, 10], zoom: 1 });
    expect(r.on.height).toBeCloseTo(height, 6);
    expect(r.on.width).toBeCloseTo(2 * height, 6);
    expect(r.off).toMatchObject({ isPersp: true, flag: false, driven: true });
    expect(r.off.position[2]).toBeCloseTo(5, 6);
    expect(Math.abs(r.off.position[0]) + Math.abs(r.off.position[1])).toBeLessThan(1e-9);
});
