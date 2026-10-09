/**
 * The app keeps no ids for its bundled data: tests find those datasets by
 * source, with the app's own table (src/app/BundledData.js).
 */
import { BUNDLED } from '../../src/app/BundledData.js';

/**
 * Before the page boots: `bundledId(key)` in the page returns the id of the
 * dataset read from bundled source `key` (e.g. 'gebco'), else null.
 * @param {import('@playwright/test').Page} page
 */
export function installBundledIds(page) {
    return page.addInitScript((bundled) => {
        const fits = (obj, pattern) =>
            Object.entries(pattern).every(([k, v]) =>
                v && typeof v === 'object' ? fits(obj?.[k], v) : obj?.[k] === v
            );
        window.bundledId = (key) => {
            if (!bundled[key]) throw new Error(`No bundled data "${key}"`);
            return window.projectManager?.getAllDatasets().find((d) => fits(d, bundled[key]))?.id ?? null;
        };
    }, BUNDLED);
}
