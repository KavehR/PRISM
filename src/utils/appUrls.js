/**
 * appUrls.js — the URL roots of PRISM.
 *
 * codeUrl(rel): files that ship with the code (src, libs, workers), resolved
 * from this module's own location, so the same build works under /prism/,
 * /app/, releases/<version>/ or a worktree.
 *
 * dataUrl(rel): shared server files (data/, api/*.php), resolved from one
 * data root set at boot (default: the app root). A pinned release keeps its
 * own code but reads the shared data and endpoints.
 *
 * The heavy data (tile pyramids, volumes, tracks, …) is not in git. The data
 * home (data/home.json) names its paths and the server holding it: an
 * install without its own copy (a fork) reads those paths from that server,
 * and everything else (settings, bundles, examples, endpoints) from its own
 * data root.
 *
 * Both return absolute URLs. Keep relative paths in stored metadata (e.g. a
 * dataset's dataSource.path) and resolve them only when fetching.
 */
import { createLogger } from './Logger.js';

const log = createLogger('AppUrls');

export const HOME_FORMAT = 'prism-data-home/v1';
export const HOME_FILE = 'data/home.json';

const APP_ROOT = new URL('../../', import.meta.url).href;
let dataRoot = APP_ROOT;
let home = null; // {root, paths}: the heavy paths read from the data home

/** A folder's absolute URL: an absolute URL, or a path resolved against the app root. */
function folder(root) {
    const url = new URL(root, APP_ROOT);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url.href;
}

/**
 * @param {string} [rel] - Path under the code root (no leading slash)
 * @returns {string} Absolute URL
 */
export function codeUrl(rel = '') {
    return new URL(rel, APP_ROOT).href;
}

/**
 * @param {string} [rel] - Path under the data root (no leading slash)
 * @returns {string} Absolute URL; a heavy path this install lacks: the data home's
 */
export function dataUrl(rel = '') {
    // A heavy folder named without its slash too (a DEM's tile folder)
    const heavy = home && typeof rel === 'string' && home.paths.some((p) => `${rel}/`.startsWith(p));
    return new URL(rel, heavy ? home.root : dataRoot).href;
}

/**
 * Point dataUrl at another root: an absolute URL, or a path resolved against
 * the app root. Called once at boot; the default is the app root.
 * @param {string} root
 */
export function setDataRoot(root) {
    dataRoot = folder(root);
}

/**
 * Read the heavy paths from the data home, or from the data root again (null).
 * @param {{url: string, paths: string[]}|null} dataHome
 */
export function setDataHome(dataHome) {
    home = dataHome ? { root: folder(dataHome.url), paths: [...dataHome.paths] } : null;
}

/**
 * The data home, read once at boot before any data loads: an install whose
 * check file is missing reads the heavy paths from the home's url. Without
 * a readable file every path stays on the data root.
 * @returns {Promise<string|null>} The data home's root, when this install reads from it
 */
export async function readDataHome() {
    try {
        const res = await fetch(new URL(HOME_FILE, dataRoot));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const file = await res.json();
        const valid =
            file.format === HOME_FORMAT &&
            typeof file.url === 'string' &&
            typeof file.check === 'string' &&
            Array.isArray(file.paths);
        if (!valid) throw new Error(`not a ${HOME_FORMAT} file`);
        const check = await fetch(new URL(file.check, dataRoot), { method: 'HEAD' }).catch(() => null);
        setDataHome(check?.ok ? null : file);
        if (home) log.info(`No ${file.check} here: heavy data from ${home.root}`);
    } catch (err) {
        setDataHome(null);
        log.warn(`${HOME_FILE} not read (${err.message}): all data from ${dataRoot}`);
    }
    return home?.root ?? null;
}
