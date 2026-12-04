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
 * Outliner, and tells the tooltip where each one came from. The currents
 * that moved them (particleMetadata.currents: a PRISM currents grid file per
 * run, daily fields) show as arrows when asked (visualization.currents),
 * blended between days at the time shown. A run with particleMetadata.density
 * has its accumulation map (particleDensity.js; Kaveh 2026-12-03, "Density map
 * building up"): the mass of the particles shown per km² at the time shown,
 * afloat where they are, dead where they died, under the dots
 * (visualization.density, densityOpacity); hovered, its value there.
 */
import { httpZarrStore } from '../data/decoders/ZarrReader.js';
import { readReleaseTable, readTrajectories } from '../data/loaders/TrajectoryLoader.js';
import { dataUrl } from '../utils/appUrls.js';
import { GLOBE_R, GLOBE_Y_PER_METER, metersToWorldY } from '../utils/CoordinateTransforms.js';
import { SPEED_STOPS, VIRIDIS_STOPS, rampLUT } from '../utils/gradientRamp.js';
import { createLogger } from '../utils/Logger.js';
import { datasetBBox, datasetOpacity, followTerrain, parseTime, shownDate } from './common.js';
import { GlobeBoxClip, throttled } from './grownGlobe.js';
import { accumulate, densityAt, densityGrid, densityScale, densityTexels } from './particleDensity.js';

const log = createLogger('ParticleLayer');

const DAY_MS = 86400000;
const MIN_SPAN_DEG = 0.1; // a single release point still has an area to frame
export const DEFAULT_TRAIL_HOURS = 48;
export const DEFAULT_POINT_PX = 21;
export const DEFAULT_DEAD_PX = 29; // a cross a little larger than a dot
export const DEFAULT_TRAIL_WIDTH = 1; // px
// The currents' arrows: the speed ramp of PRISM's currents (blue → red, red from their scale), under the trails and dots
const CURRENT_ARROW_SCALE = 1.2; // × 15 px from the scale up
const CURRENT_RENDER_ORDER = 9; // trails 10, dots 11 (ParticleRenderer)
// The accumulation map without its own settings (particleMetadata.density): cells, the spread of a particle, its
// most opaque, its colours (pale yellow where little has gathered, deep magenta where most has)
export const DEFAULT_DENSITY_OPACITY = 0.85;
const DEFAULT_DENSITY_CELL = 1 / 12; // degrees
const DEFAULT_DENSITY_SIGMA_KM = 6;
const DEFAULT_DENSITY_ALPHA = 0.9;
const DENSITY_STOPS = Object.freeze([
    { position: 0, color: '#ffe066' },
    { position: 0.35, color: '#ffa21f' },
    { position: 0.65, color: '#e8352b' },
    { position: 1, color: '#8b0a5e' },
]);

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
 * @returns {{path: string, release: string|null, currents: string|null, groupBy: string|null,
 *   groupLabels: Object|null, groupNames: string|null, clock: string|null, releaseFields: Object[]}}
 */
export function runSettings(dataset) {
    const pm = dataset.particleMetadata || {};
    const settings = {
        path: dataset.dataSource?.path ?? '',
        release: pm.release ?? null,
        currents: pm.currents?.path ?? null,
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
    settings.currents = fill(settings.currents) ?? null;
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
        this._clip = new GlobeBoxClip(); // on the globe, only inside its data viewport box
        this._growth = 1;
        // Placed again when held keys grow the globe or move its box: at most every 100 ms
        this._redraw = throttled(() => this._draw());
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
        this._currentsOn = !!dataset.visualization?.currents;
        this._currentsOpacity = dataset.visualization?.currentsOpacity ?? 1;
        this._currents = null; // the run's currents: {path, firstMs, steps, cells, u, v, speed, direction, grid}
        this._currentsRead = null; // {path, promise} of the currents read last
        this._currentsAbort = null;
        this._arrows = null; // S111Renderer of the currents, made when first shown
        this._densityOn = dataset.visualization?.density ?? true;
        this._densityOpacity = dataset.visualization?.densityOpacity ?? DEFAULT_DENSITY_OPACITY;
        this._density = null; // ParticleDensityRenderer (particleMetadata.density), made by _start
        this._densityMap = null; // {grid, values, texels, lut, scale, key} of the run drawn
        this._shownVersion = 0; // the particles counted change with their groups' eyes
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
        const vis = this.dataset.visualization;
        r.setPointSize(vis?.pointSize ?? DEFAULT_POINT_PX);
        r.setDeadSize(vis?.deadSize ?? DEFAULT_DEAD_PX);
        r.setTrailWidth(vis?.trailWidth ?? DEFAULT_TRAIL_WIDTH);
        this._resolution();
        if (this._order !== null) r.setRenderOrder(this._order);
        this.host.scene.add(r.root);
        if (this.dataset.particleMetadata?.density) {
            const { ParticleDensityRenderer } = await import('../rendering/renderers/ParticleDensityRenderer.js');
            if (this._disposed) return false;
            this._density = new ParticleDensityRenderer(this.host.scene, this._clip);
            this._density.setOpacity(this._densityOpacity);
        }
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
        this._densityFor(run, bounds);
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
        // The currents shown follow the run
        if (this._currentsOn) this._loadCurrents();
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
        this._shownVersion++;
    }

    /**
     * The run's accumulation map (particleMetadata.density): its grid over its box (the run's own extent without
     * one), its colour scale (the density's min / max, else from the run's end: densityScale).
     */
    _densityFor(run, bounds) {
        const d = this.dataset.particleMetadata?.density;
        this._densityMap = null;
        if (!d || !this._density) return;
        const box =
            d.box ??
            (bounds && { west: bounds.lon[0], east: bounds.lon[1], south: bounds.lat[0], north: bounds.lat[1] });
        if (!box) return;
        const grid = densityGrid(box, d.cellDeg ?? DEFAULT_DENSITY_CELL);
        const values = new Float32Array(grid.nLon * grid.nLat);
        const kg = d.kgPerParticle ?? 1;
        const sigma = d.sigmaKm ?? DEFAULT_DENSITY_SIGMA_KM;
        const scale =
            d.max > 0
                ? { min: d.min > 0 ? d.min : d.max / 1000, max: d.max }
                : densityScale(accumulate(grid, run, run.timeRange?.max ?? 0, null, kg, sigma, values));
        this._densityMap = {
            grid,
            values,
            texels: new Uint8Array(grid.nLon * grid.nLat * 4),
            lut: rampLUT(d.stops?.length ? d.stops : DENSITY_STOPS),
            scale,
            kg,
            sigma,
            key: null,
        };
        this._density.setGrid(grid);
    }

    /** The accumulation map placed as the particles are; its values again when the time or the particles counted change */
    _drawDensity() {
        const map = this._densityMap;
        const dens = this._density;
        if (!map || !dens || !this._run) return;
        const on = this._visible && this._densityOn;
        dens.setVisible(on);
        dens.place({
            mode: this._mode,
            view: this._view,
            exaggeration: this._exag ?? this.host.exaggeration(),
            growth: this._mode === 'spherical' ? this._growth : 1,
        });
        if (!on || !Number.isFinite(this._time)) return;
        const key = `${this._time}|${this._shownVersion}`;
        if (map.key === key) return;
        map.key = key;
        const alpha = this.dataset.particleMetadata.density?.alpha ?? DEFAULT_DENSITY_ALPHA;
        accumulate(map.grid, this._run, this._time, this.renderer?.shown ?? null, map.kg, map.sigma, map.values);
        dens.setTexels(densityTexels(map.values, map.scale, map.lut, alpha, map.texels));
    }

    /** Show or hide the accumulation map (Visualization Controls > Rendering) */
    setDensityVisible(visible) {
        this._densityOn = !!visible;
        this._drawDensity();
        this.host.requestRender?.(2);
    }

    /** The accumulation map's opacity, apart from the particles' */
    setDensityOpacity(opacity) {
        this._densityOpacity = opacity;
        this._density?.setOpacity(opacity);
        this.host.requestRender?.(2);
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
        r.growth = this._mode === 'spherical' ? this._growth : 1;
        r.globeBox = this._clip.cutting;
        r.exaggeration = this._exag ?? this.host.exaggeration();
        r.terrain = this.host.terrain ?? null;
        r.update();
        this._drawDensity();
        this._showCurrents();
        this.host.requestRender?.(2);
    }

    setPointSize(px) {
        this.renderer?.setPointSize(px);
        this.host.requestRender?.(2);
    }

    /** The dead particles' crosses, sized apart from the living dots */
    setDeadSize(px) {
        this.renderer?.setDeadSize(px);
        this.host.requestRender?.(2);
    }

    setTrailHours(hours) {
        if (!this.renderer || !this._run) return;
        this.renderer.trailSteps = (hours * 3600000) / this._run.stepMs;
        this._draw();
    }

    setTrailWidth(px) {
        this.renderer?.setTrailWidth(px);
        this.host.requestRender?.(2);
    }

    /** The trails' widths are pixels of the canvas drawn into (the window's without one) */
    _resolution() {
        const canvas = this.host.canvas?.();
        const width = canvas?.clientWidth || window.innerWidth;
        const height = canvas?.clientHeight || window.innerHeight;
        this.renderer?.setResolution(width, height);
    }

    /** Show or hide the currents that moved the particles (Timeline > Currents), read once per run. */
    setCurrentsVisible(visible) {
        this._currentsOn = !!visible;
        if (this._currentsOn) this.ready.then((drawn) => drawn && this._loadCurrents());
        this._showCurrents();
    }

    /**
     * Read the currents of the run drawn (particleMetadata.currents), unless
     * they are the ones read last, then show them.
     * @returns {Promise<boolean>} Whether they were read
     */
    _loadCurrents() {
        const path = this._settings?.currents;
        if (!path) return Promise.resolve(false);
        if (this._currentsRead?.path !== path) {
            this._currentsAbort?.abort();
            const abort = (this._currentsAbort = new AbortController());
            const promise = this._readCurrents(path, abort.signal).catch((err) => {
                if (abort.signal.aborted || this._disposed) return false;
                log.warn(`Currents of ${this.dataset.name} did not load: ${err?.message || err}`);
                // Asked again, they are read again
                if (this._currentsRead?.path === path) this._currentsRead = null;
                return false;
            });
            this._currentsRead = { path, promise };
        }
        return this._currentsRead.promise.then((read) => {
            this._showCurrents();
            return read;
        });
    }

    /** A currents grid file (.json + .bin) as the arrows the renderer draws, in place of the last */
    async _readCurrents(path, signal) {
        const res = await fetch(dataUrl(path), { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
        const meta = await res.json();
        const binPath = path.replace(/\.json$/i, '.bin');
        const bin = await fetch(dataUrl(binPath), { signal });
        if (!bin.ok) throw new Error(`HTTP ${bin.status} for ${binPath}`);
        const values = new Float32Array(await bin.arrayBuffer());
        const { S111Renderer } = await import('../rendering/renderers/S111Renderer.js');
        if (signal.aborted || this._disposed) return false;

        const c = currentsFrom(meta, values);
        this._arrows ??= this._arrowRenderer(S111Renderer);
        this._arrows.clearLayers();
        // One frame, the time shown's: rewritten as the time moves (blendCurrents)
        const grid = this._arrows.visualize({ ...meta, time: { ...meta.time, steps: 1 } }, c.speed, c.direction, path);
        grid.mesh.renderOrder = CURRENT_RENDER_ORDER;
        // Colours and lengths up to their scale, as the MEDSEA currents: every run's 95th percentile (speed.scale), else this one's
        this._arrows.gradientNormMax = meta.speed?.scale ?? meta.speed?.p95 ?? null;
        this._arrows.setOpacity(this._currentsOpacity);
        this._currents = { ...c, path, grid };
        return true;
    }

    /** The currents' renderer, drawing into the particles' group (their render order) */
    _arrowRenderer(S111Renderer) {
        const exagAt = (m) => {
            const exag = this._exag ?? this.host.exaggeration();
            return m >= 0 ? exag.surface : exag.depth;
        };
        const arrows = new S111Renderer({
            scene: this.renderer.root,
            projection: () => this._mode,
            view: () => this._view ?? this.host.view(),
            planarY: (m) => metersToWorldY(m) * exagAt(m),
            globeR: (m) => GLOBE_R.dem + m * GLOBE_Y_PER_METER * exagAt(m),
            camera: () => this.host.camera?.(),
            canvas: () => this.host.canvas?.(),
            growth: () => this._growth,
            globeClip: this._clip,
        });
        arrows.setGradientLUT(rampLUT(SPEED_STOPS));
        arrows.arrowScale = CURRENT_ARROW_SCALE;
        arrows.trailMultiplier = 0; // daily fields blended by the hour: no steps to trail
        return arrows;
    }

    /** The currents' arrows at the time shown (their days blended), or hidden */
    _showCurrents() {
        const c = this._currents;
        if (!c || !this._arrows) return;
        const shown = this._currentsOn && c.path === this._settings?.currents && blendCurrents(c, this._time);
        this._arrows._applyLayerVisibility(c.grid, shown);
        if (shown) c.grid.reposition();
        this.host.requestRender?.(2);
    }

    /** The currents' arrows' opacity, apart from the particles' (Visualization Controls > Rendering) */
    setCurrentsOpacity(opacity) {
        this._currentsOpacity = opacity;
        this._arrows?.setOpacity(opacity);
        this.host.requestRender?.(2);
    }

    /** Per frame: the currents' arrows keep their size on screen as the camera moves, the trails their width */
    tick() {
        this._resolution();
        if (this._currents?.grid.mesh.visible) this._currents.grid.reposition();
    }

    // Hover: the particle nearest the pointer on screen, its values live as the timeline plays
    hoverPick(event, camera, rect) {
        const hit = this.renderer?.pick(event, camera, rect);
        if (!hit) return null;
        this._hovered = hit.particle;
        return { html: this._tooltip(hit.particle), distance: hit.distance };
    }

    // Hover on the accumulation map (the particles, picked on screen, are asked first)
    hoverTargets() {
        const mesh = this._densityMap && this._density?.hoverTarget();
        return mesh ? [mesh] : [];
    }

    /** The accumulation map's value under the pointer, where it shows (not over land, not under its floor) */
    hoverInfo(hit) {
        const map = this._densityMap;
        const at = map && this._density?.lonLatOf(hit.point, this.host.camera?.());
        if (!at) return null;
        const value = densityAt(map.grid, map.values, at[0], at[1]);
        if (!(value > map.scale.min)) return null;
        if (this.host.terrain?.elevationAt?.(at[0], at[1]) > 1) return null;
        return this._densityTooltip(at, value);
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
        // A particle's end, in its run's words (particleMetadata.deadLabel: litter is beached)
        if (died >= 0 && now >= died) html += row(pm.deadLabel || 'Died', `after ${days(died)} days`);
        html += `</table>`;
        const credits = ds.dataMetadata?.credits;
        if (credits) html += `<div style="color:#777;font-size:10px;margin-top:4px;">${esc(credits)}</div>`;
        return html + `</div>`;
    }

    /** The accumulation map's tooltip: its value at the place, the time shown */
    _densityTooltip([lon, lat], value) {
        const d = this.dataset.particleMetadata.density;
        const row = (label, text) =>
            `<tr><td style="color:#888;padding:1px 6px 1px 0;white-space:nowrap;">${esc(label)}</td>` +
            `<td style="color:#ddd;">${esc(text)}</td></tr>`;
        const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
        let html = `<div style="font-size:12px;max-width:300px;">`;
        html += `<div style="font-weight:bold;color:#ffa21f;margin-bottom:3px;">${esc(d.label || 'Accumulation')}</div>`;
        html += `<div style="color:#aaa;font-size:11px;">${lat.toFixed(3)}°N, ${lon.toFixed(3)}°E</div>`;
        html += `<table style="margin-top:4px;border-collapse:collapse;font-size:11px;">`;
        html += row('Here', `${value.toFixed(digits)} ${d.unit || 'per km²'}`);
        html += row('Date', utcText(this._time));
        html += `</table>`;
        if (d.note) html += `<div style="color:#777;font-size:10px;margin-top:4px;">${esc(d.note)}</div>`;
        return html + `</div>`;
    }

    setVisible(visible) {
        this._visible = !!visible;
        if (this.renderer) this.renderer.root.visible = this._visible;
        if (this._visible) this._follow.show();
        this._drawDensity();
    }

    setProjection(mode) {
        this._mode = mode;
        this._clip.set(this._clip.box, mode === 'spherical');
        this._draw();
    }

    /** The globe grown k times: lifts and heights over k. */
    setGrowth(k) {
        this._growth = k;
        this._redraw();
    }

    /** The globe's data viewport box: particles, trails, currents and picks only inside it. */
    setGlobeBox(box) {
        this._clip.set(box, this._mode === 'spherical');
        this._redraw();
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
        this._redraw.cancel();
        this._disposed = true;
        this._abort?.abort();
        this._currentsAbort?.abort();
        this._follow.dispose();
        this.host.timeline?.unregister(this);
        this._arrows?.clearLayers();
        this._arrows = null;
        this._currents = null;
        this._density?.dispose();
        this._density = null;
        this._densityMap = null;
        this.renderer?.dispose();
        this.renderer = null;
        this._run = null;
    }
}

/** A currents grid file's days as u and v (NaN where no data), and the frame the arrows read */
export function currentsFrom(meta, values) {
    const cells = meta.grid.nLon * meta.grid.nLat;
    const steps = meta.time.steps;
    const n = steps * cells;
    const noData = meta.noDataValue;
    const u = new Float32Array(n);
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const speed = values[i];
        if (!(speed > noData + 1)) {
            u[i] = NaN;
            v[i] = NaN;
            continue;
        }
        const rad = (values[n + i] * Math.PI) / 180; // compass, toward
        u[i] = speed * Math.sin(rad);
        v[i] = speed * Math.cos(rad);
    }
    return {
        firstMs: parseTime(meta.time.first),
        steps,
        cells,
        noData,
        u,
        v,
        speed: new Float32Array(cells).fill(noData),
        direction: new Float32Array(cells).fill(noData),
    };
}

/**
 * The currents at time t into their frame (speed, compass direction): the
 * two days around it blended, u and v linearly, as the simulation read them.
 * @returns {boolean} Whether t lies within their days
 */
export function blendCurrents(c, t) {
    const day = (t - c.firstMs) / DAY_MS;
    if (!(day >= 0 && day <= c.steps - 1)) return false;
    const k0 = Math.floor(day);
    const k1 = Math.min(k0 + 1, c.steps - 1);
    const f = day - k0;
    for (let i = 0; i < c.cells; i++) {
        const a = k0 * c.cells + i;
        const b = k1 * c.cells + i;
        const x = c.u[a] + (c.u[b] - c.u[a]) * f;
        const y = c.v[a] + (c.v[b] - c.v[a]) * f;
        if (Number.isNaN(x) || Number.isNaN(y)) {
            c.speed[i] = c.noData;
            continue;
        }
        c.speed[i] = Math.hypot(x, y);
        c.direction[i] = ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360;
    }
    return true;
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
