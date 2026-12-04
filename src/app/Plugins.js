/**
 * Plugins.js — the plugins an install has (data/plugins.json, one id each:
 * a plugins/<id>/ folder, its plugin.json naming it; `off` lists those it
 * keeps unticked until a browser ticks them). At start the app imports each
 * plugin's light entry, plugins/<id>/index.js, but those off in this browser
 * (its own choice in logo > Plugin Manager…, else the install's): it registers its types as
 * it loads and may export load(scope) (its scope for this load, below), menu
 * (a top-level menu, shown before About), onAction(action, item, app) for
 * that menu's actions, and unload(app) (it is switched off in the page: it
 * undoes there what it did; false keeps it on), after which PRISM closes its
 * scope. PRISM's core never imports a plugin; only prism-app loads them
 * (spin-offs and the other pages do not). An entry of the Examples index may
 * name one of a plugin's submenus (MenuBar.js examplesMenu: C4's Metagenomic
 * samples, MetaCube's Examples): shown there while the plugin is on.
 */
import { PrismDialog } from '../ui/components/PrismDialog.js';
import { createLogger } from '../utils/Logger.js';
import { codeUrl, dataUrl } from '../utils/appUrls.js';

const log = createLogger('Plugins');

export const PLUGINS_FORMAT = 'prism-plugins/v1';
export const PLUGINS_FILE = 'data/plugins.json';
// This browser's own choices (localStorage): the plugins it switched off, and those it switched on
const OFF_KEY = 'prism.plugins.off';
const ON_KEY = 'prism.plugins.on';

/**
 * @returns {Promise<{ids: string[], off: string[]}>} The install's plugins, in the list's order, and those
 *   it keeps off until a browser switches them on; none without a readable list
 */
export async function readPluginList() {
    try {
        const res = await fetch(dataUrl(PLUGINS_FILE));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const file = await res.json();
        if (file.format !== PLUGINS_FORMAT || !Array.isArray(file.plugins)) {
            throw new Error(`not a ${PLUGINS_FORMAT} file`);
        }
        const ids = file.plugins.filter((id) => /^[a-z0-9-]+$/.test(id));
        const off = Array.isArray(file.off) ? file.off.filter((id) => ids.includes(id)) : [];
        return { ids, off };
    } catch (err) {
        log.warn(`${PLUGINS_FILE} not read (${err.message}): no plugins`);
        return { ids: [], off: [] };
    }
}

function storedIds(key) {
    try {
        const ids = JSON.parse(localStorage.getItem(key) ?? '[]');
        return Array.isArray(ids) ? ids : [];
    } catch {
        return [];
    }
}

/** @returns {string[]} The plugins this browser switched off */
export function pluginsOff() {
    return storedIds(OFF_KEY);
}

/** @returns {string[]} The plugins this browser switched on */
export function pluginsOn() {
    return storedIds(ON_KEY);
}

/**
 * Whether a plugin starts on in this browser: its own choice here, else the install's.
 * @param {string} id
 * @param {string[]} installOff - The plugins the install keeps off (readPluginList's `off`)
 * @returns {boolean}
 */
export function startsOn(id, installOff = []) {
    if (pluginsOn().includes(id)) return true;
    return !pluginsOff().includes(id) && !installOff.includes(id);
}

function setPluginChoice(id, on) {
    const without = (ids) => ids.filter((other) => other !== id);
    try {
        localStorage.setItem(OFF_KEY, JSON.stringify(on ? without(pluginsOff()) : [...without(pluginsOff()), id]));
        localStorage.setItem(ON_KEY, JSON.stringify(on ? [...without(pluginsOn()), id] : without(pluginsOn())));
    } catch (err) {
        log.warn(`Plugin choice not kept in this browser (${err.message})`);
    }
}

/**
 * What a plugin sets up in the page, undone when it is switched off:
 * dispose(fn) keeps a cleanup, listen(target, type, fn, options) adds an
 * event listener and keeps its removal; close() runs the cleanups, newest
 * first (PRISM, after the plugin's unload).
 */
export function createPluginScope() {
    const cleanups = [];
    return {
        dispose(fn) {
            cleanups.push(fn);
        },
        listen(target, type, fn, options) {
            target.addEventListener(type, fn, options);
            cleanups.push(() => target.removeEventListener(type, fn, options));
        },
        close() {
            while (cleanups.length) {
                try {
                    cleanups.pop()();
                } catch (err) {
                    log.warn(`A plugin cleanup failed: ${err.message}`);
                }
            }
        },
    };
}

// The loaded plugins' scopes, by id
const scopes = new Map();

/** @returns {Promise<Object|null>} A plugin's light entry, {id, ...its exports}, handed its scope; null when it does not load */
export async function loadPlugin(id) {
    const scope = createPluginScope();
    try {
        const plugin = { id, ...(await import(codeUrl(`plugins/${id}/index.js`))) };
        plugin.load?.(scope);
        scopes.set(id, scope);
        return plugin;
    } catch (err) {
        scope.close();
        log.warn(`Plugin ${id} not loaded: ${err.message}`);
        return null;
    }
}

/**
 * The install's plugins on in this browser (startsOn), their light entries imported.
 * @returns {Promise<Array<{id: string, menu?: Object, onAction?: Function, unload?: Function}>>} In the list's order
 */
export async function loadPlugins() {
    const { ids, off } = await readPluginList();
    return (await Promise.all(ids.filter((id) => startsOn(id, off)).map(loadPlugin))).filter(Boolean);
}

/** @returns {Promise<{name: string, description: string}>} A plugin's name and line (its plugin.json; else its id) */
export async function pluginInfo(id) {
    try {
        const res = await fetch(codeUrl(`plugins/${id}/plugin.json`));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const info = await res.json();
        return { name: String(info.name || id), description: String(info.description || '') };
    } catch {
        return { name: id, description: '' };
    }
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

/**
 * A plugin switched on or off in the page, the choice kept in this browser:
 * on, its light entry loads (once a page) and its menu shows before About;
 * off, it undoes what it did in the page (unload) and its menu goes.
 * @param {Object} app - plugins, menuBar, menuActions
 * @returns {Promise<boolean>} false when it stays as it was (it did not load, or it stays on)
 */
export async function switchPlugin(app, id, on) {
    const at = app.plugins.findIndex((p) => p.id === id);
    if (on && at < 0) {
        const plugin = await loadPlugin(id);
        if (!plugin) return false;
        app.plugins.push(plugin);
        if (plugin.menu) app.menuBar.addMenu(plugin.menu);
        Object.assign(app.menuActions, pluginActions([plugin], app));
    } else if (!on && at >= 0) {
        const plugin = app.plugins[at];
        if ((await plugin.unload?.(app)) === false) return false;
        scopes.get(id)?.close();
        scopes.delete(id);
        app.plugins.splice(at, 1);
        if (plugin.menu) app.menuBar.removeMenu(plugin.menu.id);
        for (const action of Object.keys(pluginActions([plugin], app))) delete app.menuActions[action];
    }
    // The page's menus naming a plugin's submenu follow it (prism-app: the Examples menu, MetaCube's examples in C4)
    app.pluginsChanged?.();
    setPluginChoice(id, on);
    return true;
}

/** Logo > Plugin Manager…: the install's plugins, each with a checkbox switching it on or off */
export async function openPluginManager(app) {
    const { ids } = await readPluginList();
    const infos = await Promise.all(ids.map(pluginInfo));
    const list = document.createElement('div');
    list.className = 'prism-plugin-list';
    ids.forEach((id, i) => {
        const row = document.createElement('label');
        row.className = 'prism-plugin-row';
        row.dataset.plugin = id;
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = app.plugins.some((p) => p.id === id);
        box.addEventListener('change', async () => {
            box.disabled = true;
            if (!(await switchPlugin(app, id, box.checked))) box.checked = !box.checked;
            box.disabled = false;
        });
        const name = document.createElement('span');
        name.className = 'prism-plugin-name';
        name.textContent = infos[i].name;
        const line = document.createElement('span');
        line.className = 'prism-plugin-description';
        line.textContent = infos[i].description;
        const text = document.createElement('span');
        text.append(name, line);
        row.append(box, text);
        list.appendChild(row);
    });
    await PrismDialog.show({
        title: 'Plugin Manager',
        message: ids.length
            ? 'The plugins this install has. Untick one to unload it, tick it to load it: its menu goes or comes back, and this browser keeps the choice.'
            : `This install has no plugins (${PLUGINS_FILE} lists none).`,
        body: list,
        buttons: [{ label: 'Close', value: null, primary: true }],
    });
}

/** Every action a menu's items name, its flyouts' too */
function menuActions(items = [], out = new Set()) {
    for (const item of items) {
        if (item.action) out.add(item.action);
        if (item.items) menuActions(item.items, out);
    }
    return out;
}
