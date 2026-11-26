/**
 * The scene's materials not drawn yet, compiled while the page rests (src/app/ShaderWarmup.js; Kaveh 2026-11-22,
 * "Fix the four new issues": the full page's first switch to the globe stood 1.66 s on four of them). Only materials
 * without a program are counted and compiled; drawn afterwards they need none; the page must rest first and the
 * scene is looked over at most every WARMUP_CHECK_MS; a context restored after a loss counts them all again.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__shader-warmup-harness.html`;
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

test('materials without a program compiled in the background, once the page rests, at most every check; drawn after, none compiled; a restored context counts them again', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { createShaderWarmup, WARMUP_CHECK_MS, WARMUP_REST_MS } = await import('../../src/app/ShaderWarmup.js');
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas') });
        renderer.setSize(64, 64, false);
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 10);
        camera.position.z = 3;
        const box = new THREE.BoxGeometry(1, 1, 1);
        // Drawn: compiled by its first render
        scene.add(new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: 0xff0000 })));
        // Hidden (the globe's on the plane): a shader of its own, points in a hidden group
        const own = new THREE.Mesh(
            box,
            new THREE.ShaderMaterial({
                vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
                fragmentShader: 'void main() { gl_FragColor = vec4(0.2, 0.6, 1.0, 1.0); }',
            })
        );
        own.visible = false;
        scene.add(own);
        const group = new THREE.Group();
        group.visible = false;
        group.add(new THREE.Points(box, new THREE.PointsMaterial({ size: 3 })));
        scene.add(group);
        renderer.render(scene, camera);
        const app = { renderer, scene, camera };
        const warmup = createShaderWarmup(app);
        const out = { check: WARMUP_CHECK_MS, rest: WARMUP_REST_MS };
        out.pending = warmup.pending();
        const programs = renderer.info.programs.length;
        out.ran = await warmup.run();
        out.after = { pending: warmup.pending(), added: renderer.info.programs.length - programs };
        // Shown and drawn now: nothing compiled at the draw
        own.visible = true;
        group.visible = true;
        const before = renderer.info.programs.length;
        renderer.render(scene, camera);
        out.drawnAdded = renderer.info.programs.length - before;
        // A new hidden material: not while the page is in use, then once it rests
        const late = new THREE.Mesh(box, new THREE.MeshNormalMaterial());
        late.visible = false;
        scene.add(late);
        const t = 100000;
        warmup.tick(t, WARMUP_REST_MS - 1);
        await sleep(50);
        out.busy = warmup.pending();
        warmup.tick(t, WARMUP_REST_MS);
        await sleep(300);
        out.rested = warmup.pending();
        // Looked over at most every WARMUP_CHECK_MS
        const later = new THREE.Mesh(box, new THREE.MeshLambertMaterial());
        later.visible = false;
        scene.add(later);
        warmup.tick(t + WARMUP_CHECK_MS - 1, 10000);
        await sleep(50);
        out.tooSoon = warmup.pending();
        warmup.tick(t + WARMUP_CHECK_MS, 10000);
        await sleep(300);
        out.checked = warmup.pending();
        // A context lost and restored: every material without a program again
        const ext = renderer.getContext().getExtension('WEBGL_lose_context');
        const restored = new Promise((done) =>
            renderer.domElement.addEventListener('webglcontextrestored', done, { once: true })
        );
        ext.loseContext();
        await sleep(100);
        ext.restoreContext();
        await restored;
        out.restored = warmup.pending();
        out.recompiled = await warmup.run();
        out.finally = warmup.pending();
        renderer.dispose();
        return out;
    });
    expect(r).toMatchObject({ check: 2000, rest: 500 });
    // The shader of its own and the points: two programs, compiled ahead
    expect(r.pending).toBe(2);
    expect(r.ran).toBe(2);
    expect(r.after).toEqual({ pending: 0, added: 2 });
    expect(r.drawnAdded).toBe(0);
    expect(r.busy).toBe(1);
    expect(r.rested).toBe(0);
    expect(r.tooSoon).toBe(1);
    expect(r.checked).toBe(0);
    // Every mesh's material: the red box, the shader, the points, the late two
    expect(r.restored).toBe(5);
    expect(r.recompiled).toBe(5);
    expect(r.finally).toBe(0);
});

test('a material disposed while it compiles is dropped (an example opened meanwhile): no error, the warmup ends and runs again; a context lost meanwhile ends it', async ({
    page,
}) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { createShaderWarmup } = await import('../../src/app/ShaderWarmup.js');
        const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
        const within = (promise, ms) => Promise.race([promise, sleep(ms).then(() => 'stuck')]);
        const renderer = new THREE.WebGLRenderer({ canvas: document.createElement('canvas') });
        renderer.setSize(64, 64, false);
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 10);
        const box = new THREE.BoxGeometry(1, 1, 1);
        // A program of its own each
        const shader = (n) =>
            new THREE.ShaderMaterial({
                vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
                fragmentShader: `void main() { gl_FragColor = vec4(${n}.0 / 8.0, 0.5, 1.0, 1.0); }`,
            });
        const warmup = createShaderWarmup({ renderer, scene, camera });
        const out = {};
        const gone = new THREE.Mesh(box, shader(1));
        scene.add(gone, new THREE.Mesh(box, shader(2)));
        const run = warmup.run();
        scene.remove(gone);
        gone.material.dispose();
        out.ran = await within(run, 5000);
        out.pending = warmup.pending();
        // Not stuck: the next material compiled by the next run
        scene.add(new THREE.Mesh(box, shader(3)));
        out.next = await within(warmup.run(), 5000);
        // A context lost while it waits: the wait ends, nothing counted
        scene.add(new THREE.Mesh(box, shader(4)));
        const lost = warmup.run();
        renderer.getContext().getExtension('WEBGL_lose_context').loseContext();
        out.lost = await within(lost, 5000);
        renderer.dispose();
        return out;
    });
    expect(r).toEqual({ ran: 2, pending: 0, next: 1, lost: 0 });
    expect(errors).toEqual([]);
});
