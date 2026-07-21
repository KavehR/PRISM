/**
 * EntityRegistry — Centralized registry of biochemical entities for Metacube.
 *
 * Every KEGG entity (compound, reaction, enzyme, pathway, category) is
 * registered here with typed bidirectional relationships. Multiple
 * visualization layers (pathway↔reaction cubes, KEGG metabolic network,
 * future enzyme view) all register their entities into this shared
 * registry, enabling cross-view selection and highlighting.
 *
 * Usage:
 *   import { entityRegistry } from './mc-entity-registry.js';
 *
 *   // Register entities
 *   entityRegistry.register('C00001', 'compound', 'H2O', { category: 'Carbohydrate metabolism' });
 *   entityRegistry.register('R00200', 'reaction', 'Citrate synthase');
 *   entityRegistry.link('C00001', 'R00200', 'substrate_of');
 *
 *   // Query
 *   entityRegistry.get('C00001');                    // → Entity
 *   entityRegistry.related('C00001', 'substrate_of'); // → ['R00200']
 *   entityRegistry.ofType('compound');                // → [Entity, ...]
 *   entityRegistry.ofCategory('Carbohydrate metabolism'); // → [Entity, ...]
 */

// ── Entity types ───────────────────────────────────────────────────────────
export const EntityType = {
    COMPOUND: 'compound',   // C00001 — metabolite
    REACTION: 'reaction',   // R00200 — biochemical transformation
    ENZYME:   'enzyme',     // K00161 / EC 1.1.1.1 — catalyst
    PATHWAY:  'pathway',    // map00010 — functional grouping
    CATEGORY: 'category',   // "Carbohydrate metabolism" — BRITE classification
};

// ── Relationship types (forward → inverse) ─────────────────────────────────
const REL_INVERSE = {
    substrate_of:  'has_substrate',
    has_substrate: 'substrate_of',
    product_of:    'has_product',
    has_product:   'product_of',
    catalyzes:     'catalyzed_by',
    catalyzed_by:  'catalyzes',
    in_pathway:    'contains',
    contains:      'in_pathway',
    in_category:   'has_pathway',
    has_pathway:   'in_category',
    connects:      'connects',       // symmetric (compound↔compound via edge)
};

// ── Entity class ───────────────────────────────────────────────────────────
class Entity {
    constructor(keggId, type, name, metadata = {}) {
        this.keggId = keggId;
        this.type = type;
        this.name = name;
        this.metadata = metadata;        // { category, subPathway, ... }
        this._rels = new Map();          // relType → Set<keggId>
    }

    addRel(relType, targetId) {
        if (!this._rels.has(relType)) this._rels.set(relType, new Set());
        this._rels.get(relType).add(targetId);
    }

    getRel(relType) {
        const s = this._rels.get(relType);
        return s ? [...s] : [];
    }

    get allRelated() {
        const ids = new Set();
        for (const s of this._rels.values()) for (const id of s) ids.add(id);
        return [...ids];
    }
}

// ── Registry singleton ─────────────────────────────────────────────────────
class EntityRegistry {
    constructor() {
        this._entities = new Map();  // keggId → Entity
        this._byType = new Map();   // type → Set<keggId>
        this._byCat = new Map();    // category → Set<keggId>
    }

    // ── Registration ───────────────────────────────────────────────────
    register(keggId, type, name, metadata = {}) {
        let e = this._entities.get(keggId);
        if (e) {
            // Merge: update name if empty, merge metadata
            if (name && !e.name) e.name = name;
            Object.assign(e.metadata, metadata);
        } else {
            e = new Entity(keggId, type, name, metadata);
            this._entities.set(keggId, e);
            if (!this._byType.has(type)) this._byType.set(type, new Set());
            this._byType.get(type).add(keggId);
        }
        // Index by category
        if (metadata.category) {
            if (!this._byCat.has(metadata.category))
                this._byCat.set(metadata.category, new Set());
            this._byCat.get(metadata.category).add(keggId);
        }
        return e;
    }

    // ── Relationships ──────────────────────────────────────────────────
    link(fromId, toId, relType) {
        const from = this._entities.get(fromId);
        const to = this._entities.get(toId);
        if (!from || !to) return;
        from.addRel(relType, toId);
        const inv = REL_INVERSE[relType] || relType;
        to.addRel(inv, fromId);
    }

    // ── Queries ────────────────────────────────────────────────────────
    get(keggId) { return this._entities.get(keggId) || null; }
    has(keggId) { return this._entities.has(keggId); }

    related(keggId, relType) {
        const e = this._entities.get(keggId);
        return e ? e.getRel(relType) : [];
    }

    allRelated(keggId) {
        const e = this._entities.get(keggId);
        return e ? e.allRelated : [];
    }

    ofType(type) {
        const ids = this._byType.get(type);
        if (!ids) return [];
        return [...ids].map(id => this._entities.get(id));
    }

    ofCategory(category) {
        const ids = this._byCat.get(category);
        if (!ids) return [];
        return [...ids].map(id => this._entities.get(id));
    }

    get categories() {
        return [...this._byCat.keys()].sort();
    }

    get size() { return this._entities.size; }

    stats() {
        const s = {};
        for (const [type, ids] of this._byType) s[type] = ids.size;
        s.total = this._entities.size;
        s.categories = this._byCat.size;
        s.relationships = 0;
        for (const e of this._entities.values())
            for (const rel of e._rels.values()) s.relationships += rel.size;
        return s;
    }

    // ── Bulk operations ────────────────────────────────────────────────
    clear() {
        this._entities.clear();
        this._byType.clear();
        this._byCat.clear();
    }

    /** Populate from a KEGGLoader graph result */
    populateFromKEGG(graph) {
        const { nodes, edges, categories, subPathways } = graph;

        // Register categories
        if (categories) {
            const catNames = new Set(categories.values());
            for (const cat of catNames) {
                this.register(cat, EntityType.CATEGORY, cat);
            }
        }

        // Register pathways (sub-pathways from rects)
        if (subPathways) {
            for (const r of subPathways) {
                const cat = categories?.get(r.id) || null;
                this.register(r.id, EntityType.PATHWAY, r.name, { category: cat });
                if (cat) this.link(r.id, cat, 'in_category');
            }
        }

        // Register compounds
        for (const [id, node] of nodes) {
            this.register(id, EntityType.COMPOUND, node.name, {
                category: node.category,
                subPathway: node.subPathway,
                x: node.x, y: node.y
            });
            if (node.subPathway) this.link(id, node.subPathway, 'in_pathway');
        }

        // Register reactions from edges + link to compounds
        for (const edge of edges) {
            if (edge.reactionId) {
                this.register(edge.reactionId, EntityType.REACTION,
                    edge.name || edge.reactionId);
                this.link(edge.from, edge.reactionId, 'substrate_of');
                this.link(edge.to, edge.reactionId, 'product_of');
            }
            // Direct compound↔compound connection
            this.link(edge.from, edge.to, 'connects');
        }

        console.info('[EntityRegistry] populated from KEGG:', this.stats());
    }

    /** Populate from an existing MCProject (pathway↔reaction view) */
    populateFromProject(project) {
        if (!project?.children) return;
        for (const child of project.children) {
            if (!child.children?.[0]?.data) continue;
            for (const row of child.children[0].data) {
                const [pathway, , reaction] = row;
                if (pathway && !pathway.startsWith('unknown')) {
                    this.register(pathway, EntityType.PATHWAY, pathway);
                }
                if (reaction) {
                    this.register(reaction, EntityType.REACTION, reaction);
                    if (pathway) this.link(reaction, pathway, 'in_pathway');
                    // Also register clean R-number alias so cross-view links
                    // attach when a KEGG map is loaded (either order)
                    const m = reaction.match(/^(R\d{5})/);
                    if (m && m[1] !== reaction) {
                        this.register(m[1], EntityType.REACTION, m[1]);
                    }
                }
            }
        }
        console.info('[EntityRegistry] populated from project:', this.stats());
    }

    /**
     * Pre-populate from the static KEGG reaction catalog (kegg_reactions.json).
     * Registers all ~12K R-numbers so cross-view lookups succeed regardless
     * of which KEGG map is currently loaded. Compound links attach later
     * when populateFromKEGG runs (register() merges into existing entities).
     * @param {Object} catalog - { "R00001": "description", ... }
     */
    populateFromReactionCatalog(catalog) {
        if (!catalog) return;
        let count = 0;
        for (const [rId, desc] of Object.entries(catalog)) {
            this.register(rId, EntityType.REACTION, desc);
            count++;
        }
        console.info(`[EntityRegistry] pre-populated ${count} reactions from catalog`);
    }
}

// Singleton
export const entityRegistry = new EntityRegistry();
