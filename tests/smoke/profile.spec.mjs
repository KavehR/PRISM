/**
 * Deployment profile (H11): data/profile.json names and signs this PRISM —
 * tab title, splash, menu logo, About box — with the official expansion of
 * its name, and gives the spin-off defaults (title, credits, publish folder)
 * and the spin-off About box; beside the name, the code's version (git's,
 * src/version.json: tests/unit/version.spec.mjs).
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { aboutSplash } from '../helpers/app-helpers.mjs';
import { importsFor } from '../../tools/import-map.mjs';
import { PRISM_VERSION } from '../../src/app/version.js';
import { VERSION_FILE } from '../../tools/version.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__profile-harness.html`;
const IMPORTS = importsFor('../../');

const EXPANSION = 'Platform for Real-Time Interactive Multidisciplinary Scientific Visualization';
const SIGNING = [
    'Developed by Kaveh Rassoulzadegan for CIESM, and dedicated to the memory of his father,',
    'Professor of Microbiology Fereidoun Rassoulzadegan (1944–2026).',
];
const COPYRIGHT = [
    'Copyright ©2006-2026 International Commission for the Scientific Exploration of the Mediterranean Sea (CIESM Monaco - Paris). Author: Kaveh Rassoulzadegan.',
    'Released under the MIT License.',
];
/** The version the pages read: git's, else MAJOR.MINOR alone */
const VERSION = fs.existsSync(VERSION_FILE) ? JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8')) : null;
const NAMED = `PRISM v${VERSION?.version ?? PRISM_VERSION}`;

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
        menuLogo: ['src', 'poster'].map((a) => document.querySelector('.prism-menubar-logo')?.getAttribute(a)),
        // The logo animated: silent, looping, playing by itself
        menuLogoVideo: ((v) => v?.tagName === 'VIDEO' && v.muted && v.loop && v.autoplay)(
            document.querySelector('.prism-menubar-logo')
        ),
        spinoff: { ...APP.spinoffPanel._selections.about },
    }));
    // The About box, from the logo menu: the start's splash with its animated logo, no alert
    await page.evaluate(() => document.querySelector('[data-action="about:prism"]').click());
    const about = await aboutSplash(page);
    expect(about.logo).toMatch(/logo\/prism_logo_animated\.mp4$/);
    expect(alerts).toEqual([]);

    expect(splash).toEqual({ title: 'CIESM PRISM', subtitle: EXPANSION });
    expect(r).toEqual({
        title: `PRISM - ${EXPANSION}`,
        menuLogo: ['logo/prism_logo_animated_192.mp4', 'logo/prism_logo_64x64.png'],
        menuLogoVideo: true,
        spinoff: { title: 'CIESM Prism 3D data visualization', credits: '' },
    });
    expect(about.text).toBe(
        [
            VERSION ? `${NAMED}\nCommit ${VERSION.commit} · ${VERSION.date}` : NAMED,
            'Platform for Real-Time Interactive\nMultidisciplinary Scientific Visualization',
            SIGNING.join('\n'),
            COPYRIGHT.join('\n'),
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
        const { loadProfile, NEUTRAL_PROFILE, spinoffAboutParagraphs } = await import('../../src/app/profile.js');
        // A spin-off page reads its code's version at its start (Prism.js)
        await (await import('../../src/app/version.js')).loadVersion();
        // The box's text, line after line (Panels.js shows it)
        const about = (profile) => spinoffAboutParagraphs(profile, { title: 'My page', credits: '' }).flat().join(' ');
        return { signed: about(await loadProfile()), neutral: about(NEUTRAL_PROFILE) };
    });
    expect(r.signed).toBe(
        `My page ${NAMED} — Platform for Real-Time Interactive Multidisciplinary Scientific Visualization ` +
            `${SIGNING.join(' ')} ${COPYRIGHT.join(' ')} Powered by PRISM`
    );
    expect(r.neutral).toBe(`My page ${NAMED}`);
});
