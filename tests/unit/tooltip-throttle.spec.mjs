/**
 * Hover tooltips handle one pointer move per 50 ms, and the last move
 * skipped when the window ends: a pointer that comes to rest on an item gets
 * its tooltip however fast it got there (fast renders send the moves close
 * together); leaving the view drops the skipped move.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__tooltip-throttle-harness.html`;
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

test('a pointer coming to rest on an item gets its tooltip, however fast it got there', async ({ page }) => {
    const shown = await page.evaluate(async () => {
        const THREE = await import('three');
        const { TooltipDispatcher } = await import('../../src/ui/TooltipDispatcher.js');
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'position: fixed; left: 0; top: 0; width: 400px; height: 300px';
        const tip = Object.assign(document.createElement('div'), { id: 'probe-tooltip' });
        tip.style.display = 'none';
        document.body.append(canvas, tip);
        const dispatcher = new TooltipDispatcher(
            { renderer: { domElement: canvas }, camera: new THREE.PerspectiveCamera() },
            'probe-tooltip'
        );
        // An item over the right half of the view
        dispatcher.register({
            id: 'probe',
            priority: 10,
            isActive: () => true,
            getTargets: () => [],
            onHit: () => null,
            onMiss() {},
            onScreenPick: (e) => (e.clientX >= 200 ? 'item' : null),
        });
        const move = (x, y) => canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y }));
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const visible = () => tip.style.display !== 'none';
        const seen = [];
        // Off the item, then onto it within the same 50 ms
        move(50, 50);
        move(300, 150);
        seen.push(visible());
        await wait(120);
        seen.push(visible());
        // Back off it; then onto it and out of the view within 50 ms
        move(50, 50);
        await wait(120);
        move(60, 60);
        move(300, 150);
        canvas.dispatchEvent(new MouseEvent('mouseleave'));
        await wait(120);
        seen.push(visible());
        return seen;
    });
    // Not yet, then shown once the window ends; a pointer gone shows nothing
    expect(shown).toEqual([false, true, false]);
});
