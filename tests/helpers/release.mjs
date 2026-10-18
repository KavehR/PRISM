/**
 * Spin-off pages are pinned to a release of PRISM's code
 * (releases/<version>/, tools/make-release.mjs), which the test checkout
 * does not hold: routeRelease serves that folder from the working tree, so
 * a generated page runs the code under test.
 */
import { prismVersion } from '../../tools/make-release.mjs';
import { APP_BASE } from './app-base.mjs';

export const RELEASE = `releases/${prismVersion()}/`;

/** @param {import('@playwright/test').Page} page */
export async function routeRelease(page) {
    await page.route(`**${APP_BASE}/${RELEASE}**`, (route) =>
        route.continue({ url: route.request().url().replace(`/${RELEASE}`, '/') })
    );
}
