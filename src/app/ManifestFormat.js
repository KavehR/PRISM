/**
 * ManifestFormat.js - The manifest format pages name (Manifest.js reads the
 * whole manifest for PRISM.boot) and the reading of a manifest a page holds
 * in a JSON script element. No imports: a page with its own engine (the
 * bathymetric flight) reads its manifest without loading the app's model.
 */

export const MANIFEST_FORMAT = 'prism-manifest/v1';

/** A manifest file or element names its format. */
export function checkedManifest(json, where) {
    if (json?.format !== MANIFEST_FORMAT) throw new Error(`${where} is not a ${MANIFEST_FORMAT} manifest`);
    return json;
}

/**
 * @param {string} selector - '#id' of the JSON script element
 * @returns {Object} The manifest the element holds
 */
export function manifestInPage(selector) {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`No manifest element ${selector}`);
    return checkedManifest(JSON.parse(el.textContent), selector);
}
