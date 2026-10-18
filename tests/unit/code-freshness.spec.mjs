/**
 * Browsers re-check PRISM's code on every visit (src/.htaccess): modules,
 * styles and shaders under src/ come with Cache-Control: no-cache, so a page
 * published under programs/, which loads them without version numbers,
 * never runs cached old modules beside new ones after an update.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test('code, styles and shaders under src/ are re-checked on every visit', async ({ request }) => {
    for (const path of ['src/app/Prism.js', 'src/ui/styles/main.css', 'src/rendering/shaders/iho/surface.frag.glsl']) {
        const res = await request.get(`${APP_BASE}/${path}`);
        expect(res.status(), path).toBe(200);
        expect(res.headers()['cache-control'] ?? '', path).toContain('no-cache');
    }
});
