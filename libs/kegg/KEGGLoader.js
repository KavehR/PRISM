/**
 * KEGGLoader — Fetches and parses KEGG metabolic pathway data into a graph.
 *
 * Single fetch: /get/{mapId}/conf contains the complete graph topology:
 *   - filled_circ → compound nodes (x, y, id, name)
 *   - line         → reaction edges (coordinate path, reaction IDs, enzyme names)
 *   - rect         → sub-pathway regions (bounding box, pathway ID, name)
 *
 * Z-axis assignment: compounds inside a rect inherit that sub-pathway's Z layer.
 *
 * Usage:
 *   const graph = await new KEGGLoader('map01100').load();
 *   // { nodes, edges, subPathways, meta }
 */

// Route through local CORS proxy to avoid browser CORS blocks
const KEGG_REST = '/prism/api/cors-proxy.php/rest.kegg.jp';
const CACHE_PREFIX = 'kegg_cache_';
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days

export class KEGGLoader {
    constructor(mapId = 'map01100') {
        this.mapId = mapId;
        this._graph = null;
    }

    async load() {
        const cached = this._readCache();
        if (cached) { this._graph = cached; return cached; }

        const confText = await this._fetch(`/get/${this.mapId}/conf`);
        if (!confText) return null;

        // Parse everything from the single conf file
        const nodes = this._parseNodes(confText);
        const rects = this._parseRects(confText);
        const edges = this._parseEdges(confText, nodes);
        this._assignZ(nodes, rects);

        this._graph = {
            mapId: this.mapId,
            nodes,        // Map<compoundId, { id, name, x, y, z, subPathway }>
            edges,        // [{ reactionId, from, to, name }]
            subPathways: rects, // [{ id, name, x1, y1, x2, y2 }]
            meta: {
                nodeCount: nodes.size,
                edgeCount: edges.length,
                rectCount: rects.length,
                fetchedAt: Date.now()
            }
        };

        this._writeCache(this._graph);
        return this._graph;
    }

    get graph() { return this._graph; }

    // ── Compound nodes (filled_circ) ──────────────────────────────────────
    _parseNodes(text) {
        const nodes = new Map();
        const re = /filled_circ\s+\((\d+),(\d+)\)\s+\d+\s+\S+\s+(C\d{5}|G\d{5})\s*(?:\((.+?)\))?/g;
        let m;
        while ((m = re.exec(text)) !== null) {
            const id = m[3];
            if (!nodes.has(id)) {
                nodes.set(id, {
                    id, name: m[4] || id,
                    x: parseInt(m[1], 10),
                    y: parseInt(m[2], 10),
                    z: 0, subPathway: null
                });
            }
        }
        return nodes;
    }

    // ── Sub-pathway regions (rect) ────────────────────────────────────────
    _parseRects(text) {
        const rects = [];
        const re = /rect\s+\((\d+),(\d+)\)\s+\((\d+),(\d+)\)\s+\S+\s+(map\d{5}):\s*(.+)/g;
        let m;
        while ((m = re.exec(text)) !== null) {
            rects.push({
                id: m[5], name: m[6].trim(),
                x1: parseInt(m[1], 10), y1: parseInt(m[2], 10),
                x2: parseInt(m[3], 10), y2: parseInt(m[4], 10)
            });
        }
        return rects;
    }

    // ── Reaction edges (line) ─────────────────────────────────────────────
    _parseEdges(text, nodes) {
        const edges = [];
        // Build spatial index for fast nearest-node lookup
        const nodeArr = [...nodes.values()];

        for (const raw of text.split('\n')) {
            if (!raw.startsWith('line ')) continue;

            // Extract coordinate list: line (x1,y1,x2,y2,...) thickness URL label
            const coordMatch = raw.match(/^line\s+\(([^)]+)\)/);
            if (!coordMatch) continue;
            const coords = coordMatch[1].split(',').map(Number);
            if (coords.length < 4) continue;

            // First and last (x,y) pair
            const x0 = coords[0], y0 = coords[1];
            const x1 = coords[coords.length - 2], y1 = coords[coords.length - 1];

            // Find nearest compound to each endpoint
            const from = _nearest(nodeArr, x0, y0, 30);
            const to = _nearest(nodeArr, x1, y1, 30);
            if (!from || !to || from.id === to.id) continue;

            // Extract reaction ID(s) from URL
            const urlMatch = raw.match(/www_bget\?([^\s]+)/);
            const label = urlMatch ? urlMatch[1] : '';
            const rxMatch = label.match(/R\d{5}/);
            const reactionId = rxMatch ? rxMatch[0] : null;

            // Extract enzyme/name from the label portion after the tab
            const parts = raw.split('\t');
            const name = parts.length >= 3 ? parts[2].trim() : reactionId;

            edges.push({ reactionId, from: from.id, to: to.id, name });
        }
        return edges;
    }

    // ── Z-axis from nearest sub-pathway rect ────────────────────────────
    _assignZ(nodes, rects) {
        if (!rects.length) return;
        rects.sort((a, b) => a.id.localeCompare(b.id));

        // Precompute rect centers
        const centers = rects.map(r => ({
            cx: (r.x1 + r.x2) / 2, cy: (r.y1 + r.y2) / 2
        }));

        for (const [, node] of nodes) {
            let bestI = 0, bestD = Infinity;
            for (let i = 0; i < centers.length; i++) {
                const dx = node.x - centers[i].cx;
                const dy = node.y - centers[i].cy;
                const d = dx * dx + dy * dy;
                if (d < bestD) { bestD = d; bestI = i; }
            }
            node.z = bestI;
            node.subPathway = rects[bestI].id;
        }
    }

    // ── Fetch ─────────────────────────────────────────────────────────────
    async _fetch(endpoint) {
        try {
            const resp = await fetch(`${KEGG_REST}${endpoint}`);
            if (!resp.ok) return null;
            return await resp.text();
        } catch (e) {
            console.warn(`[KEGGLoader] fetch failed: ${endpoint}`, e.message);
            return null;
        }
    }

    // ── LocalStorage cache ────────────────────────────────────────────────
    _cacheKey() { return `${CACHE_PREFIX}${this.mapId}`; }

    _readCache() {
        try {
            const raw = localStorage.getItem(this._cacheKey());
            if (!raw) return null;
            const data = JSON.parse(raw);
            if (Date.now() - data.meta.fetchedAt > CACHE_TTL) {
                localStorage.removeItem(this._cacheKey());
                return null;
            }
            data.nodes = new Map(data._nodeEntries);
            delete data._nodeEntries;
            if (!data.nodes.size) {
                localStorage.removeItem(this._cacheKey());
                return null;
            }
            return data;
        } catch { return null; }
    }

    _writeCache(graph) {
        if (!graph.nodes.size) return;
        try {
            localStorage.setItem(this._cacheKey(), JSON.stringify({
                ...graph,
                _nodeEntries: [...graph.nodes.entries()],
                nodes: undefined
            }));
        } catch (e) {
            console.warn('[KEGGLoader] cache write failed:', e.message);
        }
    }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function _nearest(nodes, x, y, maxDist) {
    let best = null, bestD = maxDist * maxDist;
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const dx = n.x - x, dy = n.y - y;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = n; }
    }
    return best;
}
