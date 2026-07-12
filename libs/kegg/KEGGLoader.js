/**
 * KEGGLoader — Fetches and parses KEGG metabolic pathway data into a graph.
 *
 * Usage:
 *   const loader = new KEGGLoader('map01100');
 *   const graph = await loader.load(); // { nodes, edges, subPathways, meta }
 *
 * Caches in localStorage to avoid repeated API calls.
 */

const KEGG_REST = 'https://rest.kegg.jp';
const CACHE_PREFIX = 'kegg_cache_';
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days

export class KEGGLoader {
    constructor(mapId = 'map01100') {
        this.mapId = mapId;
        this._graph = null;
    }

    async load() {
        // Try cache first
        const cached = this._readCache();
        if (cached) {
            this._graph = cached;
            return cached;
        }

        // Fetch all data in parallel where possible
        const [confText, reactionIds, compoundSubPaths] = await Promise.all([
            this._fetch(`/get/${this.mapId}/conf`),
            this._fetchReactionIds(),
            this._fetchCompoundSubPathways()
        ]);

        // 1. Parse compound nodes from conf file
        const nodes = this._parseConf(confText);

        // 2. Fetch reaction equations (batched)
        const edges = await this._fetchReactionEquations(reactionIds, nodes);

        // 3. Assign Z-axis from sub-pathway membership
        this._assignZFromSubPathways(nodes, compoundSubPaths);

        // 4. Build final graph
        this._graph = {
            mapId: this.mapId,
            nodes,       // Map<compoundId, { id, name, x, y, z, subPathways: string[] }>
            edges,       // [{ reactionId, substrates: string[], products: string[], enzyme }]
            meta: {
                nodeCount: nodes.size,
                edgeCount: edges.length,
                fetchedAt: Date.now()
            }
        };

        this._writeCache(this._graph);
        return this._graph;
    }

    get graph() { return this._graph; }

    // ── Conf file parser ──────────────────────────────────────────────────
    _parseConf(text) {
        const nodes = new Map();
        if (!text) return nodes;

        // Format: filled_circ (X,Y) R /dbget-bin/www_bget?ID ID (Name)
        const re = /filled_circ\s+\((\d+),(\d+)\)\s+\d+\s+\S+\s+(C\d{5}|G\d{5})\s*(?:\((.+?)\))?/g;
        let m;
        while ((m = re.exec(text)) !== null) {
            const id = m[3];
            const name = m[4] || id;
            const x = parseInt(m[1], 10);
            const y = parseInt(m[2], 10);
            if (!nodes.has(id)) {
                nodes.set(id, { id, name, x, y, z: 0, subPathways: [] });
            }
        }
        return nodes;
    }

    // ── Fetch reaction IDs for this map ───────────────────────────────────
    async _fetchReactionIds() {
        const text = await this._fetch(`/link/reaction/${this.mapId}`);
        if (!text) return [];
        const ids = [];
        for (const line of text.split('\n')) {
            const parts = line.split('\t');
            if (parts.length >= 2 && parts[1].startsWith('rn:')) {
                ids.push(parts[1].replace('rn:', ''));
            }
        }
        return ids;
    }

    // ── Fetch reaction equations in batches ────────────────────────────────
    async _fetchReactionEquations(reactionIds, nodes) {
        const edges = [];
        const BATCH = 10; // KEGG allows multi-get with + separator

        for (let i = 0; i < reactionIds.length; i += BATCH) {
            const batch = reactionIds.slice(i, i + BATCH);
            const text = await this._fetch(`/get/${batch.join('+')}`);
            if (!text) continue;

            // Parse multi-entry response
            const entries = text.split('///');
            for (const entry of entries) {
                const edge = this._parseReactionEntry(entry.trim(), nodes);
                if (edge) edges.push(edge);
            }

            // Polite delay between batches
            if (i + BATCH < reactionIds.length) {
                await new Promise(r => setTimeout(r, 100));
            }
        }
        return edges;
    }

    _parseReactionEntry(text, nodes) {
        if (!text) return null;

        let reactionId = null, equation = null, enzyme = null, name = null;
        for (const line of text.split('\n')) {
            if (line.startsWith('ENTRY')) {
                const m = line.match(/ENTRY\s+(R\d{5})/);
                if (m) reactionId = m[1];
            } else if (line.startsWith('NAME')) {
                name = line.replace('NAME', '').trim();
            } else if (line.startsWith('EQUATION')) {
                equation = line.replace('EQUATION', '').trim();
            } else if (line.startsWith('ENZYME')) {
                enzyme = line.replace('ENZYME', '').trim();
            }
        }

        if (!reactionId || !equation) return null;

        // Parse equation: "C01083 + C00001 <=> 2 C00031"
        const [lhs, rhs] = equation.split('<=>').map(s => s?.trim());
        if (!lhs || !rhs) return null;

        const parseCompounds = (side) => {
            const compounds = [];
            const re = /(C\d{5})/g;
            let m;
            while ((m = re.exec(side)) !== null) {
                if (nodes.has(m[1])) compounds.push(m[1]);
            }
            return compounds;
        };

        const substrates = parseCompounds(lhs);
        const products = parseCompounds(rhs);

        // Only include edges where at least one substrate AND one product exist in our node set
        if (!substrates.length || !products.length) return null;

        return { reactionId, name, substrates, products, enzyme };
    }

    // ── Sub-pathway membership (for Z-axis assignment) ────────────────────
    async _fetchCompoundSubPathways() {
        // Get all pathways this map's compounds belong to (excluding the overview map itself)
        // We use the link/pathway endpoint for the specific compounds
        const text = await this._fetch(`/link/pathway/compound`);
        if (!text) return new Map();

        // Build compound → sub-pathways map
        const map = new Map(); // compoundId → Set<pathwayId>
        for (const line of text.split('\n')) {
            const parts = line.split('\t');
            if (parts.length < 2) continue;
            const cpd = parts[0].replace('cpd:', '');
            const path = parts[1].replace('path:', '');
            // Skip the overview maps themselves
            if (path === this.mapId || path === 'map01100' || path === 'map01110' || path === 'map01120') continue;
            if (!cpd.startsWith('C')) continue;

            if (!map.has(cpd)) map.set(cpd, new Set());
            map.get(cpd).add(path);
        }
        return map;
    }

    // ── Z-axis assignment based on sub-pathway clustering ─────────────────
    _assignZFromSubPathways(nodes, compoundSubPaths) {
        // Collect all unique sub-pathways referenced by our nodes
        const subPathSet = new Set();
        for (const [cpdId, paths] of compoundSubPaths) {
            if (nodes.has(cpdId)) {
                for (const p of paths) subPathSet.add(p);
            }
        }

        // Assign Z index per sub-pathway (sorted for determinism)
        const subPathList = [...subPathSet].sort();
        const zStep = 100; // spacing between Z layers
        const pathToZ = new Map();
        for (let i = 0; i < subPathList.length; i++) {
            pathToZ.set(subPathList[i], i * zStep);
        }

        // Assign Z to each node based on its PRIMARY sub-pathway (first one found)
        for (const [cpdId, node] of nodes) {
            const paths = compoundSubPaths.get(cpdId);
            if (paths && paths.size > 0) {
                const primaryPath = [...paths].sort()[0];
                node.z = pathToZ.get(primaryPath) || 0;
                node.subPathways = [...paths];
            }
        }
    }

    // ── Fetch helper with error handling ──────────────────────────────────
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
            // Restore Map from serialized form
            data.nodes = new Map(data._nodeEntries);
            delete data._nodeEntries;
            return data;
        } catch { return null; }
    }

    _writeCache(graph) {
        try {
            const serializable = {
                ...graph,
                _nodeEntries: [...graph.nodes.entries()],
                nodes: undefined
            };
            localStorage.setItem(this._cacheKey(), JSON.stringify(serializable));
        } catch (e) {
            console.warn('[KEGGLoader] cache write failed:', e.message);
        }
    }

    // ── Utility: get adjacency list ───────────────────────────────────────
    getAdjacency() {
        if (!this._graph) return new Map();
        const adj = new Map(); // compoundId → Set<compoundId>
        for (const edge of this._graph.edges) {
            for (const s of edge.substrates) {
                if (!adj.has(s)) adj.set(s, new Set());
                for (const p of edge.products) adj.get(s).add(p);
            }
            for (const p of edge.products) {
                if (!adj.has(p)) adj.set(p, new Set());
                for (const s of edge.substrates) adj.get(p).add(s);
            }
        }
        return adj;
    }
}
