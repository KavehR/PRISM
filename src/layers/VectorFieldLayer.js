/**
 * VectorFieldLayer.js - Layer of a vector-field dataset: currents (speed and
 * compass direction) on lat × lon grids — one per file or stream, possibly
 * over depth and time — drawn by the layer's own S111Renderer as arrows,
 * particles or smoke. The grids are the dataset's own (`_localData.grids`: an
 * import, a stream or a project file's copy), a gridded service request
 * (dataSource.request, see RemoteCurrentsLoader) or the PRISM grid files it
 * points to (dataSource.files: .json + .bin; converted currents colour up to
 * their 95th percentile speed unless the dataset sets a scale). On the
 * timeline each area shows the grid whose period holds the time, at that
 * time's step. How it draws (arrows, particles, smoke, physics) is the
 * dataset's: s111Metadata.display.
 */
import * as THREE from 'three';
import { S111Renderer } from '../rendering/renderers/S111Renderer.js';
import { createS111TooltipProvider } from '../ui/providers/S111TooltipProvider.js';
import { GLOBE_R, GLOBE_Y_PER_METER, metersToWorldY } from '../utils/CoordinateTransforms.js';
import { MEMORY_CAPS } from '../utils/EngineConfig.js';
import { dataUrl } from '../utils/appUrls.js';
import { SPEED_STOPS, rampLUT } from '../utils/gradientRamp.js';
import { createLogger } from '../utils/Logger.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { currentTiles, datasetBBox, datasetOpacity, parseTime, shownDate, stepAt } from './common.js';
import { GlobeBoxClip } from './grownGlobe.js';

const log = createLogger('VectorFieldLayer');

const FILE_BATCH = 10; // grid files read at once

/** How a vector field draws unless its dataset says otherwise (s111Metadata.display). */
export const DEFAULT_DISPLAY = Object.freeze({
    arrows: true, // arrows shown, alone or with particles / smoke
    arrowScale: 1, // × 15 px
    trail: 1, // arrow trail length, × 20 px
    flow: 'none', // 'none' | 'particles' | 'smoke'
    particles: Object.freeze({ count: 1500, trailPct: 100, dt: null }), // dt null: from the grid
    smoke: Object.freeze({ count: 20000, pointSize: 5, colorMode: 0, trailPct: 0 }),
    physics: Object.freeze({
        verticalDrift: false,
        vorticity: false,
        extendedTrails: false,
        diffusion: false,
        kh: 30,
        vhRatio: 1 / 6,
        bathySteering: false,
    }),
});

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `timeline` {register, unregister,
 *   progress}, `camera()` and `canvas()` size the arrows, `requestRender()`
 *   keeps frames coming while particles or smoke flow, `app` its seabed sampler
 */
export function createVectorFieldLayer(dataset, host) {
    return new VectorFieldLayer(dataset, host);
}

/** @returns {Object[]} The vector-field layers among the app's layers */
export function vectorFieldLayers(app) {
    return app?.layers ? [...app.layers.values()].filter((l) => l instanceof VectorFieldLayer) : [];
}

/** @returns {Object|null} The vector-field layer of that dataset */
export function vectorFieldLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof VectorFieldLayer ? layer : null;
}

/**
 * Grids drawn by the app's vector fields (hover, probe): each layer's, or the
 * single renderer's of a spin-off page (no layer list).
 * @returns {Object[]} S111Renderer layers (mesh, getArrowData, …)
 */
export function vectorFieldGrids(app) {
    if (!app?.layers) return app?.s111Renderer?.layers ?? [];
    return vectorFieldLayers(app).flatMap((l) => l.renderer.layers);
}

/**
 * A vector-field grid from PRISM grid-file metadata and values: speed frames,
 * then direction frames (compass degrees), then — when the metadata lists
 * depths — the speed and direction of the whole column, frame by frame.
 * @param {string} name
 * @param {Object} meta - {grid: {nLon, nLat, nDepth?}, bounds, time: {steps, first, last}, speed: {max}, noDataValue, depths?}
 * @param {Float32Array} values
 */
export function gridFromValues(name, meta, values) {
    const n = meta.time.steps * meta.grid.nLon * meta.grid.nLat;
    const grid = { name, meta, speed: values.subarray(0, n), direction: values.subarray(n, 2 * n) };
    if ((meta.grid.nDepth || 1) > 1 && meta.depths?.length > 1) {
        const column = meta.grid.nDepth * n;
        grid.speed3D = values.subarray(2 * n, 2 * n + column);
        grid.direction3D = values.subarray(2 * n + column, 2 * n + 2 * column);
    }
    return grid;
}

/** A grid's values in the grid-file layout (gridFromValues reads them back). */
export function gridToValues(grid) {
    const parts = [grid.speed, grid.direction, grid.speed3D, grid.direction3D].filter(Boolean);
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

class VectorFieldLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `vector-field-layer:${dataset.id}`;
        host.scene.add(this.root);
        this._abort = new AbortController();
        this._grids = []; // {grid, bounds, startMs, endMs, steps, times, visible, onNow}
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        this._clip = new GlobeBoxClip(); // on the globe, only inside its data viewport box
        this._growth = 1;
        this._opacity = datasetOpacity(dataset, 1);
        this._progress = host.timeline?.progress?.() ?? 0;
        const exagAt = (m) => (m >= 0 ? this._exag.surface : this._exag.depth);
        this.renderer = new S111Renderer({
            scene: this.root,
            projection: () => this._mode,
            view: () => this._view ?? host.view(),
            planarY: (m) => metersToWorldY(m) * exagAt(m),
            globeR: (m) => GLOBE_R.dem + m * GLOBE_Y_PER_METER * exagAt(m),
            camera: () => host.camera?.(),
            canvas: () => host.canvas?.(),
            seabedAt: (lon, lat) => this._seabedAt(lon, lat),
            growth: () => this._growth,
            globeClip: this._clip,
        });
        // Another terrain: the arrows below its sea floor go
        this._offTerrain = host.terrain?.onChange((what) => {
            if (what === 'holder') this.renderer.updatePositions();
        });
        this.gradient = this._speedRamp();
        this._hover = createS111TooltipProvider(null, () => this.renderer.layers, dataset);
        /** Resolves true once the grids are drawn, false when they could not load. */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`Grids of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _load() {
        const grids = await this._readGrids();
        if (this._disposed || !grids?.length) return false;
        const ds = this.dataset;
        const md = ds.s111Metadata;
        if (ds.dataSource?.format === 'currents') describeCurrents(ds, grids[0].meta);
        // What the format knows from the grids once read (IHO S-111: forecast-period folders, knots)
        typeRegistry.format(ds.dataSource?.format)?.grids?.(ds, grids);
        // Their speed unit where neither the dataset nor its format gives one
        ds.dataMetadata.unit ||= grids[0].meta?.speed?.unit || '';
        this.gradient ??= this._speedRamp();
        const labels = gridLabels(md.hierarchy);
        const eyes = gridEyes(md.hierarchy);
        const r = this.renderer;
        for (const [i, g] of grids.entries()) {
            const { nLon, nLat } = g.meta.grid;
            const column = g.speed3D
                ? { speed3D: g.speed3D, direction3D: g.direction3D, depthAxis: g.meta.depths }
                : null;
            const cells = nLon * nLat * (column ? column.depthAxis.length : 1);
            const obj = r.visualize(g.meta, g.speed, g.direction, g.name, column, {
                surfaceArrows: cells > MEMORY_CAPS.vectorArrowCells,
            });
            obj.labels = labels[i] || {};
            const t = g.meta.time || {};
            this._grids.push({
                grid: obj,
                bounds: { ...obj.geoBounds },
                steps: obj.steps,
                times: Array.isArray(t.times) ? t.times : null,
                startMs: Array.isArray(t.times) ? t.times[0] : parseTime(t.first),
                endMs: Array.isArray(t.times) ? t.times[obj.steps - 1] : parseTime(t.last),
                visible: eyes[i] !== false,
                onNow: true,
            });
        }

        // What the Outliner, Go to layer and the timeline read
        const b = this.getBounds();
        ds.dataMetadata.bounds = { ...ds.dataMetadata.bounds, lon: [b.west, b.east], lat: [b.south, b.north] };
        md.layerCount = this._grids.length;
        if (!(md.timeRange?.max > md.timeRange?.min)) {
            const starts = this._grids.map((g) => g.startMs).filter(Number.isFinite);
            const ends = this._grids.map((g) => g.endMs).filter(Number.isFinite);
            if (starts.length && ends.length) md.timeRange = { min: Math.min(...starts), max: Math.max(...ends) };
        }

        this._applyRamp();
        this._applyDisplay();
        r.setOpacity(this._opacity);
        this._showTime();
        this.host.timeline?.register(this);
        return true;
    }

    /** @returns {Promise<Object[]|null>} The grids, from the dataset, its service or its files */
    async _readGrids() {
        const local = this.dataset._localData?.grids;
        if (local?.length) return local;
        const src = this.dataset.dataSource || {};
        if (src.request) {
            const { fetchRemoteCurrents } = await import('../data/loaders/RemoteCurrentsLoader.js');
            const grid = await fetchRemoteCurrents(src.request, { signal: this._abort.signal });
            // Kept for a portable save
            this.dataset._localData = { grids: [{ name: src.request.datasetId, ...grid }] };
            return this.dataset._localData.grids;
        }
        const files = gridFiles(src);
        if (!files.length) return null;
        const grids = [];
        for (let i = 0; i < files.length; i += FILE_BATCH) {
            const batch = files.slice(i, i + FILE_BATCH).map((path) => readGridFile(path, this._abort.signal));
            grids.push(...(await Promise.all(batch)));
            if (this._disposed) return null;
        }
        return grids;
    }

    /** Timeline: each area shows the grid whose period holds the time, at that step. */
    setProgress(progress) {
        this._progress = progress;
        this._showTime();
    }

    /** Which grids show (eye, grid eye, time mosaic) and at which step. */
    _showTime() {
        const tr = this.dataset.s111Metadata.timeRange;
        const p = Math.min(1, Math.max(0, this._progress));
        const t = tr ? shownDate(this.host.timeline?.range?.(), p, tr) : NaN;
        const current = currentTiles(this._grids, t);
        for (const g of this._grids) {
            g.onNow = current.has(g);
            const shown = this._visible && g.visible && g.onNow;
            const wasShown = g.grid._userVisible;
            this.renderer._applyLayerVisibility(g.grid, shown);
            if (!shown) continue;
            // Grids without times play their own steps across the timeline
            const step =
                Number.isFinite(g.startMs) && Number.isFinite(t)
                    ? stepAt(g, t)
                    : Math.min(Math.floor(p * g.steps), g.steps - 1);
            if (step !== g.grid.currentStep) g.grid.setStep(step);
            else if (!wasShown) g.grid.reposition(); // drawn for the current view
        }
    }

    /**
     * Outliner eyes of some grids (by index, = hierarchy layerIndex).
     * @param {number[]} indices
     * @param {boolean} visible
     */
    setGridsVisible(indices, visible) {
        for (const i of indices) if (this._grids[i]) this._grids[i].visible = !!visible;
        this._showTime();
    }

    /** Current display settings (DEFAULT_DISPLAY overlaid with the dataset's). */
    get display() {
        const own = this.dataset.s111Metadata.display || {};
        return {
            ...DEFAULT_DISPLAY,
            ...own,
            particles: { ...DEFAULT_DISPLAY.particles, ...own.particles },
            smoke: { ...DEFAULT_DISPLAY.smoke, ...own.smoke },
            physics: { ...DEFAULT_DISPLAY.physics, ...own.physics },
        };
    }

    /**
     * Change display settings (timeline header): kept on the dataset, applied
     * to the drawing.
     * @param {Object} patch - Fields of DEFAULT_DISPLAY; particles / smoke / physics partial
     */
    setDisplay(patch) {
        const md = this.dataset.s111Metadata;
        const own = md.display || {};
        const next = { ...own, ...patch };
        for (const k of ['particles', 'smoke', 'physics']) if (patch[k]) next[k] = { ...own[k], ...patch[k] };
        md.display = next;
        this._applyDisplay(patch);
    }

    _applyDisplay(patch = null) {
        const d = this.display;
        const r = this.renderer;
        const has = (k) => !patch || k in patch;
        if (has('particles')) {
            const { count, trailPct, dt } = d.particles;
            r.setParticleOptions({ particleCount: count, trailPct, ...(Number.isFinite(dt) && { dt }) });
        }
        if (has('smoke')) r.setSmokeOptions({ ...d.smoke });
        if (has('physics')) {
            const ph = d.physics;
            r.setVerticalDrift(ph.verticalDrift);
            r.setVorticityColor(ph.vorticity);
            r.setExtendedTrails(ph.extendedTrails);
            r.setDiffusion(ph.diffusion);
            r.setDiffusionKh(ph.kh);
            r.setDiffusionVHRatio(ph.vhRatio);
            r.setBathySteering(ph.bathySteering);
        }
        if (has('arrowScale')) r.arrowScale = d.arrowScale;
        if (has('trail')) r.trailMultiplier = d.trail;
        if (has('flow')) {
            r.setParticleMode(d.flow === 'particles');
            r.setSmokeMode(d.flow === 'smoke');
        }
        if (has('arrows')) r.setShowArrows(d.arrows);
        r.updatePositions();
    }

    /**
     * Colour ramp the gradient editor drives, for a field with a speed
     * scale (s111Metadata.speedScale, in its speed unit); without one each
     * grid colours by its own peak and there is none.
     */
    _speedRamp() {
        const md = this.dataset.s111Metadata;
        if (!(md.speedScale > 0)) return null;
        const layer = this;
        return {
            gradientStops: (md.gradientStops?.length ? md.gradientStops : SPEED_STOPS).map((s) => ({ ...s })),
            settings: {
                normMin: 0,
                normMax: md.speedScale,
                title: 'Current Speed',
                // The field's own speed unit, once its grids are read
                get unit() {
                    return layer.dataset.dataMetadata.unit || '';
                },
            },
            setGradientStops(stops) {
                this.gradientStops = stops;
                md.gradientStops = stops.map((s) => ({ ...s }));
                layer._applyRamp();
            },
        };
    }

    _applyRamp() {
        const md = this.dataset.s111Metadata;
        const stops = md.gradientStops?.length ? md.gradientStops : SPEED_STOPS;
        if (this.gradient) this.gradient.gradientStops = stops.map((s) => ({ ...s }));
        this.renderer.setGradientLUT(rampLUT(stops));
        this.renderer.gradientNormMax = md.speedScale > 0 ? md.speedScale : null;
        this.renderer.updatePositions();
    }

    /** Raw Data: valid cells of the shown grids at their step (3-D: surface slice). */
    cells() {
        return this._grids.filter((g) => g.grid._userVisible).flatMap((g) => g.grid.getCells());
    }

    /** Per frame: screen-space arrows follow the camera; particles and smoke flow. */
    tick() {
        const r = this.renderer;
        if (!this._grids.some((g) => g.grid._userVisible)) return;
        r.updatePositions();
        r.advectParticles();
        r.advectSmoke();
        if (r.particleMode || r.smokeMode) this.host.requestRender?.();
    }

    setVisible(visible) {
        this._visible = !!visible;
        this._showTime();
    }

    setProjection(mode) {
        this._mode = mode;
        this._clip.set(this._clip.box, mode === 'spherical');
        this.renderer.updatePositions();
    }

    /** The globe grown k times: lifts and depths over k (the arrows are placed again each frame). */
    setGrowth(k) {
        this._growth = k;
        this.renderer.updatePositions();
    }

    /** The globe's data viewport box: drawn and hovered only inside it. */
    setGlobeBox(box) {
        this._clip.set(box, this._mode === 'spherical');
        this.renderer.updatePositions();
    }

    setViewport(view) {
        this._view = view;
        this.renderer.updatePositions();
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this.renderer.updatePositions();
    }

    setOpacity(opacity) {
        this._opacity = opacity;
        this.renderer.setOpacity(opacity);
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
    }

    getBounds() {
        if (!this._grids.length) return datasetBBox(this.dataset);
        const boxes = this._grids.map((g) => g.bounds);
        return {
            west: Math.min(...boxes.map((b) => b.west)),
            east: Math.max(...boxes.map((b) => b.east)),
            south: Math.min(...boxes.map((b) => b.south)),
            north: Math.max(...boxes.map((b) => b.north)),
        };
    }

    // Hover (K09): the arrow under the pointer, with its live values
    hoverTargets(raycaster, camDist) {
        return this._hover.isActive() ? this._hover.getTargets(raycaster, camDist) : [];
    }

    hoverInfo(hit, event) {
        return this._hover.onHit(hit, event);
    }

    hoverRefresh() {
        return this._hover.onRefresh();
    }

    // Its answer is the one shown: the cell's Raw Data row lights up
    hoverShown() {
        this.host.hovered?.({ datasetId: this.dataset.id, key: this._hover.key() });
    }

    hoverEnd() {
        this._hover.onMiss();
        this.host.hovered?.({ datasetId: this.dataset.id, key: null });
    }

    /**
     * Seabed depth under (lon, lat) in positive metres from the reference
     * terrain (land: 0); Infinity where unknown or masking is off (host
     * seabedMasking), where nothing is culled.
     */
    _seabedAt(lon, lat) {
        if (this.host.seabedMasking?.() === false) return Infinity;
        const elevation = this.host.terrain?.elevationAt(lon, lat);
        return Number.isFinite(elevation) ? Math.max(0, -elevation) : Infinity;
    }

    dispose() {
        this._disposed = true;
        this._abort.abort();
        this._offTerrain?.();
        this.host.timeline?.unregister(this);
        this.renderer.clearLayers();
        this._grids = [];
        this.host.scene.remove(this.root);
    }
}

/**
 * What a converted currents file (format 'currents', e.g. MEDSEA) says and
 * the dataset does not: its speed scale, the 95th percentile speed, its
 * speed unit (CMEMS currents: m/s) and its grid.
 */
function describeCurrents(ds, meta) {
    const md = ds.s111Metadata;
    if (!(md.speedScale > 0)) md.speedScale = +(meta.speed?.p95 || (meta.speed?.max || 1.4) * 0.32).toFixed(2);
    ds.dataMetadata.unit ||= meta.speed?.unit || 'm/s';
    const g = meta.grid || {};
    const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
    const [depths, frames] = [count(g.nDepth || 1, 'depth'), count(meta.time?.steps ?? 1, 'frame')];
    ds.dataMetadata.description ||= `${depths}, ${frames}, ${g.nLon}×${g.nLat} grid`;
}

/** Grid files a dataset points to: PRISM .json + .bin pairs (older IHO files: basePath + names). */
function gridFiles(src) {
    if (src.type === 'grid-files' && Array.isArray(src.files)) return src.files;
    if (src.basePath && Array.isArray(src.files)) return src.files.map((f) => `${src.basePath}${f}.json`);
    return [];
}

async function readGridFile(path, signal) {
    const res = await fetch(dataUrl(path), { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
    const meta = await res.json();
    const binPath = path.replace(/\.json$/i, '.bin');
    const bin = await fetch(dataUrl(binPath), { signal });
    if (!bin.ok) throw new Error(`HTTP ${bin.status} for ${binPath}`);
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.json$/i, '');
    return gridFromValues(name, meta, new Float32Array(await bin.arrayBuffer()));
}

/** Hover labels per grid index from the hierarchy: area, period, producer. */
function gridLabels(hierarchy) {
    const labels = [];
    for (const tier of Object.values(hierarchy || {})) {
        for (const period of Object.values(tier.periods || {})) {
            for (const l of period.layers || []) {
                labels[l.layerIndex] = { areaCode: l.areaCode, period: period.label, org: period.org };
            }
        }
    }
    return labels;
}

/** Outliner eye per grid index from the hierarchy (absent: shown). */
function gridEyes(hierarchy) {
    const eyes = [];
    for (const tier of Object.values(hierarchy || {})) {
        for (const period of Object.values(tier.periods || {})) {
            for (const l of period.layers || []) eyes[l.layerIndex] = l.visible !== false;
        }
    }
    return eyes;
}
