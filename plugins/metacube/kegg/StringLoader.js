/**
 * StringLoader — Fetches protein interaction networks from STRING-DB.
 *
 * Single call: /api/json/network?identifiers=...&species=...
 * Returns interaction pairs with confidence scores.
 *
 * Output: normalized graph compatible with NetworkRenderer.
 */

import { dataUrl } from '../../../src/utils/appUrls.js';

const STRING_API = 'api/cors-proxy.php/string-db.org/api/json';

// Functional category colors (STRING evidence channels)
const STRING_COLORS = {
    'query':       0x44AAFF,  // blue — query proteins
    'interactor':  0xFFAA44,  // orange — discovered interactors
};

export class StringLoader {
    /**
     * @param {string[]} proteins - Gene/protein names (e.g. ['TP53','BRCA1'])
     * @param {number} [species=9606] - NCBI taxonomy ID (9606 = human)
     * @param {number} [limit=20] - Max additional interactors per query protein
     */
    constructor(proteins, species = 9606, limit = 20) {
        this.proteins = proteins;
        this.species = species;
        this.limit = limit;
        this._graph = null;
    }

    async load() {
        const ids = this.proteins.join('%0A');
        const url = `${STRING_API}/network?identifiers=${ids}&species=${this.species}&limit=${this.limit}&caller_identity=prism_ciesm`;

        try {
            const resp = await fetch(dataUrl(url));
            if (!resp.ok) return null;
            const data = await resp.json();
            if (!Array.isArray(data) || !data.length) return null;

            return this._buildGraph(data);
        } catch (e) {
            console.warn('[StringLoader] fetch failed:', e.message);
            return null;
        }
    }

    get graph() { return this._graph; }

    _buildGraph(interactions) {
        const querySet = new Set(this.proteins.map(p => p.toUpperCase()));
        const nodes = new Map();
        const edges = [];

        // Collect all unique proteins
        for (const ix of interactions) {
            const a = ix.preferredName_A;
            const b = ix.preferredName_B;
            if (!nodes.has(a)) {
                const isQuery = querySet.has(a.toUpperCase());
                nodes.set(a, {
                    id: a, name: a,
                    x: 0, y: 0, z: isQuery ? 0 : 1,
                    category: isQuery ? 'query' : 'interactor',
                });
            }
            if (!nodes.has(b)) {
                const isQuery = querySet.has(b.toUpperCase());
                nodes.set(b, {
                    id: b, name: b,
                    x: 0, y: 0, z: isQuery ? 0 : 1,
                    category: isQuery ? 'query' : 'interactor',
                });
            }
            edges.push({
                from: a, to: b,
                reactionId: null,
                name: `score: ${ix.score.toFixed(3)}`
            });
        }

        // Assign spread positions — query proteins in inner ring, interactors outer
        let qi = 0, ii = 0;
        const queryNodes = [], interNodes = [];
        for (const [, node] of nodes) {
            if (node.category === 'query') queryNodes.push(node);
            else interNodes.push(node);
        }
        for (let j = 0; j < queryNodes.length; j++) {
            const a = (j / queryNodes.length) * Math.PI * 2;
            queryNodes[j].x = Math.cos(a) * 200 + 500;
            queryNodes[j].y = Math.sin(a) * 200 + 500;
        }
        for (let j = 0; j < interNodes.length; j++) {
            const a = (j / interNodes.length) * Math.PI * 2;
            interNodes[j].x = Math.cos(a) * 500 + 500;
            interNodes[j].y = Math.sin(a) * 500 + 500;
        }

        this._graph = {
            mapId: `string_${this.proteins.join('_')}`,
            nodes, edges,
            subPathways: [],
            categories: new Map(),
            meta: {
                nodeCount: nodes.size,
                edgeCount: edges.length,
                source: 'STRING',
                fetchedAt: Date.now()
            }
        };
        return this._graph;
    }
}

export { STRING_COLORS };
