/**
 * MegaGraph — Merged metabolic reaction↔compound graph from all KEGG pathway maps.
 *
 * Data format (kegg_mega_graph.json):
 *   { version, builtAt, mapCount,
 *     compounds: { C00022: { name, pathways: [mapId, ...] } },
 *     reactions: { R00014: { name, substrates: [cId], products: [cId], pathways: [mapId] } } }
 *
 * Usage:
 *   const mg = new MegaGraph();
 *   await mg.loadFromURL('data/kegg_mega_graph.json');
 *   const sub = mg.getNeighborhood('R00014', 2);
 *   // { compounds: Map, reactions: Map, edges: [] }
 */

import { dataUrl } from '../../../src/utils/appUrls.js';

export class MegaGraph {
    constructor() {
        this.compounds = null; // { cId: { name, pathways } }
        this.reactions = null; // { rId: { name, substrates, products, pathways } }
        this.pathwayCategories = null; // { mapId: categoryName } from BRITE br08901
        this.version = 0;
        this.builtAt = 0;
        this.mapCount = 0;
        this._loaded = false;
    }

    get loaded() { return this._loaded; }
    get reactionCount() { return this.reactions ? Object.keys(this.reactions).length : 0; }
    get compoundCount() { return this.compounds ? Object.keys(this.compounds).length : 0; }

    // ── Load / Save ────────────────────────────────────────────────────────

    /** Load from a URL (the shipped or user-saved mega-graph JSON) */
    async loadFromURL(url) {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`MegaGraph fetch failed: ${resp.status}`);
        const data = await resp.json();
        this._hydrate(data);
    }

    /** Load from a parsed JSON object (e.g. from File API) */
    loadFromObject(data) {
        this._hydrate(data);
    }

    /** Export as a plain object suitable for JSON.stringify */
    toJSON() {
        return {
            version: 1,
            builtAt: this.builtAt,
            mapCount: this.mapCount,
            compounds: this.compounds,
            reactions: this.reactions
        };
    }

    /** Trigger a browser file download of the mega-graph */
    saveToFile(filename = 'kegg_mega_graph.json') {
        const json = JSON.stringify(this.toJSON());
        const blob = new Blob([json], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
    }

    // ── Merge from a KEGGLoader graph ──────────────────────────────────────

    /** Merge a single KEGGLoader graph into this mega-graph.
     *  Called by MegaGraphBuilder for each pathway. */
    mergeGraph(graph) {
        if (!this.compounds) this.compounds = {};
        if (!this.reactions) this.reactions = {};

        const mapId = graph.mapId || 'unknown';

        // Merge compounds
        for (const [cId, node] of graph.nodes) {
            if (!this.compounds[cId]) {
                this.compounds[cId] = { name: node.name || cId, pathways: [] };
            }
            const c = this.compounds[cId];
            if (!c.pathways.includes(mapId)) c.pathways.push(mapId);
            if (node.name && c.name === cId) c.name = node.name; // prefer named
        }

        // Merge reactions from edges
        for (const edge of graph.edges) {
            if (!edge.reactionId) continue;
            const rId = edge.reactionId;
            if (!this.reactions[rId]) {
                this.reactions[rId] = {
                    name: edge.name || rId,
                    substrates: [],
                    products: [],
                    pathways: []
                };
            }
            const r = this.reactions[rId];
            if (!r.substrates.includes(edge.from)) r.substrates.push(edge.from);
            if (!r.products.includes(edge.to)) r.products.push(edge.to);
            if (!r.pathways.includes(mapId)) r.pathways.push(mapId);
            if (edge.name && r.name === rId) r.name = edge.name;
        }
    }

    // ── Sub-graph extraction ──────────────────────────────────────────────

    /**
     * Extract a local neighborhood around a reaction R-number.
     * @param {string} rNumber - Clean R-number (e.g. 'R00014')
     * @param {number} [hops=2] - How many compound→reaction hops to follow
     * @returns {{ compounds: Map<string,object>, reactions: Map<string,object>, edges: Array }} | null
     */
    getNeighborhood(rNumber, hops = 2) {
        if (!this._loaded || !this.reactions[rNumber]) return null;

        const visitedR = new Set();
        const visitedC = new Set();
        const frontier = [rNumber];
        visitedR.add(rNumber);

        for (let hop = 0; hop < hops; hop++) {
            const nextFrontier = [];

            // From reactions → compounds
            for (const rId of frontier) {
                const rx = this.reactions[rId];
                if (!rx) continue;
                for (const cId of rx.substrates.concat(rx.products)) {
                    if (!visitedC.has(cId)) {
                        visitedC.add(cId);
                    }
                }
            }

            // From compounds → reactions via reverse index (O(degree) per compound)
            if (hop < hops - 1) {
                for (const cId of visitedC) {
                    const linked = this._cToR?.[cId];
                    if (!linked) continue;
                    for (const rId of linked) {
                        if (!visitedR.has(rId)) {
                            visitedR.add(rId);
                            nextFrontier.push(rId);
                        }
                    }
                }
            }

            if (!nextFrontier.length) break;
            frontier.length = 0;
            frontier.push(...nextFrontier);
        }

        // Build sub-graph
        const compounds = new Map();
        for (const cId of visitedC) {
            compounds.set(cId, this.compounds[cId] || { name: cId, pathways: [] });
        }

        const reactions = new Map();
        const edges = [];
        for (const rId of visitedR) {
            const rx = this.reactions[rId];
            if (!rx) continue;
            reactions.set(rId, rx);
            for (const cId of rx.substrates) {
                if (visitedC.has(cId)) {
                    edges.push({ reactionId: rId, from: cId, to: rId, name: rx.name });
                }
            }
            for (const cId of rx.products) {
                if (visitedC.has(cId)) {
                    edges.push({ reactionId: rId, from: rId, to: cId, name: rx.name });
                }
            }
        }

        return { compounds, reactions, edges, centerReaction: rNumber };
    }

    /**
     * Check if a reaction R-number has compound links in the mega-graph.
     * @param {string} rNumber
     * @returns {boolean}
     */
    hasReaction(rNumber) {
        return this._loaded && !!this.reactions[rNumber];
    }

    /**
     * Fetch BRITE hierarchy (br08901) and build mapId → category mapping.
     * Enables getCategoryFor() lookups for stratified neighborhood rendering.
     */
    async loadBriteCategories() {
        try {
            const resp = await fetch(dataUrl('api/cors-proxy.php/rest.kegg.jp/get/br:br08901'));
            if (!resp.ok) return;
            const text = await resp.text();
            this.pathwayCategories = {};
            let category = null;
            for (const line of text.split('\n')) {
                if (line.startsWith('B  ')) {
                    category = line.substring(3).trim();
                } else if (line.startsWith('C    ') && category) {
                    const m = line.match(/C\s+(\d{5})/);
                    if (m) this.pathwayCategories['map' + m[1]] = category;
                }
            }
        } catch (e) {
            console.warn('[MegaGraph] BRITE fetch failed:', e.message);
        }
    }

    /**
     * Get the metabolic category for a compound or reaction ID.
     * Looks up the entity's pathway memberships, returns the first
     * pathway's category from BRITE.
     * @param {string} id - C-number or R-number
     * @returns {string|null}
     */
    getCategoryFor(id) {
        if (!this.pathwayCategories) return null;
        const entry = this.compounds?.[id] || this.reactions?.[id];
        if (!entry?.pathways?.length) return null;
        for (const mapId of entry.pathways) {
            const cat = this.pathwayCategories[mapId];
            if (cat) return cat;
        }
        return null;
    }

    // ── Internal ──────────────────────────────────────────────────────────

    _hydrate(data) {
        this.version = data.version || 1;
        this.builtAt = data.builtAt || 0;
        this.mapCount = data.mapCount || 0;
        this.compounds = data.compounds || {};
        this.reactions = data.reactions || {};
        this._loaded = true;
        this._buildReverseIndex();
    }

    /** Build compound→reactions reverse index for O(degree) neighborhood lookups. */
    _buildReverseIndex() {
        const cToR = this._cToR = {};
        if (!this.reactions) return;
        for (const [rId, rx] of Object.entries(this.reactions)) {
            for (const cId of rx.substrates) {
                (cToR[cId] || (cToR[cId] = [])).push(rId);
            }
            for (const cId of rx.products) {
                if (!cToR[cId]) cToR[cId] = [rId];
                else if (!cToR[cId].includes(rId)) cToR[cId].push(rId);
            }
        }
    }
}
