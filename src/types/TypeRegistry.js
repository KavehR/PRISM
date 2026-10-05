/**
 * TypeRegistry.js - One registration per dataset type, keyed by a stable id.
 *
 * Datasets store the type id. Files and spin-off pages written by older
 * versions hold the old type strings, which resolve through each type's
 * aliases. Core types register in src/types/; modules register their own.
 */

export class TypeRegistry {
    constructor() {
        this._types = new Map(); // id → registration
        this._aliases = new Map(); // alias → id
    }

    /**
     * @param {{id: string, label: string, aliases?: string[]}} def
     * @returns {Object} The registration
     */
    register(def) {
        if (!def?.id) throw new Error('Type registration needs an id');
        for (const name of [def.id, ...(def.aliases || [])]) {
            if (this._types.has(name) || this._aliases.has(name)) {
                throw new Error(`Type id or alias already registered: ${name}`);
            }
        }
        this._types.set(def.id, def);
        for (const alias of def.aliases || []) this._aliases.set(alias, def.id);
        return def;
    }

    /**
     * @param {string} idOrAlias
     * @returns {string} The type id; unknown strings come back unchanged
     */
    resolve(idOrAlias) {
        if (this._types.has(idOrAlias)) return idOrAlias;
        return this._aliases.get(idOrAlias) ?? idOrAlias;
    }

    /**
     * @param {string} idOrAlias
     * @returns {Object|null} The registration, or null for an unknown type
     */
    get(idOrAlias) {
        return this._types.get(this.resolve(idOrAlias)) || null;
    }

    /** @returns {Object[]} All registrations, in registration order */
    all() {
        return [...this._types.values()];
    }
}

export const typeRegistry = new TypeRegistry();
