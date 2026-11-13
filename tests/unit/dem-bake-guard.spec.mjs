/**
 * The height bake's guard (DEMTileRenderer._bakeMeshHeights): its target, two float outputs, is checked once when
 * made. A GPU that refuses it would draw nothing into it and leave the terrain flat without a word; refused, the
 * bake is dropped for good and the atlas shader keeps reading the heights each frame. Accepted, the bake runs.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const IMPORT_MAP = JSON.stringify({ imports: { three: `${APP_BASE}/libs/three.js-master/build/three.module.min.js` } });
const COMPLETE = 0x8cd5;
const UNSUPPORTED = 0x8cdd;

test.beforeEach(async ({ page }) => {
    // Three.js by name, as the app's import map gives it
    await page.route('**/tests/unit/harness.html', async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
            '</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`
        );
        await route.fulfill({ body, headers: response.headers() });
    });
    await page.goto(`${APP_BASE}/tests/unit/harness.html`);
    await page.evaluate(
        async ({ base }) => {
            const { DEMTileRenderer } = await import(`${base}/src/rendering/renderers/DEMTileRenderer.js`);
            /** A renderer stand-in whose GPU answers `status` for the bake's target; what it was asked */
            window.standIn = (status) => {
                const log = { checks: 0, renders: 0, bound: [] };
                const gl = {
                    FRAMEBUFFER: 0x8d40,
                    FRAMEBUFFER_COMPLETE: 0x8cd5,
                    checkFramebufferStatus: () => {
                        log.checks++;
                        return status;
                    },
                };
                let current = null;
                const webgl = {
                    extensions: { has: (name) => name === 'EXT_color_buffer_float' },
                    getContext: () => gl,
                    getRenderTarget: () => current,
                    setRenderTarget: (target) => {
                        current = target;
                        log.bound.push(target ? 'bake' : 'canvas');
                    },
                    render: () => log.renders++,
                };
                const value = (v) => ({ value: v });
                const atlasMaterial = {
                    uniforms: {
                        useBake: value(0),
                        bakedHeights: value(null),
                        bakedDown: value(null),
                        bakeGrid: value(0),
                    },
                };
                const dem = {
                    _bakeHeights: true,
                    _webgl: webgl,
                    _meshGrid: 8,
                    _atlasMaterial: atlasMaterial,
                    planeMaterial: atlasMaterial,
                    _disposeBake: DEMTileRenderer.prototype._disposeBake,
                    bake() {
                        DEMTileRenderer.prototype._bakeMeshHeights.call(this);
                        return {
                            ...log,
                            bound: [...log.bound],
                            useBake: atlasMaterial.uniforms.useBake.value,
                            baked: !!this._bake,
                            refused: this._bakeRefused ?? null,
                        };
                    },
                };
                return dem;
            };
        },
        { base: APP_BASE }
    );
});

test('a target the GPU takes: checked once, then baked at every commit', async ({ page }) => {
    const r = await page.evaluate((status) => {
        const dem = window.standIn(status);
        return [dem.bake(), dem.bake()];
    }, COMPLETE);
    expect(r[0]).toEqual({
        checks: 1,
        renders: 1,
        bound: ['bake', 'canvas', 'bake', 'canvas'],
        useBake: 1,
        baked: true,
        refused: null,
    });
    // The next commit bakes again on the same target, unchecked
    expect(r[1]).toMatchObject({ checks: 1, renders: 2, useBake: 1, baked: true, refused: null });
});

test('a target the GPU refuses: no bake, the heights read per frame, never asked again', async ({ page }) => {
    const r = await page.evaluate((status) => {
        const dem = window.standIn(status);
        return [dem.bake(), dem.bake()];
    }, UNSUPPORTED);
    // Back on the canvas, nothing drawn into the refused target
    expect(r[0]).toEqual({
        checks: 1,
        renders: 0,
        bound: ['bake', 'canvas'],
        useBake: 0,
        baked: false,
        refused: UNSUPPORTED,
    });
    expect(r[1]).toEqual(r[0]);
});
