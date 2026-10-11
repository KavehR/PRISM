/**
 * Deployment profile (H11): data/profile.json names and signs this PRISM —
 * tab title, splash, menu logo, About box — with the official expansion of
 * its name, and gives the spin-off defaults (title, credits, publish folder)
 * and the spin-off About box.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__profile-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
    fflate: '../../node_modules/fflate/esm/browser.js',
    xlsx: '../../node_modules/xlsx/xlsx.mjs',
};

const EXPANSION = 'Platform for Real-Time Interactive Multidisciplinary Scientific Visualization';
const SIGNING = [
    'Developed by Kaveh Rassoulzadegan for CIESM, and dedicated to the memory of his father,',
    'Professor of Microbiology Fereidoun Rassoulzadegan (1944–2026).',
];

test('the app names and signs itself from the profile', async ({ page }) => {
    test.setTimeout(120000);
    const alerts = [];
    page.on('dialog', async (dialog) => {
        alerts.push(dialog.message());
        await dialog.dismiss();
    });
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    // The splash, as soon as it shows
    await page.waitForSelector('.prism-splash-subtitle', { state: 'attached', timeout: 60000 });
    const splash = await page.evaluate(() => ({
        title: document.querySelector('.prism-splash-title')?.textContent,
        subtitle: document.querySelector('.prism-splash-subtitle')?.innerText.replace(/\s+/g, ' '),
    }));
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.menuBar && !!APP.spinoffPanel, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(() => ({
        title: document.title,
        menuLogo: document.querySelector('.prism-menubar-logo')?.getAttribute('src'),
        spinoff: { ...APP.spinoffPanel._selections.about },
    }));
    // The About box, from the logo menu
    await page.evaluate(() => document.querySelector('[data-action="about:prism"]').click());
    await expect.poll(() => alerts.length).toBe(1);

    expect(splash).toEqual({ title: 'CIESM PRISM', subtitle: EXPANSION });
    expect(r).toEqual({
        title: `PRISM - ${EXPANSION}`,
        menuLogo: 'logo/prism_logo_64x64.png',
        spinoff: { title: 'CIESM Prism 3D data visualization', credits: '' },
    });
    expect(alerts[0]).toBe(
        [
            'PRISM v1.0.0',
            'Platform for Real-Time Interactive\nMultidisciplinary Scientific Visualization',
            SIGNING.join('\n'),
            '© 2026 CIESM. All rights reserved.',
        ].join('\n\n')
    );
});

test('a spin-off signs its About box from the profile', async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const { SpinoffGenerator } = await import('../../src/ui/generators/SpinoffGenerator.js');
        const { loadProfile } = await import('../../src/app/profile.js');
        const about = (profile) => {
            const html = new SpinoffGenerator().generate({
                datasets: [],
                about: { title: 'My page', credits: '' },
                sections: {},
                profile,
            });
            const box = html.slice(html.indexOf('<div id="about-modal">'), html.indexOf('<button class="close-btn"'));
            return box
                .replace(/<[^>]+>/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
        };
        return { signed: about(await loadProfile()), neutral: about(null) };
    });
    expect(r.signed).toBe(
        `My page PRISM v1.0.0 — Platform for Real-Time Interactive Multidisciplinary Scientific Visualization ` +
            `${SIGNING.join(' ')} © 2026 CIESM. All rights reserved. Powered by PRISM`
    );
    expect(r.neutral).toBe('My page PRISM');
});
