/**
 * The deployment profile's spin-off parts (src/app/profile.js, step 5 piece
 * 7): a profile, even a partial one, gets every field from the neutral one; a
 * spin-off is titled by its own title, else the profile's spin-off default;
 * its About box reads its title, its credits (else the name and version with
 * the expansion), the signing, the copyright and what powers it — as old
 * spin-offs' About box did. The version is the code's (src/app/version.js),
 * never the profile's.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__profile-harness.html`;

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8">' })
    );
    await page.goto(HARNESS_URL);
});

test('a profile gets every field: its own values over the neutral ones', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { NEUTRAL_PROFILE, completeProfile } = await import('../../src/app/profile.js');
        return {
            partial: completeProfile({ name: 'HMS', logo: { menu: 'hms.png' }, spinoff: { title: 'HMS page' } }),
            none: completeProfile(undefined),
            neutral: NEUTRAL_PROFILE,
        };
    });
    expect(r.partial).toEqual({
        ...r.neutral,
        name: 'HMS',
        logo: { ...r.neutral.logo, menu: 'hms.png' },
        spinoff: { ...r.neutral.spinoff, title: 'HMS page' },
    });
    expect(r.none).toEqual(r.neutral);
});

test("a spin-off's title and About box: its own, else the profile's", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { completeProfile, spinoffAboutParagraphs, spinoffTitle } = await import('../../src/app/profile.js');
        const signed = completeProfile({
            name: 'PRISM',
            version: '1.0.0',
            expansion: ['Platform', 'for X'],
            signing: ['Made by A', 'for B'],
            copyright: '© C',
            poweredBy: { label: 'PRISM', url: 'https://example.org' },
            spinoff: { title: 'Default page' },
        });
        return {
            titled: spinoffTitle(signed, { title: 'My page' }),
            untitled: spinoffTitle(signed, { title: '' }),
            credited: spinoffAboutParagraphs(signed, { title: 'My page', credits: 'By the team' }),
            uncredited: spinoffAboutParagraphs(signed, { title: 'My page', credits: '' }, { version: '1.0.1335' }),
            neutral: spinoffAboutParagraphs(completeProfile(undefined), { title: 'My page' }, { version: '1.0' }),
        };
    });
    expect(r.titled).toBe('My page');
    expect(r.untitled).toBe('Default page');
    expect(r.credited).toEqual([['My page'], ['By the team'], ['Made by A', 'for B'], ['© C'], ['Powered by PRISM']]);
    expect(r.uncredited[1]).toEqual(['PRISM v1.0.1335 — Platform for X']);
    expect(r.neutral).toEqual([['My page'], ['PRISM v1.0']]);
});
