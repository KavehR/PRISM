/**
 * SpinoffGenerator.js — The page Create Spin-off publishes: the template
 * src/ui/generators/spinoff.html filled with the spin-off's title, the way
 * back to the app root from where it is published, and its manifest
 * (Manifest.js spinoffManifest). The manifest carries the included datasets
 * of the types spin-offs carry so far (CARRIED_TYPES); the others are left
 * out, as are those that keep their data only embedded (imported from disk).
 *
 * @license MIT
 */

import { DataSpec } from '../../project/Dataset.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { codeUrl } from '../../utils/appUrls.js';
import { spinoffManifest } from '../../app/Manifest.js';
import { NEUTRAL_PROFILE, spinoffTitle } from '../../app/profile.js';

/**
 * The dataset types a spin-off carries so far (one type at a time); an
 * included dataset of another type is left out.
 */
export const CARRIED_TYPES = Object.freeze([
    DataSpec.COASTLINES,
    DataSpec.DEM_TILED,
    DataSpec.TRACKING_DATA,
    DataSpec.VOLUMETRIC_3D,
    DataSpec.S111_CURRENT,
    DataSpec.OVERLAY_2D,
    DataSpec.TS_WATER_COLUMN,
]);

/**
 * @param {{dataSpec: string}} dataset
 * @returns {boolean} Whether spin-offs carry its type (CARRIED_TYPES)
 */
export function carried(dataset) {
    return CARRIED_TYPES.includes(typeRegistry.resolve(dataset.dataSpec));
}

/**
 * The spin-off's manifest, and the included datasets it leaves out: those of
 * types not carried yet and those that keep their data only embedded.
 * @param {Object} app - The running app (its project, view and dock layout)
 * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
 * @returns {{manifest: Object, leftOut: Set<string>}}
 */
function made(app, config) {
    const uncarried = config.datasets.filter((d) => d.included && !carried(d)).map((d) => d.id);
    const datasets = config.datasets.map((d) => (uncarried.includes(d.id) ? { ...d, included: false } : d));
    const { manifest, notExported } = spinoffManifest(app, { ...config, datasets });
    return { manifest, leftOut: new Set([...uncarried, ...notExported]) };
}

/**
 * The included datasets the spin-off page leaves out (Create Spin-off's
 * "not exported yet").
 * @param {Object} app - The running app
 * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
 * @returns {Set<string>} Their ids
 */
export function leftOut(app, config) {
    return made(app, config).leftOut;
}

/**
 * The way back to the app root from a page published at that path: '../' per
 * folder (programs/HMS/My_page.html → '../../').
 * @param {string} publishPath - Under the app root, e.g. 'programs/HMS/My_page.html'
 * @returns {string}
 */
export function rootPrefix(publishPath) {
    return '../'.repeat(publishPath.split('/').length - 1);
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/**
 * The page from its template (src/ui/generators/spinoff.html), in one pass:
 * its title, the way back to the app root before every link, its manifest
 * as JSON with every '<' written <, so no text in it can close its
 * script element.
 * @param {string} template
 * @param {{title: string, root: string, manifest: Object}} page
 * @returns {string} The page's HTML
 */
export function fillPage(template, { title, root, manifest }) {
    const values = {
        TITLE: String(title).replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]),
        ROOT: root,
        MANIFEST: JSON.stringify(manifest).replace(/</g, '\\u003c'),
    };
    return template.replace(/\{\{(TITLE|ROOT|MANIFEST)\}\}/g, (_, key) => values[key]);
}

export class SpinoffGenerator {
    /**
     * The spin-off's page: the template filled with its title (deployment
     * profile, About), the way back from its publish path and its manifest.
     * @param {Object} app - The running app (its project, view and dock layout)
     * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
     * @returns {Promise<string>} Complete HTML document as string
     */
    async generate(app, config) {
        const res = await fetch(codeUrl('src/ui/generators/spinoff.html'));
        if (!res.ok) throw new Error(`Spin-off page template: HTTP ${res.status}`);
        return fillPage(await res.text(), {
            title: spinoffTitle(config.profile || NEUTRAL_PROFILE, config.about),
            root: rootPrefix(config.about.publishPath),
            manifest: made(app, config).manifest,
        });
    }
}
