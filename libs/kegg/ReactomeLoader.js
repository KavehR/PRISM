/**
 * ReactomeLoader — Fetches pathway event hierarchies from Reactome.
 *
 * Single call: /ContentService/data/pathway/{stId}/containedEvents
 * Returns all sub-events (reactions + sub-pathways) with names.
 *
 * Graph model: events as nodes, sub-pathway membership as edges.
 * Category = top-level sub-pathway name.
 *
 * Output: normalized graph compatible with NetworkRenderer.
 */

const REACTOME_API = 'https://reactome.org/ContentService';

// Reactome top-level category colors
const REACTOME_COLORS = {
    'Metabolism':                0x6C8EBF,
    'Signal Transduction':      0x82B366,
    'Gene Expression':          0xD6B656,
    'Cell Cycle':               0x9673A6,
    'Immune System':            0xD97B6C,
    'DNA Repair':               0x5FB5B0,
    'Programmed Cell Death':    0xC87FAD,
    'Cellular responses':       0xE8A848,
    'Transport':                0xD4A76A,
    'Developmental Biology':    0x8C9AA0,
    'Hemostasis':               0x7DA4C4,
    'Muscle contraction':       0xE6977E,
    'Neuronal System':          0x44AAFF,
    'Chromatin organization':   0xCCCC44,
    'Vesicle-mediated transport': 0x44CCCC,
};

export class ReactomeLoader {
    /**
     * @param {string} pathwayId - Reactome stable ID (e.g. 'R-HSA-1430728')
     */
    constructor(pathwayId) {
        this.pathwayId = pathwayId;
        this._graph = null;
    }

    async load() {
        try {
            const resp = await fetch(
                `${REACTOME_API}/data/pathway/${this.pathwayId}/containedEvents`,
                { headers: { 'Accept': 'application/json' } }
            );
            if (!resp.ok) return null;
            const events = await resp.json();
            if (!Array.isArray(events) || !events.length) return null;

            return this._buildGraph(events);
        } catch (e) {
            console.warn('[ReactomeLoader] fetch failed:', e.message);
            return null;
        }
    }

    get graph() { return this._graph; }

    _buildGraph(events) {
        const nodes = new Map();
        const edges = [];

        // Build event lookup and find top-level sub-pathways
        const eventMap = new Map();
        for (const ev of events) {
            eventMap.set(ev.stId, ev);
        }

        // Each event's eventOf[0] is its parent pathway
        // Use displayName as node label, parent pathway as category
        const parentMap = new Map(); // stId → parent displayName

        for (const ev of events) {
            // Find the immediate parent in this pathway
            let parentName = null;
            if (ev.eventOf) {
                for (const p of ev.eventOf) {
                    if (p.stId === this.pathwayId) {
                        parentName = ev.displayName; // top-level child
                        break;
                    }
                    if (eventMap.has(p.stId)) {
                        parentName = p.displayName;
                        break;
                    }
                }
            }

            // Assign category from the nearest ancestor that's a direct child of root
            const cat = this._findTopCategory(ev, eventMap) || parentName || 'Other';

            nodes.set(ev.stId, {
                id: ev.stId,
                name: ev.displayName || ev.stId,
                x: 0, y: 0, z: 0,
                category: cat,
            });
        }

        // Create edges: connect each event to its closest ancestor in the event list
        for (const ev of events) {
            if (!ev.eventOf) continue;
            for (const p of ev.eventOf) {
                if (eventMap.has(p.stId) && p.stId !== ev.stId) {
                    edges.push({ from: p.stId, to: ev.stId, reactionId: null, name: '' });
                    break; // only connect to nearest ancestor
                }
            }
        }

        // Also connect events within the same category that aren't yet linked
        // (ensures isolated leaf nodes have at least one edge)
        const catGroups2 = new Map();
        for (const [id, node] of nodes) catGroups2.has(node.category) ? catGroups2.get(node.category).push(id) : catGroups2.set(node.category, [id]);
        const linked = new Set(edges.flatMap(e => [e.from, e.to]));
        for (const [, group] of catGroups2) {
            const unlinked = group.filter(id => !linked.has(id));
            if (unlinked.length > 0 && group.length > unlinked.length) {
                const anchor = group.find(id => linked.has(id)) || group[0];
                for (const id of unlinked) {
                    edges.push({ from: anchor, to: id, reactionId: null, name: '' });
                }
            }
        }

        // Assign spatial positions: category → z layer, sequential within category
        const catGroups = new Map();
        for (const [id, node] of nodes) {
            if (!catGroups.has(node.category)) catGroups.set(node.category, []);
            catGroups.get(node.category).push(node);
        }
        let zIdx = 0;
        for (const [, group] of catGroups) {
            const cols = Math.ceil(Math.sqrt(group.length));
            for (let i = 0; i < group.length; i++) {
                group[i].x = (i % cols) * 20;
                group[i].y = Math.floor(i / cols) * 20;
                group[i].z = zIdx;
            }
            zIdx++;
        }

        // Build categories map for compatibility
        const categories = new Map();
        for (const [id, node] of nodes) {
            categories.set(id, node.category);
        }

        this._graph = {
            mapId: this.pathwayId,
            nodes, edges,
            subPathways: [...catGroups.keys()].map((name, i) => ({
                id: `rctm_${i}`, name,
                x1: 0, y1: 0, x2: 100, y2: 100
            })),
            categories,
            meta: {
                nodeCount: nodes.size,
                edgeCount: edges.length,
                source: 'Reactome',
                fetchedAt: Date.now()
            }
        };
        return this._graph;
    }

    /**
     * Walk up eventOf chain to find the top-level sub-pathway category.
     */
    _findTopCategory(ev, eventMap) {
        const visited = new Set();
        let current = ev;
        while (current?.eventOf) {
            if (visited.has(current.stId)) break;
            visited.add(current.stId);
            for (const p of current.eventOf) {
                if (p.stId === this.pathwayId) {
                    return current.displayName;
                }
                if (eventMap.has(p.stId)) {
                    current = eventMap.get(p.stId);
                    break;
                }
            }
        }
        return null;
    }
}

export { REACTOME_COLORS };
