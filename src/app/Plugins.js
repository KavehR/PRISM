/**
 * Plugins.js — the plugins an install loads (data/plugins.json, one id each:
 * a plugins/<id>/ folder). At start the app imports each plugin's light entry,
 * plugins/<id>/index.js: it registers its types as it loads and may export
 * menu (a top-level menu, shown before About) and onAction(action, item, app)
 * for that menu's actions. PRISM's core never imports a plugin; only
 * prism-app loads them (spin-offs and the other pages do not).
 */
import { createLogger } from '../utils/Logger.js';
import { codeUrl, dataUrl } from '../utils/appUrls.js';

const log = createLogger('Plugins');

export const PLUGINS_FORMAT = 'prism-plugins/v1';
export const PLUGINS_FILE = 'data/plugins.json';

/**
 * Read the install's list and import each plugin's light entry.
 * @returns {Promise<Array<{id: string, menu?: Object, onAction?: Function}>>} The plugins loaded, in the list's order
 */
export async function loadPlugins() {
    let ids;
    try {
        const res = await fetch(dataUrl(PLUGINS_FILE));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const file = await res.json();
        if (file.format !== PLUGINS_FORMAT || !Array.isArray(file.plugins)) {
            throw new Error(`not a ${PLUGINS_FORMAT} file`);
        }
        ids = file.plugins.filter((id) => /^[a-z0-9-]+$/.test(id));
    } catch (err) {
        log.warn(`${PLUGINS_FILE} not read (${err.message}): no plugins`);
        return [];
    }
    const plugins = await Promise.all(
        ids.map(async (id) => {
            try {
                return { id, ...(await import(codeUrl(`plugins/${id}/index.js`))) };
            } catch (err) {
                log.warn(`Plugin ${id} not loaded: ${err.message}`);
                return null;
            }
        })
    );
    return plugins.filter(Boolean);
}

/** @returns {Object} The plugins' menus by id, for the menu bar */
export function pluginMenus(plugins) {
    return Object.fromEntries(plugins.filter((p) => p.menu).map((p) => [p.menu.id, p.menu]));
}

/** @returns {Object} The plugins' menu actions, {action: (item) => void}: each goes to its plugin's onAction */
export function pluginActions(plugins, app) {
    const actions = {};
    for (const plugin of plugins) {
        if (!plugin.menu || !plugin.onAction) continue;
        for (const action of menuActions(plugin.menu.items)) {
            actions[action] = (item) => plugin.onAction(action, item, app);
        }
    }
    return actions;
}

/** Every action a menu's items name, its flyouts' too */
function menuActions(items = [], out = new Set()) {
    for (const item of items) {
        if (item.action) out.add(item.action);
        if (item.items) menuActions(item.items, out);
    }
    return out;
}
