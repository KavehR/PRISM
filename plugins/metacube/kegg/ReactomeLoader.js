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

        // Filter to dict entries only (API sometimes returns bare ints)
        const validEvents = events.filter(e => e && typeof e === 'object' && e.stId);

        // Separate pathways (containers) from reactions (leaves)
        const pathways = validEvents.filter(e => e.className === 'Pathway');
        const reactions = validEvents.filter(e => e.className !== 'Pathway');

        // Top-level sub-pathways = those whose eventOf references the root
        const topLevel = new Set();
        for (const ev of validEvents) {
            if (ev.eventOf) {
                for (const p of ev.eventOf) {
                    if (p.stId === this.pathwayId) { topLevel.add(ev.stId); break; }
                }
            }
        }

        // Assign category = top-level pathway name (from eventOf or first word match)
        const topNames = new Map();
        for (const pw of pathways) {
            if (topLevel.has(pw.stId)) topNames.set(pw.stId, pw.displayName);
        }

        // Register all events as nodes
        for (const ev of validEvents) {
            // Assign category: direct top-level child → own name, else → best prefix match
            let cat = 'Other';
            if (topLevel.has(ev.stId)) {
                cat = ev.displayName;
            } else {
                // Find the top-level pathway whose name is a prefix of this event's name
                for (const [, name] of topNames) {
                    if (ev.displayName && ev.displayName.startsWith(name.split(' ')[0])) {
                        cat = name; break;
                    }
                }
                // Fallback: use className
                if (cat === 'Other') cat = ev.className || 'Other';
            }

            nodes.set(ev.stId, {
                id: ev.stId,
                name: ev.displayName || ev.stId,
                x: 0, y: 0, z: 0,
                category: cat,
            });
        }

        // Build edges: Pathway → contained Reactions (sequential adjacency)
        // The containedEvents list is in DFS order: Pathway, its Reactions, next Pathway...
        // Strategy: track the current Pathway; link each subsequent Reaction to it.
        let currentPw = null;
        for (const ev of validEvents) {
            if (ev.className === 'Pathway') {
                // Connect sub-pathways to their parent if eventOf is available
                if (currentPw && ev.eventOf) {
                    for (const p of ev.eventOf) {
                        if (nodes.has(p.stId)) {
                            edges.push({ from: p.stId, to: ev.stId, reactionId: null, name: '' });
                            break;
                        }
                    }
                }
                currentPw = ev.stId;
            } else if (currentPw) {
                // Reaction follows current Pathway → connect
                edges.push({ from: currentPw, to: ev.stId, reactionId: null, name: '' });
            }
        }

        // Connect top-level pathways to each other (chain)
        const topArr = [...topLevel];
        for (let i = 0; i < topArr.length - 1; i++) {
            edges.push({ from: topArr[i], to: topArr[i + 1], reactionId: null, name: '' });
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
