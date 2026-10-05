/**
 * appUrls.js — the two URL roots of PRISM.
 *
 * codeUrl(rel): files that ship with the code (src, libs, workers), resolved
 * from this module's own location, so the same build works under /prism/,
 * /app/, releases/<version>/ or a worktree.
 *
 * dataUrl(rel): shared server files (data/, api/*.php), resolved from one
 * data root set at boot (default: the app root). A pinned release keeps its
 * own code but reads the shared data and endpoints.
 *
 * Both return absolute URLs. Keep relative paths in stored metadata (e.g. a
 * dataset's dataSource.path) and resolve them only when fetching.
 */

const APP_ROOT = new URL('../../', import.meta.url).href;
let dataRoot = APP_ROOT;

/**
 * @param {string} [rel] - Path under the code root (no leading slash)
 * @returns {string} Absolute URL
 */
export function codeUrl(rel = '') {
    return new URL(rel, APP_ROOT).href;
}

/**
 * @param {string} [rel] - Path under the data root (no leading slash)
 * @returns {string} Absolute URL
 */
export function dataUrl(rel = '') {
    return new URL(rel, dataRoot).href;
}

/**
 * Point dataUrl at another root: an absolute URL, or a path resolved against
 * the app root. Called once at boot; the default is the app root.
 * @param {string} root
 */
export function setDataRoot(root) {
    const url = new URL(root, APP_ROOT);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    dataRoot = url.href;
}
