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
        this._importers = new Map(); // id → importer
        this._formats = new Map(); // dataSource.format → format knowledge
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

    /**
     * A file-import format (Import Data panel). scan(fileMap) returns the
     * candidates it recognises; sniff(candidate, ctx) may read the file to
     * refine them; load(candidate, ctx) returns the result handed to the
     * host, or null when the candidate is not importable as it stands;
     * combine(results) may merge the results of one import (several files,
     * one dataset).
     * @param {{id: string, scan: Function, sniff?: Function, load?: Function, combine?: Function}} def
     * @returns {Object} The importer
     */
    registerImporter(def) {
        if (!def?.id || typeof def.scan !== 'function') throw new Error('Importer needs an id and scan()');
        if (this._importers.has(def.id)) throw new Error(`Importer already registered: ${def.id}`);
        this._importers.set(def.id, def);
        return def;
    }

    /** @returns {Object|null} */
    importer(id) {
        return this._importers.get(id) || null;
    }

    /** @returns {Object[]} All importers, in registration order */
    importers() {
        return [...this._importers.values()];
    }

    /**
     * What a module knows of a file format (dataSource.format), e.g. what
     * IHO files say. complete(options) fills the dataset options of a saved
     * entry with what its files' names give, where the entry does not say
     * it; grids(dataset, grids) fills the dataset with what its grids say
     * once its layer has read them (S-111 forecast periods from their times).
     * @param {{id: string, complete?: Function, grids?: Function}} def
     * @returns {Object} The format
     */
    registerFormat(def) {
        if (!def?.id) throw new Error('Format needs an id');
        if (this._formats.has(def.id)) throw new Error(`Format already registered: ${def.id}`);
        this._formats.set(def.id, def);
        return def;
    }

    /** @returns {Object|null} The format registered under that id */
    format(id) {
        return this._formats.get(id) || null;
    }
}

export const typeRegistry = new TypeRegistry();
