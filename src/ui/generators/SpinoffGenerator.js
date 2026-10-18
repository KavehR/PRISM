/**
 * SpinoffGenerator.js — The page Create Spin-off publishes: the template
 * src/ui/generators/spinoff.html filled with the spin-off's title, the way
 * back to the app root from where it is published (its data), the release
 * of PRISM's code it is pinned to (releases/<version>/, made by
 * tools/make-release.mjs) and its manifest (Manifest.js spinoffManifest). The manifest carries the included datasets
 * of the types spin-offs carry (CARRIED_TYPES); the others are left out, as
 * are those whose data only the author's app holds (imported from disk,
 * saved to the author's disk) and a draped WMS with no terrain on the page.
 *
 * @license MIT
 */

import { DataSpec } from '../../project/Dataset.js';
import { typeRegistry } from '../../types/TypeRegistry.js';
import { codeUrl } from '../../utils/appUrls.js';
import { spinoffManifest } from '../../app/Manifest.js';
import { NEUTRAL_PROFILE, spinoffTitle } from '../../app/profile.js';
import { PRISM_VERSION } from '../../project/ProjectManager.js';

/**
 * The folder of a release of PRISM's code, under the app root.
 * @param {string} [version] - Default: this PRISM's version
 * @returns {string} e.g. 'releases/1.0.0/'
 */
export function releaseFolder(version = PRISM_VERSION) {
    return `releases/${version}/`;
}

/**
 * The dataset types a spin-off carries: every type that draws a layer (the
 * Metacube types do not); an included dataset of another type is left out.
 */
export const CARRIED_TYPES = Object.freeze([
    DataSpec.COASTLINES,
    DataSpec.DEM_TILED,
    DataSpec.TRACKING_DATA,
    DataSpec.VOLUMETRIC_3D,
    DataSpec.S111_CURRENT,
    DataSpec.OVERLAY_2D,
    DataSpec.TS_WATER_COLUMN,
    DataSpec.GEO_TECTONIC,
    DataSpec.WMS_OVERLAY,
    DataSpec.SOS_STATIONS,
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
 * types not carried, those whose data only the author's app holds and the
 * draped WMS overlays when the page would hold no terrain to drape them on.
 * @param {Object} app - The running app (its project, layers, view and dock layout)
 * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
 * @returns {{manifest: Object, leftOut: Set<string>}}
 */
function made(app, config) {
    const left = new Set(config.datasets.filter((d) => d.included && !carried(d)).map((d) => d.id));
    const write = () =>
        spinoffManifest(app, {
            ...config,
            datasets: config.datasets.map((d) => (left.has(d.id) ? { ...d, included: false } : d)),
        });
    let { manifest, notExported } = write();
    const draped = undraped(app, manifest);
    if (draped.length) {
        for (const id of draped) left.add(id);
        ({ manifest, notExported } = write());
    }
    return { manifest, leftOut: new Set([...left, ...notExported]) };
}

/**
 * The draped WMS overlays of a manifest without an elevation DEM: a draped
 * overlay paints on the page's terrain (Terrain.js), so without one it shows
 * nothing.
 * @returns {string[]} Their ids
 */
function undraped(app, manifest) {
    if (manifest.entries.some((e) => app.layers?.terrain?.accepts(e.id))) return [];
    return manifest.entries
        .filter((e) => app.projectManager.getDataset(e.id)?.wmsMetadata?.drapeOnTerrain)
        .map((e) => e.id);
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
 * its title, the way to its code before every code link, the way back to the
 * app root as its data root, its manifest
 * as JSON with every '<' written <, so no text in it can close its
 * script element.
 * @param {string} template
 * @param {{title: string, root: string, code?: string, manifest: Object}} page -
 *   code: the way to the code it runs (default root: the app's live code)
 * @returns {string} The page's HTML
 */
export function fillPage(template, { title, root, code = root, manifest }) {
    const values = {
        TITLE: String(title).replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]),
        ROOT: root,
        CODE: code,
        MANIFEST: JSON.stringify(manifest).replace(/</g, '\\u003c'),
    };
    return template.replace(/\{\{(TITLE|ROOT|CODE|MANIFEST)\}\}/g, (_, key) => values[key]);
}

export class SpinoffGenerator {
    /**
     * The spin-off's page: the template filled with its title (deployment
     * profile, About), the way back from its publish path, this PRISM's
     * release and its manifest.
     * @param {Object} app - The running app (its project, view and dock layout)
     * @param {Object} config - from SpinoffPanel.getSpinoffConfig()
     * @returns {Promise<string>} Complete HTML document as string
     */
    async generate(app, config) {
        const res = await fetch(codeUrl('src/ui/generators/spinoff.html'));
        if (!res.ok) throw new Error(`Spin-off page template: HTTP ${res.status}`);
        const root = rootPrefix(config.about.publishPath);
        return fillPage(await res.text(), {
            title: spinoffTitle(config.profile || NEUTRAL_PROFILE, config.about),
            root,
            code: root + releaseFolder(),
            manifest: made(app, config).manifest,
        });
    }
}
