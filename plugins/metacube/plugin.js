/**
 * MetaCube inside PRISM, opened on first use from PRISM's MetaCube menu
 * (index.js onAction): its styles and its page's scripts load, its elements
 * live in one .metacube root, its 3-D windows dock beside the map (the map
 * keeps half the 3-D view, the windows share the other half), and its Sort
 * folder and boolean operations join PRISM's Visualization Controls. PRISM's
 * Plugin Manager unloads it (closeInPrism); its next use shows it again.
 */
import { ProjectEvents } from '../../src/project/ProjectManager.js';
import { createBridgeForDataset } from '../../src/ui/bridges/ControlBridges.js';
import { PrismDialog } from '../../src/ui/components/PrismDialog.js';
import { codeUrl } from '../../src/utils/appUrls.js';
import { eventBus } from '../../src/utils/EventBus.js';
import { runMenuAction } from './MGS.2.GUI.js';
import { setMcRoot } from './MGS.2.state.js';
import { makeDockable, RenderPanelManager } from './mc-render-panel.js';
import { open, updateSortAndOperations } from './open.js';

const STYLES = ['css/MGS.2.css', 'css/main.css', 'css/ui.css'].map((p) => new URL(p, import.meta.url).href);
// What MetaCube's page loads and PRISM does not: its context menu, zip and
// hash libraries, and FancyTree's older dnd extension (PRISM's bundle has dnd5)
const SCRIPTS = [
    new URL('libs/ui-contextmenu/jquery.ui-contextmenu.min.js', import.meta.url).href,
    new URL('libs/jszip.min.js', import.meta.url).href,
    new URL('libs/sha3.min.js', import.meta.url).href,
    codeUrl('libs/fancytree-master/src/jquery.fancytree.dnd.js'),
];
const TYPES = new Set(['kegg-network', 'metagenome']);

let opened = null;
// Unloaded in the page (Plugin Manager): its windows show again on its next use
let closed = false;

/** @returns {Promise<void>} Resolves once MetaCube runs inside PRISM (once) */
export function openInPrism(app) {
    if (closed) {
        closed = false;
        runMenuAction('mc:windows:show');
    }
    opened ??= (async () => {
        await Promise.all(STYLES.map(loadStyle));
        for (const src of SCRIPTS) await loadScript(src);
        setMcRoot(makeRoot());
        RenderPanelManager.setPlacement((panels) => placeBeside(app, panels));
        // A dataset MetaCube adds is selected, as PRISM selects one a user action adds
        // (Remote Data, Examples); once the add is through
        eventBus.on(ProjectEvents.DATASET_ADDED, ({ dataset }) => {
            if (!TYPES.has(dataset.dataSpec)) return;
            queueMicrotask(() => {
                if (app.projectManager.getDataset(dataset.id)) app.projectManager.setActiveDataset(dataset.id);
            });
        });
        // PRISM builds the selected dataset's controls, a one-dataset group's as that
        // dataset's (DatasetEventRouter, bound at boot, runs first); MetaCube's Sort
        // folder and operations follow for its own datasets, and leave with any other
        const follow = (dataset) => {
            const mine = !!dataset && TYPES.has(dataset.dataSpec);
            updateSortAndOperations(app, mine ? dataset : null, mine ? createBridgeForDataset(app, dataset) : null);
        };
        eventBus.on(ProjectEvents.ACTIVE_DATASET_CHANGED, ({ datasetId }) =>
            follow(app.projectManager.getDataset(datasetId))
        );
        eventBus.on(ProjectEvents.ACTIVE_GROUP_CHANGED, ({ childIds }) => {
            const children = childIds.map((id) => app.projectManager.getDataset(id)).filter(Boolean);
            follow(children.length === 1 ? children[0] : null);
        });
        await open({ app });
    })();
    return opened;
}

/** A MetaCube menu action from PRISM's MetaCube menu */
export { runMenuAction };

/**
 * MetaCube unloaded in the page (PRISM's Plugin Manager): its windows close
 * and its datasets leave the project, asked first when it has some; it waits
 * with an empty project, its SON window made anew on its next map.
 * @returns {Promise<boolean>} false when the user keeps MetaCube
 */
export async function closeInPrism(app) {
    const datasets = app.projectManager.getAllDatasets().filter((d) => TYPES.has(d.dataSpec));
    if (datasets.length) {
        const unload = await PrismDialog.show({
            title: 'Unload MetaCube',
            message: `${datasets.length > 1 ? `Its ${datasets.length} datasets leave` : 'Its dataset leaves'} the project: ${datasets.map((d) => d.name).join(', ')}.`,
            buttons: [
                { label: 'Unload', value: true, primary: true },
                { label: 'Keep MetaCube', value: false },
            ],
        });
        if (!unload) return false;
    }
    runMenuAction('mc:file:new');
    for (const dataset of datasets) app.projectManager.removeDataset(dataset.id);
    if (app.mcState) {
        app.mcState.data._metadagDatasetId = null;
        app.mcState.data._keggDatasetId = null;
    }
    updateSortAndOperations(app, null);
    RenderPanelManager.get('metadag')?.hide();
    const son = RenderPanelManager.get('kegg-network');
    if (son && !son._disposed) {
        son.hide();
        son.dispose();
        placed.delete(son.panelId);
    }
    app.dockManager.recalculateLayout();
    closed = true;
    return true;
}

/** MetaCube's root: what its page's body holds (its dialogs, its settings' place) */
function makeRoot() {
    const root = document.createElement('div');
    root.id = 'metacube-root';
    root.className = 'metacube';
    root.innerHTML =
        '<div id="sceneGraphDialog" title="outliner" style="display:none"><div id="sceneGraphTree"></div></div>' +
        '<div id="TaxonomyGraphDialog" title="select taxon" style="display:none"><div id="TaxonomyGraphTree"></div></div>' +
        '<div id="settingsPanel" style="display:none"></div>';
    document.body.appendChild(root);
    return root;
}

const placed = new Set();

/**
 * MetaCube's windows docked right of the map, a new one in front of those
 * already there: the map keeps half the width it shares with them, they
 * share the other half. A window moved elsewhere stays where it was put.
 */
function placeBeside(app, panels) {
    const dock = app.dockManager;
    // The layout as the windows now stand (one may just have shown again)
    dock.recalculateLayout();
    const beside = (p) => dock.getDockedEdge(p) === 'right' && p.panelElement.style.display !== 'none';
    const already = [...placed].map((id) => RenderPanelManager.get(id)).filter((p) => p && beside(p));
    const shared = dock.container.getBoundingClientRect().width + already.reduce((sum, p) => sum + p.dockWidth, 0);
    for (const panel of panels) {
        if (placed.has(panel.panelId)) continue;
        placed.add(panel.panelId);
        makeDockable(panel, dock);
        dock.dockPanel(panel, 'right');
    }
    const docked = panels.filter(beside);
    for (const panel of docked) panel.dockWidth = Math.floor(shared / 2 / docked.length);
    dock.recalculateLayout();
}

function loadStyle(href) {
    return new Promise((resolve, reject) => {
        const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href });
        link.onload = resolve;
        link.onerror = () => reject(new Error(`${href} not loaded`));
        document.head.appendChild(link);
    });
}

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const script = Object.assign(document.createElement('script'), { src });
        script.onload = resolve;
        script.onerror = () => reject(new Error(`${src} not loaded`));
        document.head.appendChild(script);
    });
}
