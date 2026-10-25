/**
 * MetaCube opened on a host: its own page (index.html) or PRISM (plugin.js).
 * Both give it the Outliner, Visualization Controls, Raw Data and the dock
 * (host.app); its page also shows MetaCube's own menu bar (host.menuBar).
 */
import { DataSpec } from '../../src/project/Dataset.js';
import { eventBus } from '../../src/utils/EventBus.js';
import { start } from './start.js';
import { metadagPanel, renderCube, selectElement, setupScenes, toggleElementVisibility } from './MGS.2.geometry.js';
import { createFileGUI, createMenuBar, createSettingsGUI, initUI } from './MGS.2.GUI.js';
import { makeDockable } from './mc-render-panel.js';

let opened = null;

/**
 * @param {Object} host
 * @param {Object} host.app - outlinerPanel, controlPanel, controlFactory, rawDataPanel, dockManager
 * @param {boolean} [host.menuBar=false] - MetaCube's own menu bar (its page)
 * @returns {Promise<void>} Resolves once MetaCube runs (once, whatever the calls)
 */
export function open(host) {
    opened ??= (async () => {
        await start();
        initUI();

        // MetaDAG Outliner nodes drive the 3-D view
        eventBus.on('metadag:node:selected', ({ nodeKey, nodeType }) => {
            selectElement(nodeKey, nodeType, null, true);
        });
        eventBus.on('metadag:visibility:changed', ({ nodeKey, nodeType, visible }) => {
            toggleElementVisibility(nodeKey, nodeType, !visible);
        });

        // The MetaDAG window, once the settings exist (createSettingsGUI)
        window.addEventListener('MC_UI:ready', () => {
            setupScenes();
            makeDockable(metadagPanel, host.app.dockManager);
        });

        createFileGUI(); // file I/O handlers (hidden inputs)
        if (host.menuBar) createMenuBar(); // File, Create, Examples, Windows
        createSettingsGUI(); // settings panel (sliders, dropdowns, operations)

        renderCube();
    })();
    return opened;
}

let sortFolder = null;

/**
 * MetaCube's part of the selected dataset's Visualization Controls, after the
 * controls its type builds: the Sort folder (the schema's analysis entries)
 * and, for a metagenome, its boolean operations. The controls' rebuild clears
 * only its own folders, so these are replaced at each selection and leave
 * with a dataset that has none (no dataset: they leave).
 */
export function updateSortAndOperations(app, dataset, bridge) {
    if (sortFolder) {
        sortFolder.element.remove();
        if (app.controlPanel.folders.get('Sort') === sortFolder) app.controlPanel.folders.delete('Sort');
        sortFolder = null;
    }
    const boolOps = app.mcState?.ui?._booleanOpsElement;
    boolOps?.remove();
    if (!dataset) return;

    const entries = dataset.getControlSchema().filter((e) => e.panel === 'analysis');
    if (entries.length > 0) {
        sortFolder = app.controlPanel.addDatasetFolder('Sort', true);
        app.controlFactory.buildIntoFolder(entries, dataset, bridge, sortFolder);
    }
    if (boolOps && dataset.dataSpec === DataSpec.METAGENOME) {
        app.controlPanel.datasetContentElement.appendChild(boolOps);
    }
}
