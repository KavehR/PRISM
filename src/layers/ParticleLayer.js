/**
 * ParticleLayer.js - Layer of a particles dataset: the particles of a
 * Lagrangian simulation run (OceanParcels' Zarr trajectories) moving with
 * the timeline, a dot each coloured by a value it carries (the dataset's
 * ramp, which the Gradient Editor drives), a cross where it died, a trail
 * of its last hours. The run is the Zarr store at dataSource.path, the one
 * a local import holds (_localData.store: key → bytes), or the one a set of
 * runs names for the choices picked (particleMetadata.runs: a path with a
 * {field} per choice; a choice's value may set what its runs read
 * differently, `set`: their release table, groups, clock …). The release
 * table (row i: particle i) groups the particles, an eye each in the
 * Outliner, and tells the tooltip where each one came from.
 */
import { httpZarrStore } from '../data/decoders/ZarrReader.js';
import { readReleaseTable, readTrajectories } from '../data/loaders/TrajectoryLoader.js';
import { dataUrl } from '../utils/appUrls.js';
import { VIRIDIS_STOPS } from '../utils/gradientRamp.js';
import { createLogger } from '../utils/Logger.js';
import { datasetBBox, datasetOpacity, followTerrain, shownDate } from './common.js';

const log = createLogger('ParticleLayer');

const DAY_MS = 86400000;
const MIN_SPAN_DEG = 0.1; // a single release point still has an area to frame
const DEFAULT_TRAIL_HOURS = 48;
const DEFAULT_POINT_PX = 7;

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `timeline` {register, unregister,
 *   setTimeRange, progress, range, mode}, `terrain` the particles stay above
 */
export function createParticleLayer(dataset, host) {
    return new ParticleLayer(dataset, host);
}

/** @returns {Object|null} The particles layer of that dataset */
export function particleLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof ParticleLayer ? layer : null;
}

/**
 * What a particles dataset reads now: particleMetadata's own settings, then
 * what each picked run choice's value sets; paths with the picks filled in.
 * @returns {{path: string, release: string|null, groupBy: string|null, groupLabels: Object|null,
 *   groupNames: string|null, clock: string|null, releaseFields: Object[]}}
 */
export function runSettings(dataset) {
    const pm = dataset.particleMetadata || {};
    const settings = {
        path: dataset.dataSource?.path ?? '',
        release: pm.release ?? null,
        groupBy: pm.groupBy ?? null,
        groupLabels: pm.groupLabels ?? null,
        groupNames: pm.groupNames ?? null,
        clock: pm.clock ?? null,
        releaseFields: pm.releaseFields ?? [],
    };
    const runs = pm.runs;
    if (!runs?.choices?.length) return settings;
    for (const choice of runs.choices) Object.assign(settings, pickedValue(runs, choice)?.set);
    const fill = (template) => template?.replace(/\{(\w+)\}/g, (_, key) => String(runs.pick?.[key] ?? ''));
    settings.path = fill(runs.path);
    settings.release = fill(settings.release ?? runs.release ?? null);
    return settings;
}

/** @returns {string|null} The name of the run picked (runs.name, its {fields} by their short labels) */
export function runName(dataset) {
    const pm = dataset.particleMetadata || {};
    const runs = pm.runs;
    if (!runs?.name) return null;
    return runs.name.replace(/\{(\w+)\}/g, (_, key) => {
        if (key === 'species') return pm.species ?? '';
        const choice = runs.choices?.find((c) => c.key === key);
        const value = choice && pickedValue(runs, choice);
        return String(value?.short ?? value?.label ?? runs.pick?.[key] ?? '');
    });
}

function pickedValue(runs, choice) {
    return choice.values?.find((v) => String(v.value) === String(runs.pick?.[choice.key])) ?? null;
}

/**
 * The span the timeline shows for a particles dataset and how its clock
 * reads: dates, or the days of the run counted back (a run whose clock is
 * set, e.g. "before the bloom").
 * @returns {{range: {min, max}, options?: {clock: Function}}|null}
 */
export function particleTimeSpan(dataset) {
    const range = dataset.particleMetadata?.timeRange;
    if (!(range?.max > range?.min)) return null;
    const { clock } = runSettings(dataset);
    if (!clock) return { range };
    return { range, options: { clock: (t) => `${((t - range.min) / DAY_MS).toFixed(1)} days ${clock}` } };
}

class ParticleLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.renderer = null; // ParticleRenderer, made by _start (three stays out of the core imports)
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._exag = null;
        this._order = null;
        this._opacity = datasetOpacity(dataset, 1);
        this._run = null; // TrajectoryLoader's run
        this._table = null; // release table rows
        this._settings = null; // runSettings of the run drawn
        this._groupOf = null; // Int32Array: particle → index in particleMetadata.groups
        this._time = NaN;
        this._hovered = null;
        this._registered = false;
        this._abort = null;
        this._follow = followTerrain(
            host.terrain,
            () => {
                this.renderer?.resetGround();
                this._draw();
            },
            () => this._visible
        );
        if (dataset.particleMetadata?.colorBy) this.gradient = particleRamp(this);
        /** Resolves true once the particles are drawn, false when they could not load. */
        this.ready = this._start().catch((err) => {
            if (!this._disposed) log.warn(`Particles of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _start() {
        const { ParticleRenderer } = await import('../rendering/renderers/ParticleRenderer.js');
        if (this._disposed) return false;
        const r = new ParticleRenderer();
        this.renderer = r;
        r.root.visible = this._visible;
        r.setOpacity(this._opacity);
        r.setPointSize(this.dataset.visualization?.pointSize ?? DEFAULT_POINT_PX);
        if (this._order !== null) r.setRenderOrder(this._order);
        this.host.scene.add(r.root);
        return this._loadRun();
    }

    /** Read the run the dataset names now (another one picked: the one drawn goes once it is read). */
    async _loadRun() {
        const ds = this.dataset;
        const pm = ds.particleMetadata;
        const settings = runSettings(ds);
        this._abort?.abort();
        const abort = (this._abort = new AbortController());
        const fields = [...new Set([...(pm.fields || []).map((f) => f.name), pm.colorBy?.name].filter(Boolean))];
        let run;
        let table = null;
        try {
            run = await readTrajectories(this._store(settings), {
                variables: pm.variables,
                fields,
                deadWhen: pm.deadWhen,
                format: ds.dataSource?.zarrFormat,
                signal: abort.signal,
            });
            if (settings.release) table = readReleaseTable(await fetchText(dataUrl(settings.release), abort.signal));
        } catch (err) {
            if (abort.signal.aborted || this._disposed) return false;
            throw err;
        }
        if (abort.signal.aborted || this._disposed) return false;

        this._run = run;
        this._table = table;
        this._settings = settings;
        this._hovered = null;
        this._group(run, table, settings);
        pm.timeRange = run.timeRange;
        pm.count = run.count;
        pm.died = run.death.reduce((n, d) => n + (d >= 0 ? 1 : 0), 0);
        const bounds = runBounds(run);
        if (bounds) ds.dataMetadata.bounds = bounds;

        const r = this.renderer;
        r.setRun(run);
        this._applyGroups();
        r.setStops(this.gradient?.gradientStops ?? null);
        const values = pm.colorBy && run.fields[pm.colorBy.name];
        r.colour = values ? { values, min: pm.colorBy.min ?? 0, max: pm.colorBy.max ?? 1 } : null;
        r.trailSteps = ((ds.visualization?.trailHours ?? DEFAULT_TRAIL_HOURS) * 3600000) / run.stepMs;

        // Join the timeline where it stands
        this.setProgress(this.host.timeline?.progress?.() ?? 0);
        if (!this._registered) {
            this.host.timeline?.register(this);
            this._registered = true;
        }
        const span = particleTimeSpan(ds);
        if (span) this.host.timeline?.setTimeRange(span.range, span.options);
        return true;
    }

    /** The store of the run: the local import's bytes, else over HTTP */
    _store(settings) {
        const local = this.dataset._localData?.store;
        if (local) {
            return {
                get: async (key) => (key in local ? toBytes(local[key]) : null),
                keys: () => Object.keys(local),
            };
        }
        return httpZarrStore(dataUrl(settings.path));
    }

    /** Groups of the particles by the release table's column, in their order of appearance */
    _group(run, table, settings) {
        const groups = [];
        const index = new Map();
        const groupOf = new Int32Array(run.count).fill(-1);
        if (table && settings.groupBy) {
            for (let p = 0; p < run.count; p++) {
                const key = table[p]?.[settings.groupBy];
                if (!key) continue;
                if (!index.has(key)) {
                    index.set(key, groups.length);
                    groups.push({ key, label: valueName(key, settings.groupLabels, settings.groupNames), count: 0 });
                }
                groupOf[p] = index.get(key);
                groups[groupOf[p]].count++;
            }
        }
        this._groupOf = groupOf;
        this.dataset.particleMetadata.groups = groups;
    }

    /** Each particle drawn unless its group's eye is off (particleMetadata.hiddenGroups) */
    _applyGroups() {
        const r = this.renderer;
        if (!r?.shown) return;
        const groups = this.dataset.particleMetadata.groups || [];
        const hidden = new Set(this.dataset.particleMetadata.hiddenGroups || []);
        for (let p = 0; p < r.shown.length; p++) {
            const g = this._groupOf[p];
            r.shown[p] = g < 0 || !hidden.has(groups[g].key) ? 1 : 0;
        }
    }

    /** @returns {boolean} Whether that group of particles shows */
    groupVisible(key) {
        return !(this.dataset.particleMetadata.hiddenGroups || []).includes(key);
    }

    /** Show or hide a group of particles (its eye in the Outliner); kept with the dataset. */
    setGroupVisible(key, visible) {
        const pm = this.dataset.particleMetadata;
        const hidden = new Set(pm.hiddenGroups || []);
        if (visible) hidden.delete(key);
        else hidden.add(key);
        pm.hiddenGroups = [...hidden];
        this._applyGroups();
        this._draw();
    }

    /**
     * Read the run the dataset's choices now name (Visualization Controls);
     * the same run again reads nothing.
     * @returns {Promise<boolean>} Whether the run picked is drawn
     */
    async reloadRun() {
        if (this._settings && runSettings(this.dataset).path === this._settings.path) return true;
        await this.ready;
        if (this._disposed) return false;
        this.ready = this._loadRun().catch((err) => {
            if (!this._disposed) log.warn(`Run of ${this.dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
        return this.ready;
    }

    /** Timeline: Sync plays the run from its start; Chrono the date shown. */
    setProgress(progress) {
        const range = this._run?.timeRange;
        if (!range) return;
        const p = Math.min(1, Math.max(0, progress));
        const chrono = this.host.timeline?.mode?.() === 'chrono';
        this._time = chrono
            ? shownDate(this.host.timeline?.range?.(), p, range)
            : range.min + p * (range.max - range.min);
        this._draw();
    }

    _draw() {
        const r = this.renderer;
        if (!r?.run || !Number.isFinite(this._time)) return;
        r.time = this._time;
        r.view = this._view;
        r.projection = this._mode;
        r.exaggeration = this._exag ?? this.host.exaggeration();
        r.terrain = this.host.terrain ?? null;
        r.update();
        this.host.requestRender?.(2);
    }

    setPointSize(px) {
        this.renderer?.setPointSize(px);
        this.host.requestRender?.(2);
    }

    setTrailHours(hours) {
        if (!this.renderer || !this._run) return;
        this.renderer.trailSteps = (hours * 3600000) / this._run.stepMs;
        this._draw();
    }

    // Hover: the particle nearest the pointer on screen, its values live as the timeline plays
    hoverPick(event, camera, rect) {
        const hit = this.renderer?.pick(event, camera, rect);
        if (!hit) return null;
        this._hovered = hit.particle;
        return { html: this._tooltip(hit.particle), distance: hit.distance };
    }

    hoverTargets() {
        return [];
    }

    hoverInfo() {
        return null;
    }

    hoverRefresh() {
        return this._hovered === null || !this._run ? null : this._tooltip(this._hovered);
    }

    hoverEnd() {
        this._hovered = null;
    }

    /** A particle's tooltip at the time shown: where it came from, its age, depth, values, fate */
    _tooltip(p) {
        const run = this._run;
        const ds = this.dataset;
        const pm = ds.particleMetadata;
        const s = this._settings;
        const now = (this._time - run.start[p]) / run.stepMs;
        const died = run.death[p];
        const step = Math.min(now, died >= 0 ? died : run.last[p]);
        const i = p * run.steps + Math.round(step);
        const days = (k) => ((k * run.stepMs) / DAY_MS).toFixed(1);
        const row = (label, value) =>
            `<tr><td style="color:#888;padding:1px 6px 1px 0;white-space:nowrap;vertical-align:top;">${esc(label)}</td>` +
            `<td style="color:#ddd;">${esc(value)}</td></tr>`;

        const title = `${pm.species || ds.name} · ${pm.individual || 'particle'} ${p + 1} of ${run.count}`;
        let html = `<div style="font-size:12px;max-width:300px;">`;
        html += `<div style="font-weight:bold;color:#f768a1;margin-bottom:3px;">${esc(title)}</div>`;
        html += `<div style="color:#aaa;font-size:11px;">${run.lat[i].toFixed(4)}°N, ${run.lon[i].toFixed(4)}°E</div>`;
        html += `<table style="margin-top:4px;border-collapse:collapse;font-size:11px;">`;
        const release = this._table?.[p];
        for (const field of s.releaseFields || []) {
            const text = field.text.replace(/\{(\w+)\}/g, (_, col) =>
                valueName(release?.[col] ?? '', field.labels, field.names)
            );
            if (release && text.trim()) html += row(field.label, text);
        }
        html += s.clock ? row('Time', `${days(now)} days ${s.clock}`) : row('Age', `${days(now)} days`);
        if (!s.clock) html += row('Date', utcText(this._time));
        if (run.altitude) html += row('Depth', `${Math.max(0, -run.altitude[i]).toFixed(1)} m`);
        for (const f of pm.fields || []) {
            const v = run.fields[f.name]?.[i];
            if (Number.isFinite(v))
                html += row(f.label || f.name, `${(v * (f.scale ?? 1)).toFixed(f.digits ?? 2)} ${f.unit ?? ''}`);
        }
        if (died >= 0 && now >= died) html += row('Died', `after ${days(died)} days`);
        html += `</table>`;
        const credits = ds.dataMetadata?.credits;
        if (credits) html += `<div style="color:#777;font-size:10px;margin-top:4px;">${esc(credits)}</div>`;
        return html + `</div>`;
    }

    setVisible(visible) {
        this._visible = !!visible;
        if (this.renderer) this.renderer.root.visible = this._visible;
        if (this._visible) this._follow.show();
    }

    setProjection(mode) {
        this._mode = mode;
        this._draw();
    }

    setViewport(view) {
        this._view = view;
        this._draw();
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this._draw();
    }

    setOpacity(opacity) {
        this._opacity = opacity;
        this.renderer?.setOpacity(opacity);
        this.host.requestRender?.(2);
    }

    setRenderOrder(order) {
        this._order = order;
        this.renderer?.setRenderOrder(order);
    }

    getBounds() {
        return datasetBBox(this.dataset);
    }

    dispose() {
        this._disposed = true;
        this._abort?.abort();
        this._follow.dispose();
        this.host.timeline?.unregister(this);
        this.renderer?.dispose();
        this.renderer = null;
        this._run = null;
    }
}

/** The Gradient Editor's view of the dataset's ramp over its colour value */
function particleRamp(layer) {
    const pm = layer.dataset.particleMetadata;
    const c = pm.colorBy;
    const scale = c.scale ?? 1;
    return {
        gradientStops: (pm.gradientStops?.length ? pm.gradientStops : VIRIDIS_STOPS).map((s) => ({ ...s })),
        settings: {
            normMin: (c.min ?? 0) * scale,
            normMax: (c.max ?? 1) * scale,
            title: c.label || c.name,
            unit: c.unit ?? '',
        },
        setGradientStops(next) {
            this.gradientStops = next;
            pm.gradientStops = next.map((s) => ({ ...s }));
            layer.renderer?.setStops(next);
            layer._draw();
        },
    };
}

/** A table value as shown: its label, its region's name (names 'region': an ISO country code), else itself */
function valueName(value, labels, names) {
    if (labels?.[value]) return labels[value];
    if (names === 'region' && /^[A-Z]{2}$/.test(value)) {
        try {
            return new Intl.DisplayNames(['en'], { type: 'region' }).of(value) ?? value;
        } catch {
            return value;
        }
    }
    return value;
}

/** "15 Jul 2020 00:00 UTC" */
function utcText(ms) {
    const d = new Date(ms);
    const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
    return `${date} ${d.toISOString().slice(11, 16)} UTC`;
}

/** @returns {{lon: number[], lat: number[]}|null} Extent of every particle's positions */
function runBounds(run) {
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let n = -Infinity;
    for (let i = 0; i < run.lon.length; i++) {
        const lon = run.lon[i];
        const lat = run.lat[i];
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (lon < w) w = lon;
        if (lon > e) e = lon;
        if (lat < s) s = lat;
        if (lat > n) n = lat;
    }
    if (!Number.isFinite(w)) return null;
    const pad = (lo, hi) =>
        hi - lo >= MIN_SPAN_DEG ? [lo, hi] : [(lo + hi - MIN_SPAN_DEG) / 2, (lo + hi + MIN_SPAN_DEG) / 2];
    return { lon: pad(w, e), lat: pad(s, n) };
}

async function fetchText(url, signal) {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.text();
}

/** A stored file's bytes (a local import holds Uint8Array; tests may give plain arrays) */
function toBytes(value) {
    return value instanceof Uint8Array ? value : new Uint8Array(value);
}

function esc(text) {
    return String(text).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
}
