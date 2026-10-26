/**
 * TypeRegistry.js - One registration per dataset type, keyed by a stable id.
 *
 * Datasets store the type id. Files and spin-off pages written by older
 * versions hold the old type strings, which resolve through each type's
 * aliases. Core types register in src/types/; modules register their own,
 * and what else they add: importers, file formats, volume effects, analysis
 * sections, control sections.
 */

export class TypeRegistry {
    constructor() {
        this._types = new Map(); // id → registration
        this._aliases = new Map(); // alias → id
        this._importers = new Map(); // id → importer
        this._formats = new Map(); // dataSource.format → format knowledge
        this._volumeEffects = new Map(); // id → volume effect
        this._analysisSections = new Map(); // id → analysis section
        this._controlSections = new Map(); // id → control section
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
     * refine them (candidate.drop: the file is not this format after all,
     * off the list); load(candidate, ctx) returns the result handed to the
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

    /**
     * A volume effect (a module's): a GLSL piece the volume shaders include
     * once, behind the effect's define, whose `apply` function colours a
     * sample — `vec3 apply(vec3 color, vec3 coord)`, coord in texture space;
     * it may read the volume (`map`) and PI — and the uniforms it reads
     * (`uniforms()` makes a volume's own, added the first time the effect is
     * used there; `dispose(uniforms)` frees them). Its controls, if any, sit
     * on the timeline: `timeline` {row(app, mount) → element, shows(dataset)
     * → whether its row shows, feed(app) → {setProgress} the animator plays,
     * state(app) → {key, serialize, deserialize} for project files,
     * spinoff → {key, settings(app)} for spin-off manifests}.
     * Registered before the volume renderer makes its shaders (at import).
     * @param {{id: string, glsl: string, apply: string, uniforms: Function, dispose?: Function, timeline?: Object}} def
     * @returns {Object} The effect
     */
    registerVolumeEffect(def) {
        if (!def?.id || typeof def.glsl !== 'string' || !def.apply || typeof def.uniforms !== 'function') {
            throw new Error('Volume effect needs an id, glsl, apply and uniforms()');
        }
        if (this._volumeEffects.has(def.id)) throw new Error(`Volume effect already registered: ${def.id}`);
        this._volumeEffects.set(def.id, def);
        return def;
    }

    /** @returns {Object|null} */
    volumeEffect(id) {
        return this._volumeEffects.get(id) || null;
    }

    /** @returns {Object[]} All volume effects, in registration order */
    volumeEffects() {
        return [...this._volumeEffects.values()];
    }

    /**
     * An analysis section (a module's) of the Data Analysis panel, built once
     * under its Sting Ray-Probe: `build(panel, body)` → the section, whose
     * `folder` element the panel shows while `applies(panel)` holds for the
     * selection. The panel passes on its redraws (`refresh(section)`: a
     * selection, data loaded, the panel shown or docked), the timeline's
     * progress (`playhead(section, progress)`) and its end (`dispose`).
     * @param {{id: string, build: Function, applies: Function, refresh?: Function, playhead?: Function, dispose?: Function}} def
     * @returns {Object} The section's registration
     */
    registerAnalysisSection(def) {
        if (!def?.id || typeof def.build !== 'function' || typeof def.applies !== 'function') {
            throw new Error('Analysis section needs an id, build() and applies()');
        }
        if (this._analysisSections.has(def.id)) throw new Error(`Analysis section already registered: ${def.id}`);
        this._analysisSections.set(def.id, def);
        return def;
    }

    /** @returns {Object[]} All analysis sections, in registration order */
    analysisSections() {
        return [...this._analysisSections.values()];
    }

    /**
     * A control section (a module's or a plugin's) of Visualization Controls,
     * placed under the selection's folders at each selection it applies to
     * (ControlFactory.showSections): `applies(datasets, app)` is asked with
     * the selection's datasets (one, or a group's children); `build(app)` →
     * the section, its `element` placed, made once and kept; `refresh(section,
     * datasets, app)` at each selection it applies to.
     * @param {{id: string, applies: Function, build: Function, refresh?: Function}} def
     * @returns {Object} The section's registration
     */
    registerControlSection(def) {
        if (!def?.id || typeof def.build !== 'function' || typeof def.applies !== 'function') {
            throw new Error('Control section needs an id, build() and applies()');
        }
        if (this._controlSections.has(def.id)) throw new Error(`Control section already registered: ${def.id}`);
        this._controlSections.set(def.id, def);
        return def;
    }

    /** @returns {Object[]} All control sections, in registration order */
    controlSections() {
        return [...this._controlSections.values()];
    }
}

export const typeRegistry = new TypeRegistry();
