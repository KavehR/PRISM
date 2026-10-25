/**
 * MetaCube's start: what its modules did as they loaded, run once and in that
 * order when MetaCube opens (its page: at load). Importing them does nothing
 * to the page.
 */
import { installWindowShims } from './MGS.2.state.js';
import { mcInteraction } from './mc-interaction.js';
import { startGeometry } from './MGS.2.geometry.js';
import { startGUI } from './MGS.2.GUI.js';

let started = null;

/** @returns {Promise<void>} Resolves once the KEGG catalogues are in */
export function start() {
    started ??= (async () => {
        installWindowShims();
        mcInteraction.start();
        await startGeometry();
        startGUI();
    })();
    return started;
}
