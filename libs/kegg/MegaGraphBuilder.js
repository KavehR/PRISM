/**
 * MegaGraphBuilder — Fetches all KEGG metabolic pathway confs and merges them
 * into a MegaGraph. Client-side only (browser fetch via CORS proxy).
 *
 * RDS-adapter-shaped: progress callback, abort support, cascade-ready.
 *
 * Usage:
 *   const builder = new MegaGraphBuilder();
 *   builder.onProgress = (done, total, mapId) => updateProgressBar(done/total);
 *   const megaGraph = await builder.build();
 *   megaGraph.saveToFile();
 */

import { KEGGLoader } from './KEGGLoader.js';
import { MegaGraph } from './MegaGraph.js';

// Metabolic maps: 00xxx and 01xxx up to 01320 (overview/module maps).
// Signaling (04xxx), disease (05xxx), drug (07xxx) maps don't have
// compound nodes / reaction edges — skip them.
const METABOLIC_PREFIX_RE = /^(00|01[0-3])/;

// Parallel batch size — respectful to KEGG servers
const BATCH_SIZE = 5;

// Delay between batches (ms)
const BATCH_DELAY = 200;

export class MegaGraphBuilder {
    constructor() {
        /** @type {function(number,number,string)|null} Progress callback: (done, total, currentMapId) */
        this.onProgress = null;

        /** @type {AbortController|null} */
        this._abortCtrl = null;

        this._building = false;
    }

    get building() { return this._building; }

    /**
     * Build the mega-graph by fetching all metabolic KEGG pathway confs.
     * @param {Object} [pathwayIndex] - { "00010": "Glycolysis", ... } from kegg_pathways.json.
     *   If omitted, fetches from kegg_pathways.json.
     * @returns {Promise<MegaGraph>}
     */
    async build(pathwayIndex) {
        if (this._building) throw new Error('MegaGraphBuilder: already building');
        this._building = true;
        this._abortCtrl = new AbortController();

        try {
            // 1. Get the pathway index
            if (!pathwayIndex) {
                const resp = await fetch('/prism/libs/kegg_pathways.json');
                pathwayIndex = await resp.json();
            }

            // 2. Filter to metabolic maps only
            const mapIds = Object.keys(pathwayIndex)
                .filter(id => METABOLIC_PREFIX_RE.test(id))
                .map(id => 'map' + id);

            const total = mapIds.length;
            const mega = new MegaGraph();
            let done = 0;
            let succeeded = 0;

            // 3. Fetch in batches
            for (let i = 0; i < mapIds.length; i += BATCH_SIZE) {
                if (this._abortCtrl.signal.aborted) break;

                const batch = mapIds.slice(i, i + BATCH_SIZE);
                const results = await Promise.allSettled(
                    batch.map(mapId => this._fetchAndParse(mapId))
                );

                for (let j = 0; j < results.length; j++) {
                    done++;
                    if (results[j].status === 'fulfilled' && results[j].value) {
                        mega.mergeGraph(results[j].value);
                        succeeded++;
                    }
                    if (this.onProgress) {
                        this.onProgress(done, total, batch[j]);
                    }
                }

                // Respectful delay between batches
                if (i + BATCH_SIZE < mapIds.length && !this._abortCtrl.signal.aborted) {
                    await _sleep(BATCH_DELAY);
                }
            }

            mega.builtAt = Date.now();
            mega.mapCount = succeeded;
            mega._loaded = true;

            console.info(`[MegaGraphBuilder] Done: ${succeeded}/${total} maps, ` +
                `${mega.reactionCount} reactions, ${mega.compoundCount} compounds`);

            return mega;

        } finally {
            this._building = false;
            this._abortCtrl = null;
        }
    }

    /** Abort an in-progress build */
    abort() {
        if (this._abortCtrl) this._abortCtrl.abort();
    }

    // ── Internal ──────────────────────────────────────────────────────────

    /** Fetch a single KEGG pathway conf and parse it (reuses KEGGLoader's parser).
     *  Uses localStorage cache via KEGGLoader for already-fetched maps. */
    async _fetchAndParse(mapId) {
        try {
            const loader = new KEGGLoader(mapId);
            const graph = await loader.load();
            if (!graph || !graph.nodes.size) return null;
            return graph;
        } catch (e) {
            console.warn(`[MegaGraphBuilder] ${mapId} failed:`, e.message);
            return null;
        }
    }
}

function _sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}
