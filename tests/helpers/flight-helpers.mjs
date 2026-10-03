/**
 * Bathymetric Flight test helpers.
 *
 * Feature labels (.uf-text) take pointer events and can sit anywhere on
 * the canvas — at the start pose one lands on its centre — so a blind
 * centre click selects a label instead of reaching the flight input.
 */

const CANVAS = '#canvas-container canvas';

/**
 * Per-test budget for specs that boot the flight page.  Headless Chromium
 * renders WebGL on SwiftShader (CPU), and at the 8192 default mosaic a frame
 * takes seconds, so every Playwright step does too.  3× the 60 s default.
 */
export const FLIGHT_TEST_TIMEOUT = 180_000;

/**
 * A point on the flight canvas, relative to its box, that no overlay covers.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{x:number, y:number}>}
 */
export async function freeCanvasPoint(page) {
    const pt = await page.evaluate((sel) => {
        const canvas = document.querySelector(sel);
        const r = canvas.getBoundingClientRect();
        for (const fy of [0.8, 0.7, 0.9, 0.6, 0.5, 0.4, 0.3, 0.2]) {
            for (const fx of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
                const x = r.width * fx, y = r.height * fy;
                if (document.elementFromPoint(r.left + x, r.top + y) === canvas) return { x, y };
            }
        }
        return null;
    }, CANVAS);
    if (!pt) throw new Error('No flight canvas point free of overlays');
    return pt;
}

/**
 * Click the flight canvas where no overlay intercepts the pointer.  The point
 * is hit-tested above, so the click goes straight to the mouse: locator
 * actionability waits for stable animation frames, which under SwiftShader
 * takes tens of seconds.
 * @param {import('@playwright/test').Page} page
 */
export async function clickCanvas(page) {
    const box = await page.locator(CANVAS).boundingBox();
    const pt = await freeCanvasPoint(page);
    await page.mouse.click(box.x + pt.x, box.y + pt.y);
}
