/**
 * Hover through the layers (K09): the dispatcher asks every layer whose type
 * declares hover, by priority (lower first); the layers of one priority
 * answer together — the nearest screen pick, else the nearest raycast hit
 * among all their targets — whatever order the layers were made in. Only the
 * layer whose answer is shown is told so (P4-15b: it reports its item).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__tooltip-harness.html`;
const IMPORTS = { three: '../../libs/three.js-master/build/three.module.min.js' };

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body:
                `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>` +
                '<canvas id="c" width="200" height="200" style="position:absolute;left:0;top:0;width:200px;height:200px"></canvas>' +
                '<div id="prism-tooltip" style="display:none;position:fixed"></div>',
        })
    );
    await page.goto(HARNESS_URL);
});

test('layers answer by priority; one priority answers with its nearest hit', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { TooltipDispatcher } = await import('../../src/ui/TooltipDispatcher.js');
        const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
        camera.position.set(0, 0, 10);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        // Two quads under the centre of the view, one nearer the camera
        const quad = (z) => {
            const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
            m.position.z = z;
            m.updateMatrixWorld();
            return m;
        };
        const near = quad(2);
        const far = quad(-2);
        const hoverLayer = (name, targets, pick = null) => ({
            hoverTargets: () => targets,
            hoverInfo: () => name,
            hoverEnd() {},
            ...(pick && { hoverPick: () => pick }),
        });
        const layers = [];
        const app = {
            renderer: { domElement: document.getElementById('c') },
            camera,
            layers: {
                *declaring(capability) {
                    if (capability === 'hover') for (const l of layers) yield [l.id, l.layer, { priority: l.priority }];
                },
            },
        };
        const d = new TooltipDispatcher(app, 'prism-tooltip');
        const centre = { clientX: 100, clientY: 100 };
        const answer = () => d._raycastProviders(centre).html;
        const out = {};

        // Same priority, the far one made first: the nearer answers
        layers.push({ id: 'far', priority: 16, layer: hoverLayer('far', [far]) });
        layers.push({ id: 'near', priority: 16, layer: hoverLayer('near', [near]) });
        out.nearest = answer();
        // A lower priority answers first, even made last and farther
        layers.push({ id: 'stations', priority: 15, layer: hoverLayer('stations', [quad(-5)]) });
        out.priority = answer();
        // Screen picks before raycasts, the nearest pick wins
        layers.length = 0;
        layers.push({ id: 'lines', priority: 16, layer: hoverLayer('lines', [near]) });
        layers.push({ id: 'p5', priority: 16, layer: hoverLayer('p5', [], { html: 'p5', distance: 5 }) });
        layers.push({ id: 'p2', priority: 16, layer: hoverLayer('p2', [], { html: 'p2', distance: 2 }) });
        out.pick = answer();
        // Nothing under the pointer
        layers.length = 0;
        layers.push({ id: 'off', priority: 10, layer: hoverLayer('off', []) });
        out.none = answer();
        return out;
    });
    expect(r).toEqual({ nearest: 'near', priority: 'stations', pick: 'p2', none: null });
});

test('only the layer whose answer is shown is told so, at each move', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { TooltipDispatcher } = await import('../../src/ui/TooltipDispatcher.js');
        const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
        camera.position.set(0, 0, 10);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        const told = [];
        // Two layers of one priority answering screen picks, the second nearer
        const pickLayer = (name, distance) => ({
            hoverTargets: () => [],
            hoverInfo: () => null,
            hoverPick: () => ({ html: name, distance }),
            hoverShown: () => told.push(`shown ${name}`),
            hoverEnd: () => told.push(`end ${name}`),
        });
        const layers = [
            { id: 'p5', priority: 16, layer: pickLayer('p5', 5) },
            { id: 'p2', priority: 16, layer: pickLayer('p2', 2) },
        ];
        const canvas = document.getElementById('c');
        const app = {
            renderer: { domElement: canvas },
            camera,
            layers: {
                *declaring(capability) {
                    if (capability === 'hover') for (const l of layers) yield [l.id, l.layer, { priority: l.priority }];
                },
            },
        };
        new TooltipDispatcher(app, 'prism-tooltip');
        const move = () => canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 100 }));
        move();
        const first = told.splice(0);
        // Past the 50 ms throttle, the nearer layer gone: the other's answer is shown
        await new Promise((resolve) => setTimeout(resolve, 80));
        layers.pop();
        move();
        return { first, second: told.splice(0) };
    });
    expect(r.first).toEqual(['shown p2']);
    expect(r.second).toEqual(['end p2', 'shown p5']);
});
