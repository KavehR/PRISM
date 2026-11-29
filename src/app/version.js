/**
 * version.js - PRISM's version, MAJOR.MINOR.BUILD (Kaveh 2026-11-29: "A
 * proper and serious versioning for PRISM (e.g. PRISM v.1.11.233) based on
 * the git commits stack"; his choices "Every commit", "Your word").
 * MAJOR.MINOR = PRISM_VERSION, raised by hand at his word (the commit tagged
 * vMAJOR.MINOR); it names the release published spin-offs pin to
 * (releases/<PRISM_VERSION>/, tools/make-release.mjs). BUILD = the commits
 * on master since the first, never reset. git writes the whole version into
 * src/version.json (tools/version.mjs: here after each commit, checkout,
 * merge or rewrite; on the server at each deploy), read once at the page's
 * start; without it (a copy git did not write it in) the version is
 * MAJOR.MINOR alone. No import: tools and tests read it too.
 *
 * @license MIT
 */

/** MAJOR.MINOR: raised by hand, at Kaveh's word only */
export const PRISM_VERSION = '1.0';

export const VERSION_FORMAT = 'prism-version/v1';

/** What a page knows before src/version.json is read, or without it */
const UNREAD = Object.freeze({ version: PRISM_VERSION, release: PRISM_VERSION, build: null, commit: '', date: '' });

let known = UNREAD;
let reading = null;

/**
 * Reads src/version.json once (beside this page's code: a pinned spin-off
 * reads its release's).
 * @returns {Promise<{version: string, release: string, build: number|null, commit: string, date: string}>}
 */
export function loadVersion() {
    reading ??= fetch(new URL('../version.json', import.meta.url), { cache: 'no-cache' })
        .then((res) => (res.ok ? res.json() : null))
        .then((file) => {
            if (file?.format === VERSION_FORMAT && typeof file.version === 'string') {
                known = Object.freeze({ ...UNREAD, ...file });
            }
            return known;
        })
        .catch(() => known);
    return reading;
}

/** @returns {Object} The version as read (MAJOR.MINOR alone until then, or without the file) */
export function currentVersion() {
    return known;
}

/** @returns {string} "v1.0.1335 · 3588537a · 2026-11-28" (what is known of it) */
export function versionLine(version = known) {
    return [`v${version.version}`, version.commit, version.date].filter(Boolean).join(' · ');
}
