/**
 * VolumeLayer.js - Layer of a 3-D volume dataset: a lon × lat × depth grid of
 * values normalised to 0..1, possibly a series of frames over time, ray-
 * marched in its own slot of the shared volume engine (VolumeRenderer). The
 * grid is the dataset's own (`_localData.frames`: a stream or a local import),
 * read through the service request it keeps (dataSource.request, see
 * RemoteVolumeLoader: a saved stream), the MEDSEA frame files it points to
 * (their description fills what the dataset does not say: extent, levels,
 * range, unit, times), or the binary world grid it points to (UU-P07). A grid
 * covering the whole world uploads only the cells under the view (its
 * window); any other grid is placed by its bounds.
 * Planar heights follow the shared vertical rule (metres × WORLD_Y_PER_METER ×
 * surface or depth exaggeration); on the globe the shell keeps true Earth
 * proportions.
 */
import * as THREE from 'three';
import { VolumeRenderer } from '../rendering/renderers/VolumeRenderer.js';
import { VOLUME_SCALE, WORLD_Y_PER_METER } from '../utils/CoordinateTransforms.js';
import { codeUrl, dataUrl } from '../utils/appUrls.js';
import { depthLevelsKm, depthToTexFrac, rulerDepths, volumeDepthKm } from '../utils/depthMapping.js';
import {
    DEFAULT_VOLUME_GRADIENT,
    gradientPixels,
    gradientRanges,
    gradientTexture,
    parseGradientCss,
} from '../utils/gradientRamp.js';
import { createLogger } from '../utils/Logger.js';
import { texelOf } from '../utils/volumeTexels.js';
import { datasetBBox, datasetOpacity, shownDate, stepAt } from './common.js';
import { globePerMetre } from './grownGlobe.js';

const log = createLogger('VolumeLayer');

const DEG = Math.PI / 180;
const MIN_GAP = 0.008; // a volume below sea level starts at least this fraction of its height down
const REVEAL_CHUNKS = 8; // a fresh stream fills in over this many frames
const WORLD = Object.freeze({ west: -180, east: 180, south: -90, north: 90 });

// Engines of hosts that bring none (tests): one per scene, in a scene of their own
const engines = new WeakMap();

/** @param {Object} host - LayerList host; `volumes`: the shared VolumeRenderer */
export function createVolumeLayer(dataset, host) {
    return new VolumeLayer(dataset, host);
}

/** @returns {Object[]} The volume layers among the app's layers */
export function volumeLayers(app) {
    return app?.layers ? [...app.layers.values()].filter((l) => l instanceof VolumeLayer) : [];
}

/** @returns {Object|null} The volume layer of that dataset */
export function volumeLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof VolumeLayer ? layer : null;
}

/** @returns {boolean} Whether the dataset is a series of frames over a time span */
export function isTimed(dataset) {
    const tr = dataset.dataMetadata?.timeRange;
    return !!tr && tr.max > tr.min;
}

function engineOf(host) {
    if (host.volumes) return host.volumes;
    let engine = engines.get(host.scene);
    if (!engine) {
        engine = new VolumeRenderer(new THREE.Scene(), { projection: host.projection() });
        engine.init();
        engines.set(host.scene, engine);
    }
    return engine;
}

/** Signed altitude bounds in metres ([top, bottom]), or null when the dataset has none. */
function altBounds(dataset) {
    const d = dataset.dataMetadata?.bounds?.depth;
    if (!Array.isArray(d) || d.length !== 2 || !Number.isFinite(d[0]) || !Number.isFinite(d[1])) return null;
    return { topM: d[0], bottomM: d[1] };
}

class VolumeLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.engine = engineOf(host);
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `volume-layer:${dataset.id}`;
        host.scene.add(this.root);
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        this._growth = 1; // how many times the globe is grown (setGrowth): its shell's depth scale
        this._clip = null; // clipping box from the host (west…north, topDepth/bottomDepth km down)
        this._abort = new AbortController();
        this._grid = null; // {nx, ny, nz, frames|cache, times}
        this._frame = -1;
        this._shownBox = null; // geographic box of the planar texture shown
        this.planarTex = null;
        this.sphericalTex = null;
        this.alt = altBounds(dataset) || { topM: 0, bottomM: 0 };

        // The gradient editor writes this ramp; the stops stay on the dataset.
        const css = dataset.getGradientStopsCss?.() || DEFAULT_VOLUME_GRADIENT;
        this.gradientTexture = gradientTexture(gradientPixels(parseGradientCss(css), gradientRanges(dataset)));

        this.slot = this.engine.registerDataset(dataset.id, {
            altBounds: { ...this.alt },
            gradientTex: this.gradientTexture,
            visible: false,
            projection: this._mode,
            parent: this.root,
        });
        this.applyVisualization();
        if (dataset.visualization?.depthRuler) this.setDepthRuler(true);

        if (isTimed(dataset)) this.setProgress = (progress) => this._showTime(progress);
        /** Resolves true once the grid is drawn, false when it could not load. */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`Grid of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _load() {
        const described = altBounds(this.dataset) || this.dataset.dataSource?.format === 'medsea-converted';
        if (!described) {
            log.error(`${this.dataset.name}: dataMetadata.bounds.depth is missing or invalid — not drawn`);
            return false;
        }
        const grid = await this._readGrid();
        if (this._disposed || !grid) return false;
        // Read from the files: where the volume lies and whether it plays over time
        const alt = altBounds(this.dataset);
        if (!alt) {
            log.error(`${this.dataset.name}: no depth bounds in its files — not drawn`);
            return false;
        }
        this.alt = alt;
        this.slot.altBounds = { ...alt };
        if (!this.setProgress && isTimed(this.dataset)) this.setProgress = (progress) => this._showTime(progress);
        this._grid = grid;
        const dims = this.dataset.dataMetadata.dimensions;
        if (!dims) this.dataset.dataMetadata.dimensions = { x: grid.nx, y: grid.ny, z: grid.nz };

        if (grid.world) {
            // The globe samples the whole world; the plane, the cells under the view
            this.sphericalTex = this._texture(grid.world, grid.nx, grid.ny, grid.nz);
            this.engine.setDatasetTexture(this.dataset.id, undefined, this.sphericalTex);
            this._windowKey = null;
            if (this._view) this._updateWindow();
        } else {
            const first = await this._frameData(0);
            if (this._disposed || !first) return false;
            const reveal = this.dataset._localData?.reveal;
            // Frames are copied into the texture: a series' texture holds its own values
            const timed = grid.cache || grid.frames.length > 1;
            const values = reveal ? new Float32Array(first.length) : timed ? first.slice() : first;
            this.planarTex = this._texture(values, grid.nx, grid.ny, grid.nz);
            this._frame = 0;
            this._shownBox = this._bounds();
            this.engine.setDatasetTexture(this.dataset.id, this.planarTex);
            if (reveal) this._reveal(first);
        }
        this._loaded = true;
        this._applyPlacement();
        this._applyClip();
        this._applyShown();
        if (this.setProgress) {
            this.setProgress(this.host.timeline?.progress?.() ?? 0);
            this.host.timeline?.register(this);
        }
        this.host.dataChanged?.(this.dataset.id);
        return true;
    }

    /** @returns {Promise<Object|null>} The grid, from the dataset, its service or the files it points to */
    async _readGrid() {
        const ds = this.dataset;
        const src = ds.dataSource || {};
        if (!ds._localData?.frames?.length && src.request) {
            const { fetchRemoteVolume } = await import('../data/loaders/RemoteVolumeLoader.js');
            const volume = await fetchRemoteVolume(src.request, { signal: this._abort.signal });
            if (this._disposed) return null;
            ds.dataMetadata.dimensions = { x: volume.nLon, y: volume.nLat, z: volume.nDepth };
            // Kept for a portable save
            ds._localData = { frames: volume.frames };
        }
        const dims = ds.dataMetadata?.dimensions || {};
        const local = ds._localData;
        if (local?.frames?.length) {
            const { x: nx, y: ny, z: nz } = dims;
            const frames = local.frames.map((f) => f.data);
            const grid = { nx, ny, nz, frames, times: local.frames.map((f) => f.timeMs) };
            if (isWorld(ds) && !isTimed(ds)) grid.world = frames[0];
            return grid;
        }
        if (src.format === 'medsea-converted') return this._readMedsea(src);
        if (src.path && /\.bin$/i.test(src.path)) {
            const res = await fetch(dataUrl(src.path), { signal: this._abort.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status} for ${src.path}`);
            const { values } = normalisedValues(new Float32Array(await res.arrayBuffer(), 4));
            const { x: nx, y: ny, z: nz } = dims;
            if (values.length !== nx * ny * nz)
                throw new Error(`${src.path}: ${values.length} values for ${nx}×${ny}×${nz}`);
            return { nx, ny, nz, frames: [values], world: isWorld(ds) ? values : null };
        }
        return null;
    }

    /** MEDSEA converted series: frames read on demand through its frame cache. */
    async _readMedsea(src) {
        const { loadMEDSEAMetadata, MEDSEAFrameCache } = await import('../data/loaders/MEDSEALoader.js');
        const meta = await loadMEDSEAMetadata(dataUrl(`${src.path}/${src.metadata}`));
        if (this._disposed) return null;
        describeMedsea(this.dataset.dataMetadata, meta);
        const { nx, ny, nz } = meta.grid;
        const cache = new MEDSEAFrameCache(dataUrl(src.path), meta);
        return { nx, ny, nz, cache, times: meta.frames.map((f) => f.timeMs) };
    }

    /** @returns {Float32Array|Promise<Float32Array|null>} Values of frame i */
    _frameData(i) {
        const g = this._grid;
        if (g.cache) return g.cache.getFrame(i) || g.cache.ensureFrame(i);
        return g.frames[i];
    }

    _texture(data, nx, ny, nz) {
        const tex = VolumeRenderer._create3DTexture(data, nx, ny, nz);
        const filter =
            this.dataset.visualization?.interpolation === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;
        tex.minFilter = filter;
        tex.magFilter = filter;
        return tex;
    }

    /** Copy a fresh stream's first frame into its (empty) texture a few depth slices per frame. */
    async _reveal(values) {
        const tex = this.planarTex;
        const { nx, ny, nz } = this._grid;
        const slice = nx * ny;
        const step = Math.max(1, Math.ceil(nz / REVEAL_CHUNKS));
        for (let z = 0; z < nz && !this._disposed && this.planarTex === tex && this._frame === 0; z += step) {
            const end = Math.min(nz, z + step) * slice;
            tex.image.data.set(values.subarray(z * slice, end), z * slice);
            tex.needsUpdate = true;
            this.host.requestRender?.();
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        delete this.dataset._localData?.reveal;
    }

    // ── Time ────────────────────────────────────────────────────────────

    /** Timeline: the frame that started last by the shown date; hidden layers catch up when shown. */
    _showTime(progress) {
        this._progress = progress;
        const g = this._grid;
        if (!g || !this._shown()) return;
        const t = shownDate(this.host.timeline?.range?.(), progress, this.dataset.dataMetadata.timeRange);
        const n = g.times.length;
        const i = stepAt({ steps: n, times: g.times, startMs: g.times[0], endMs: g.times[n - 1] }, t);
        if (i === this._frame) return;
        this._frame = i;
        const data = this._frameData(i);
        if (data instanceof Promise) {
            data.then((values) => {
                if (values && this._frame === i && !this._disposed) this._setFrame(values);
            });
        } else if (data) {
            this._setFrame(data);
        }
        g.cache?.prefetch(i, 2);
    }

    _setFrame(values) {
        const tex = this.planarTex;
        if (!tex) return;
        if (tex.image.data.length === values.length) tex.image.data.set(values);
        tex.needsUpdate = true;
        this.host.requestRender?.();
    }

    // ── World grid window ──────────────────────────────────────────────

    /**
     * Cells of the world grid under the view (rows from the north), and the texture size. The grid spans the
     * world's edges, as on the globe (Kaveh 2026-11-14, "Strike the frame": UU-P07's bounds are its cells'
     * centres, ±179.75° / ±89.75°; read as its edges they stretched it 0.14% on the plane).
     */
    _windowFor(view) {
        const { nx, ny, nz } = this._grid;
        const b = WORLD;
        const dLon = (b.east - b.west) / nx;
        const dLat = (b.north - b.south) / ny;
        const x0 = clamp(Math.floor((view.lonMin - b.west) / dLon), 0, nx - 1);
        const x1 = clamp(Math.ceil((view.lonMax - b.west) / dLon), x0 + 1, nx);
        const y0 = clamp(Math.floor((b.north - view.latMax) / dLat), 0, ny - 1);
        const y1 = clamp(Math.ceil((b.north - view.latMin) / dLat), y0 + 1, ny);
        const v = this.dataset.visualization || {};
        const res = (n, wanted) => (Number.isFinite(wanted) && wanted < n ? Math.max(1, Math.round(wanted)) : n);
        return {
            x0,
            y0,
            sx: x1 - x0,
            sy: y1 - y0,
            res: { x: res(x1 - x0, v.resolutionLon), y: res(y1 - y0, v.resolutionLat), z: res(nz, v.resolutionDepth) },
            box: {
                west: b.west + x0 * dLon,
                east: b.west + x1 * dLon,
                north: b.north - y0 * dLat,
                south: b.north - y1 * dLat,
            },
        };
    }

    _updateWindow() {
        const win = this._windowFor(this._view);
        const key = [win.x0, win.y0, win.sx, win.sy, win.res.x, win.res.y, win.res.z].join(',');
        if (key === this._windowKey) return;
        this._windowKey = key;
        const native = win.res.x === win.sx && win.res.y === win.sy && win.res.z === this._grid.nz;
        const worker = native ? this._worker() : null;
        if (worker) {
            const seq = (this._seq = (this._seq || 0) + 1);
            this._pending = { seq, win };
            worker.postMessage({
                type: 'extract',
                offsetX: win.x0,
                offsetY: win.y0,
                offsetZ: 0,
                sizeX: win.sx,
                sizeY: win.sy,
                sizeZ: this._grid.nz,
                seq,
            });
        } else {
            this._pending = null;
            this._showWindow(extractWindow(this._grid, win), win);
        }
    }

    /** A worker extracting windows off the main thread, holding its own copy of the grid. */
    _worker() {
        if (this._extractor !== undefined) return this._extractor;
        this._extractor = null;
        try {
            const worker = new Worker(codeUrl('src/workers/viewportWorker.js'));
            worker.onmessage = ({ data }) => {
                if (data.type !== 'extracted' || data.seq !== this._pending?.seq || this._disposed) return;
                const { win } = this._pending;
                this._pending = null;
                this._showWindow(new Float32Array(data.buffer), win);
            };
            worker.onerror = () => {
                log.warn('Window worker failed; extracting on the main thread');
                worker.terminate();
                this._extractor = null;
                this._windowKey = null;
                if (this._view) this._updateWindow();
            };
            const copy = this._grid.world.slice().buffer;
            worker.postMessage({ type: 'setWorldData', buffer: copy, worldW: this._grid.nx, worldH: this._grid.ny }, [
                copy,
            ]);
            this._extractor = worker;
        } catch (err) {
            log.warn('Window worker unavailable:', err?.message || err);
        }
        return this._extractor;
    }

    _showWindow(values, win) {
        const { x, y, z } = win.res;
        const tex = this.planarTex;
        if (tex && tex.image.width === x && tex.image.height === y && tex.image.depth === z) {
            tex.image.data = values;
            tex.needsUpdate = true;
        } else {
            this.planarTex = this._texture(values, x, y, z);
            this.engine.setDatasetTexture(this.dataset.id, this.planarTex);
            tex?.dispose();
        }
        this._shownBox = win.box;
        this._applyPlacement();
        this._applyClip();
        this.host.requestRender?.();
        // Readers of its values (Raw Data) read the new window
        this.host.dataChanged?.(this.dataset.id);
    }

    // ── Placement, clipping, visibility ─────────────────────────────────

    /** @returns {{west, east, south, north}} The grid's geographic edges */
    _bounds() {
        return datasetBBox(this.dataset);
    }

    /** @returns {{west, east, south, north}} Geographic edges of the planar texture (a world grid: its window) */
    get textureBox() {
        return this._shownBox || this._bounds();
    }

    /** @returns {number} Time frames of the grid (0 before it loads) */
    get frameCount() {
        return this._grid?.times?.length || (this._grid ? 1 : 0);
    }

    _applyPlacement() {
        const { topM, bottomM } = this.alt;
        const { surface, depth } = this._exag;
        const topY = topM * WORLD_Y_PER_METER * (topM >= 0 ? surface : depth);
        const botY = bottomM * WORLD_Y_PER_METER * (bottomM >= 0 ? surface : depth);
        const height = Math.abs(topY - botY);
        // A sub-pixel gap below sea level would hide that the volume starts under the surface
        const gap = topM < 0 ? Math.abs(topY) : 0;
        const extra = gap < height * MIN_GAP ? height * MIN_GAP - gap : 0;
        /** Extra drop below the vertical rule (the depth ruler follows it). */
        this.visualGap = extra;
        this.slot._visualGapOffset = extra;

        const view = this._view;
        const box = this._shownBox;
        if (view && box) {
            const lonR = view.lonMax - view.lonMin;
            const latR = view.latMax - view.latMin;
            const mesh = this.slot.meshPlanar;
            mesh.scale.set(
                ((box.east - box.west) / lonR) * view.scaleX,
                ((box.north - box.south) / latR) * view.scaleZ,
                height || VOLUME_SCALE.y
            );
            mesh.position.set(
                (((box.west + box.east) / 2 - view.lonMin) / lonR - 0.5) * view.scaleX,
                (topY + botY) / 2 - extra,
                ((view.latMax - (box.south + box.north) / 2) / latR - 0.5) * view.scaleZ
            );
            this._inView =
                box.east > view.lonMin && box.west < view.lonMax && box.north > view.latMin && box.south < view.latMax;
            if (this._ruler) {
                // At the box's east edge (within the view), where the volume draws each depth
                const levels = depthLevelsKm(this.dataset);
                const x = ((Math.min(box.east, view.lonMax) - view.lonMin) / lonR - 0.5) * view.scaleX + 0.01;
                const z = ((view.latMax - (box.south + box.north) / 2) / latR - 0.5) * view.scaleZ;
                this._ruler.place(x, z, (km) => topY + (botY - topY) * depthToTexFrac(km, levels) - extra);
            }
        }

        // The globe: its shell's depths (_applyShell); a world grid spans the whole sphere
        this._applyShell();
        const u = this.slot.materialSpherical.uniforms;
        const b = this._globeBox();
        u.geoLonMin.value = b.west * DEG;
        u.geoLonMax.value = b.east * DEG;
        u.geoLatMin.value = b.south * DEG;
        u.geoLatMax.value = b.north * DEG;
        this._applyShown();
    }

    /**
     * The globe's shell: true Earth proportions while the plane's exaggerated depth would reach deeper (it cannot fit
     * inside the globe at the world view), the plane's scale (over the globe's growth) once it is the shallower, so
     * that the deepest zoom matches the plane (Kaveh 2026-11-16, "Like the plane"; globePerMetre).
     */
    _applyShell() {
        const { topM, bottomM } = this.alt;
        const { surface, depth } = this._exag;
        const u = this.slot.materialSpherical.uniforms;
        u.outerRadius.value = 1 + topM * globePerMetre(this._growth, topM >= 0 ? surface : depth);
        u.innerRadius.value = 1 + bottomM * globePerMetre(this._growth, bottomM >= 0 ? surface : depth);
    }

    /** The globe grown k times: the shell's depth scale (_applyShell). */
    setGrowth(k) {
        this._growth = k;
        this._applyShell();
    }

    /** The globe's frame: the whole sphere for a world grid, else the grid's own box. */
    _globeBox() {
        return this._grid?.world ? WORLD : this._bounds();
    }

    /**
     * Clipping in the texture's own coordinates (planar: its box, within the
     * view; globe: the box the shell maps the grid into), depth in km down
     * over the dataset's span.
     */
    _applyClip() {
        const d0 = -this.alt.topM / 1000;
        const d1 = -this.alt.bottomM / 1000;
        const dMin = Math.min(d0, d1);
        const dRange = Math.abs(d1 - d0) || 1;
        const c = this._clip || {};
        let west = c.west ?? -180;
        let east = c.east ?? 180;
        let south = c.south ?? -90;
        let north = c.north ?? 90;
        const out = [0, 0, 0, 1, 1, 1];
        if (this._mode === 'planar') {
            const box = this._shownBox;
            const view = this._view;
            if (!box) return;
            if (view) {
                west = Math.max(west, view.lonMin);
                east = Math.min(east, view.lonMax);
                south = Math.max(south, view.latMin);
                north = Math.min(north, view.latMax);
            }
            const lonR = box.east - box.west || 1;
            const latR = box.north - box.south || 1;
            out[0] = clamp((west - box.west) / lonR, 0, 1);
            out[3] = clamp((east - box.west) / lonR, 0, 1);
            out[1] = clamp((box.north - north) / latR, 0, 1);
            out[4] = clamp((box.north - south) / latR, 0, 1);
        } else {
            const box = this._globeBox();
            const lonR = box.east - box.west || 1;
            const latR = box.north - box.south || 1;
            out[0] = clamp((west - box.west) / lonR, 0, 1);
            out[3] = clamp((east - box.west) / lonR, 0, 1);
            out[1] = clamp((box.north - north) / latR, 0, 1);
            out[4] = clamp((box.north - south) / latR, 0, 1);
        }
        if (Number.isFinite(c.topDepth)) out[2] = clamp((c.topDepth - dMin) / dRange, 0, 1);
        if (Number.isFinite(c.bottomDepth)) out[5] = clamp((c.bottomDepth - dMin) / dRange, 0, 1);
        this.engine.setDatasetClipping(this.dataset.id, out);
    }

    _shown() {
        if (!this._visible || !this._loaded) return false;
        if (this._mode !== 'planar') return !!(this.sphericalTex || this.planarTex);
        return !!this.planarTex && this._inView !== false;
    }

    _applyShown() {
        const shown = this._shown();
        this.engine.setDatasetVisible(this.dataset.id, shown);
        this._ruler?.setVisible(shown && this._mode === 'planar');
        if (shown && this.setProgress && this._progress !== undefined) this._showTime(this._progress);
    }

    /** Depth ruler beside the volume (planar): its depths in km at the heights it draws them. */
    async setDepthRuler(on) {
        this._vis().depthRuler = !!on;
        if (!on) {
            this._ruler?.dispose();
            this._ruler = null;
            return;
        }
        if (this._ruler) return;
        const { DepthRuler } = await import('./DepthRuler.js');
        if (this._disposed || this._ruler || !this._vis().depthRuler) return;
        // Round depths over its own span, and the depths its data names
        const span = [-this.alt.topM / 1000, -this.alt.bottomM / 1000];
        const marks = this.dataset.dataMetadata?.depthMarks || [];
        this._ruler = new DepthRuler(this.root, rulerDepths(span, marks, depthLevelsKm(this.dataset)));
        this._applyPlacement();
    }

    /**
     * The frame of the shown texture, where volume effects place what they
     * draw: the box it covers (degrees) and the depth levels (km down) of
     * its depth axis.
     * @returns {{lonMin: number, lonMax: number, latMin: number, latMax: number, levelsKm: number[]}}
     */
    textureFrame() {
        const b = this._mode === 'spherical' && this._grid?.world ? WORLD : this.textureBox;
        return {
            lonMin: b.west,
            lonMax: b.east,
            latMin: b.south,
            latMax: b.north,
            levelsKm: depthLevelsKm(this.dataset),
        };
    }

    /**
     * A volume effect's uniforms in this volume (planar, spherical), the
     * effect switched on here first when `use` (VolumeRenderer.slotEffectUniforms).
     * @param {string} effectId
     * @param {boolean} [use=true]
     * @returns {Object[]} Empty when the effect is off here and `use` is false
     */
    effectUniforms(effectId, use = true) {
        return this.engine.slotEffectUniforms(this.dataset.id, effectId, use);
    }

    /** Render mode, interpolation, thresholds, lighting, ray steps and opacity from the dataset. */
    applyVisualization() {
        const v = this._vis();
        this._applyRenderMode();
        this.engine.setSlotInterpolation(this.dataset.id, v.interpolation || 'bilinear');
        this._setUniforms({
            rangeMin: v.thresholdMin,
            rangeMax: v.thresholdMax,
            steps: v.raySteps,
            thresholdToMaterial: v.thresholdToMaterial == null ? undefined : !!v.thresholdToMaterial,
            opacity: datasetOpacity(this.dataset, 0.8),
        });
    }

    /** Render mode: 'iso', 'mip', 'mip_lit', 'mip_ao' or 'mida'. */
    setRenderMode(mode) {
        this._vis().renderMode = mode;
        this._applyRenderMode();
    }

    /** Lighting of the lit render modes (flat MIP draws without). */
    setLighting(intensity) {
        this._vis().lighting = intensity;
        this._applyRenderMode();
    }

    /** Interpolation: 'nearest', 'bilinear', 'trilinear' or 'tricubic'. */
    setInterpolation(mode) {
        this._vis().interpolation = mode;
        this.engine.setSlotInterpolation(this.dataset.id, mode);
    }

    /**
     * Values drawn: min..max of 0..1 (either may be omitted); `toMaterial`
     * spreads the ramp over that range.
     */
    setThreshold({ min, max, toMaterial } = {}) {
        const v = this._vis();
        if (min !== undefined) v.thresholdMin = min;
        if (max !== undefined) v.thresholdMax = max;
        if (toMaterial !== undefined) v.thresholdToMaterial = !!toMaterial;
        this._setUniforms({
            rangeMin: min,
            rangeMax: max,
            thresholdToMaterial: toMaterial === undefined ? undefined : !!toMaterial,
        });
    }

    /** Ray-march steps. */
    setSteps(steps) {
        this._vis().raySteps = steps;
        this._setUniforms({ steps });
    }

    _vis() {
        return (this.dataset.visualization ??= {});
    }

    _applyRenderMode() {
        const v = this._vis();
        const lighting = Number.isFinite(v.lighting) ? v.lighting : this.engine.params.lightingIntensity;
        this.engine.setSlotRenderMode(this.dataset.id, v.renderMode || 'iso', lighting);
    }

    /** Uniforms of both projections' materials (numbers and booleans; undefined left as is). */
    _setUniforms(values) {
        for (const mat of [this.slot.materialPlanar, this.slot.materialSpherical]) {
            for (const [name, value] of Object.entries(values)) {
                if (typeof value === 'boolean' || Number.isFinite(value)) mat.uniforms[name].value = value;
            }
        }
    }

    /** Resolution controls: a world grid uploads its window at most at these sizes. */
    setResolution() {
        if (!this._grid?.world || !this._view) return;
        this._updateWindow();
    }

    // ── Capabilities ────────────────────────────────────────────────────

    /** Clipping box {west, east, south, north, topDepth, bottomDepth} (degrees; km down). */
    setClipping(box) {
        this._clip = box ? { ...box } : null;
        this._applyClip();
    }

    /** Lasso selection (LassoTool clipping data), or null to clear it. */
    setLasso(clipData) {
        this.engine.setSlotLasso(this.dataset.id, clipData);
    }

    /**
     * Probe: the values where the ray crosses the shown volume.
     * @param {THREE.Raycaster} raycaster
     * @returns {{distance: number, entry: THREE.Vector3, exit: THREE.Vector3,
     *   samples: {depth: number, norm: number, u: number, v: number, w: number}[]}|null}
     *   `depth` runs 0..1 from entry to exit; values normalised 0..1
     */
    sampleAt(raycaster) {
        const mesh = this._shownMesh();
        if (!mesh) return null;
        const hits = raycaster.intersectObject(mesh, false);
        if (hits.length < 2) return null;
        const entry = hits[0].point.clone();
        const exit = hits[hits.length - 1].point.clone();
        return { distance: hits[0].distance, entry, exit, samples: this.samplesBetween(entry, exit) };
    }

    /** Values sampled from `entry` to `exit` (world points), as sampleAt. */
    samplesBetween(entry, exit) {
        const spherical = this._mode === 'spherical';
        const tex = spherical ? this.sphericalTex || this.planarTex : this.planarTex;
        const data = tex?.image?.data;
        if (!data) return [];
        const W = tex.image.width;
        const H = tex.image.height;
        const D = tex.image.depth;
        const n = Math.max(D, 32);
        const samples = [];
        // What the clipping keeps only (the shaders draw nothing else)
        const at = (t, u, v, w) => {
            if (u < 0 || u > 1 || v < 0 || v > 1 || w < 0 || w > 1) return;
            if (!this.clipKeeps(u, v, w, spherical)) return;
            const ix = Math.min(Math.floor(u * W), W - 1);
            const iy = Math.min(Math.floor(v * H), H - 1);
            const iz = Math.min(Math.floor(w * D), D - 1);
            samples.push({ depth: t, norm: data[iz * W * H + iy * W + ix], u, v, w });
        };
        if (spherical) {
            const u = this.slot.materialSpherical.uniforms;
            const outerR = u.outerRadius.value;
            const innerR = u.innerRadius.value;
            const [lon0, lon1, lat0, lat1] = [u.geoLonMin, u.geoLonMax, u.geoLatMin, u.geoLatMax].map((x) => x.value);
            const p = new THREE.Vector3();
            for (let i = 0; i < n; i++) {
                const t = i / (n - 1);
                p.lerpVectors(entry, exit, t);
                const r = p.length();
                if (r < innerR || r > outerR) continue;
                const lon = Math.atan2(p.x, p.z);
                const lat = Math.asin(Math.max(-1, Math.min(1, p.y / r)));
                at(t, (lon - lon0) / (lon1 - lon0), (lat1 - lat) / (lat1 - lat0), (outerR - r) / (outerR - innerR));
            }
        } else {
            const inv = new THREE.Matrix4().copy(this.slot.meshPlanar.matrixWorld).invert();
            const a = entry.clone().applyMatrix4(inv);
            const b = exit.clone().applyMatrix4(inv);
            for (let i = 0; i < n; i++) {
                const t = i / (n - 1);
                at(t, a.x + 0.5 + (b.x - a.x) * t, a.y + 0.5 + (b.y - a.y) * t, a.z + 0.5 + (b.z - a.z) * t);
            }
        }
        return samples;
    }

    /**
     * Whether its clipping keeps a point of its texture, as its shaders test it (isClipped: the slot's six clip
     * values, the volume's rotation about its centre, west past east across 180° on the globe): the voxel hover,
     * the orbit's pivot and the probe read only what is drawn (Kaveh 2026-11-22, "Fix the hover and probe clipping issue")
     * @param {number} u - Texture x (east)
     * @param {number} v - Texture y (from the north)
     * @param {number} w - Texture z (depth)
     * @param {boolean} [globe] - On the globe (its shell's coordinates)
     * @returns {boolean}
     */
    clipKeeps(u, v, w, globe = false) {
        const cv = this.slot?.clipValues;
        if (!cv) return true;
        let x = u - 0.5,
            y = v - 0.5,
            z = w - 0.5;
        const rot = this.engine?.clipping?.rotation;
        if (rot && (rot[0] || rot[1] || rot[2])) {
            // rotateZ, rotateY, rotateX of the shaders, in that order
            let s = Math.sin(Math.PI * rot[2]),
                c = Math.cos(Math.PI * rot[2]);
            [x, z] = [c * x - s * z, s * x + c * z];
            s = Math.sin(Math.PI * rot[1]);
            c = Math.cos(Math.PI * rot[1]);
            [x, y] = [c * x + s * y, -s * x + c * y];
            s = Math.sin(Math.PI * rot[0]);
            c = Math.cos(Math.PI * rot[0]);
            [y, z] = [c * y + s * z, -s * y + c * z];
        }
        x += 0.5;
        y += 0.5;
        z += 0.5;
        const lonOut = globe && cv[0] > cv[3] ? x > cv[3] && x < cv[0] : x < cv[0] || x > cv[3];
        return !(lonOut || y < cv[1] || z < cv[2] || y > cv[4] || z > cv[5]);
    }

    /**
     * Pick (orbit pivot, voxel hover): the first clearly visible voxel the
     * ray meets in the shown planar volume — inside the threshold range and
     * a quarter into it, as the iso surface draws it, where the clipping keeps it.
     * @param {THREE.Raycaster} raycaster
     * @returns {{distance: number, ix: number, iy: number, iz: number, W: number, H: number, D: number,
     *   u: number, v: number, w: number, norm: number, uvw: {x, y, z}, point: THREE.Vector3}|null}
     *   u, v, w where the ray meets it; uvw and point its centre (texture, world)
     */
    voxelAt(raycaster) {
        const mesh = this.slot.meshPlanar;
        const data = this.planarTex?.image?.data;
        if (this._mode !== 'planar' || !mesh.visible || !data) return null;
        const side = mesh.material.side;
        mesh.material.side = THREE.DoubleSide; // entry and exit faces
        const hits = raycaster.intersectObject(mesh, false);
        mesh.material.side = side;
        if (!hits.length) return null;
        // One hit: the camera is inside the volume
        const entry = hits.length === 1 ? raycaster.ray.origin : hits[0].point;
        const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
        const a = entry.clone().applyMatrix4(inv);
        const b = hits[hits.length - 1].point.clone().applyMatrix4(inv);
        const { width: W, height: H, depth: D } = this.planarTex.image;
        const uniforms = this.slot.materialPlanar.uniforms;
        const rMax = uniforms.rangeMax.value;
        const threshold = uniforms.rangeMin.value + (rMax - uniforms.rangeMin.value) * 0.25;
        const steps = uniforms.steps.value || 300;
        for (let i = 0; i < steps; i++) {
            const t = i / (steps - 1);
            const u = a.x + 0.5 + (b.x - a.x) * t;
            const v = a.y + 0.5 + (b.y - a.y) * t;
            const w = a.z + 0.5 + (b.z - a.z) * t;
            if (u < 0 || u > 1 || v < 0 || v > 1 || w < 0 || w > 1) continue;
            if (!this.clipKeeps(u, v, w)) continue;
            const ix = Math.min(Math.floor(u * W), W - 1);
            const iy = Math.min(Math.floor(v * H), H - 1);
            const iz = Math.min(Math.floor(w * D), D - 1);
            const norm = data[iz * W * H + iy * W + ix];
            if (norm < threshold || norm > rMax) continue;
            const uvw = { x: (ix + 0.5) / W, y: (iy + 0.5) / H, z: (iz + 0.5) / D };
            const point = new THREE.Vector3(uvw.x - 0.5, uvw.y - 0.5, uvw.z - 0.5).applyMatrix4(mesh.matrixWorld);
            const distance = point.distanceTo(raycaster.ray.origin);
            return { distance, ix, iy, iz, W, H, D, u, v, w, norm, uvw, point };
        }
        return null;
    }

    /**
     * On the globe, the orbit's pivot (Kaveh 2026-11-15: Auto-Center there as on the plane): the first clearly
     * visible voxel the ray meets in the shown shell, its threshold as voxelAt's, its centre on the shell.
     * @param {THREE.Raycaster} raycaster
     * @returns {{distance: number, point: THREE.Vector3}|null} World point
     */
    globeVoxelAt(raycaster) {
        const mesh = this.slot.meshSpherical;
        const tex = this.sphericalTex || this.planarTex;
        const data = tex?.image?.data;
        if (this._mode !== 'spherical' || !mesh?.visible || !data) return null;
        const u = this.slot.materialSpherical.uniforms;
        const outerR = u.outerRadius.value;
        const innerR = u.innerRadius.value;
        const [lon0, lon1, lat0, lat1] = [u.geoLonMin, u.geoLonMax, u.geoLatMin, u.geoLatMax].map((x) => x.value);
        // The ray's span inside the shell's outer sphere
        const { origin, direction } = raycaster.ray;
        const b = origin.dot(direction);
        const disc = b * b - (origin.lengthSq() - outerR * outerR);
        if (disc <= 0) return null;
        const t0 = Math.max(0, -b - Math.sqrt(disc));
        const t1 = -b + Math.sqrt(disc);
        if (t1 <= t0) return null;
        const { width: W, height: H, depth: D } = tex.image;
        const rMax = u.rangeMax.value;
        const threshold = u.rangeMin.value + (rMax - u.rangeMin.value) * 0.25;
        const steps = u.steps?.value || 300;
        const p = new THREE.Vector3();
        for (let i = 0; i < steps; i++) {
            const t = t0 + ((t1 - t0) * i) / (steps - 1);
            p.copy(origin).addScaledVector(direction, t);
            const r = p.length();
            if (r < innerR || r > outerR) continue;
            const s = (Math.atan2(p.x, p.z) - lon0) / (lon1 - lon0);
            const v = (lat1 - Math.asin(Math.max(-1, Math.min(1, p.y / r)))) / (lat1 - lat0);
            const w = (outerR - r) / (outerR - innerR);
            if (s < 0 || s > 1 || v < 0 || v > 1 || w < 0 || w > 1) continue;
            if (!this.clipKeeps(s, v, w, true)) continue;
            const ix = Math.min(Math.floor(s * W), W - 1);
            const iy = Math.min(Math.floor(v * H), H - 1);
            const iz = Math.min(Math.floor(w * D), D - 1);
            const norm = data[iz * W * H + iy * W + ix];
            if (norm < threshold || norm > rMax) continue;
            // The voxel's centre: its longitude, latitude and radius
            const lon = lon0 + ((ix + 0.5) / W) * (lon1 - lon0);
            const lat = lat1 - ((iy + 0.5) / H) * (lat1 - lat0);
            const rc = outerR - ((iz + 0.5) / D) * (outerR - innerR);
            const point = new THREE.Vector3(
                rc * Math.cos(lat) * Math.sin(lon),
                rc * Math.sin(lat),
                rc * Math.cos(lat) * Math.cos(lon)
            );
            return { distance: point.distanceTo(origin), point };
        }
        return null;
    }

    /**
     * Longitude, latitude and depth (km down) at texture coordinates of the
     * planar texture (voxel readouts).
     */
    geoAtUVW(u, v, w) {
        const b = this.textureBox;
        return {
            lon: b.west + u * (b.east - b.west),
            lat: b.north - v * (b.north - b.south),
            depthKm: volumeDepthKm(this.dataset, w),
        };
    }

    /**
     * Longitude and latitude of a voxel's centre and the depth of its level
     * (km down), in the planar texture: what its Raw Data row reads.
     */
    geoAtVoxel(ix, iy, iz) {
        const img = this.planarTex?.image;
        const W = img?.width || 1;
        const H = img?.height || 1;
        const D = img?.depth || 1;
        const b = this.textureBox;
        return {
            lon: b.west + ((ix + 0.5) / W) * (b.east - b.west),
            lat: b.north - ((iy + 0.5) / H) * (b.north - b.south),
            depthKm: volumeDepthKm(this.dataset, D > 1 ? iz / (D - 1) : 0),
        };
    }

    /** Longitude, latitude and depth (km down) of a world point in this volume's frame (sting labels). */
    geoAt(point) {
        if (this._mode === 'spherical') {
            const u = this.slot.materialSpherical.uniforms;
            const r = point.length();
            const w = (u.outerRadius.value - r) / (u.outerRadius.value - u.innerRadius.value);
            return {
                lon: (Math.atan2(point.x, point.z) * 180) / Math.PI,
                lat: (Math.asin(Math.max(-1, Math.min(1, point.y / r))) * 180) / Math.PI,
                depthKm: volumeDepthKm(this.dataset, w),
            };
        }
        const mesh = this.slot.meshPlanar;
        mesh.updateWorldMatrix(true, false);
        const local = point.clone().applyMatrix4(new THREE.Matrix4().copy(mesh.matrixWorld).invert());
        return this.geoAtUVW(local.x + 0.5, local.y + 0.5, local.z + 0.5);
    }

    /** @returns {THREE.Mesh|null} The mesh drawn in the current projection, when shown */
    _shownMesh() {
        const mesh = this._mode === 'spherical' ? this.slot.meshSpherical : this.slot.meshPlanar;
        return mesh?.visible ? mesh : null;
    }

    // ── Contract ────────────────────────────────────────────────────────

    setVisible(visible) {
        this._visible = !!visible;
        this._applyShown();
    }

    setProjection(mode) {
        this._mode = mode;
        this.engine.setSlotProjection(this.dataset.id, mode);
        this._applyClip();
        this._applyShown();
    }

    setViewport(view) {
        this._view = view;
        if (this._grid?.world) this._updateWindow();
        this._applyPlacement();
        this._applyClip();
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this._applyPlacement();
    }

    setOpacity(opacity) {
        this.slot.materialPlanar.uniforms.opacity.value = opacity;
        this.slot.materialSpherical.uniforms.opacity.value = opacity;
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
        this.slot.meshPlanar.renderOrder = order;
        this.slot.meshSpherical.renderOrder = order;
    }

    getBounds() {
        return { ...this._bounds(), topM: this.alt.topM, bottomM: this.alt.bottomM };
    }

    dispose() {
        this._disposed = true;
        this._abort.abort();
        if (this.setProgress) this.host.timeline?.unregister(this);
        this._extractor?.terminate();
        this._ruler?.dispose();
        this.engine.unregisterDataset(this.dataset.id);
        this.planarTex?.dispose();
        this.sphericalTex?.dispose();
        this.gradientTexture.dispose();
        this.planarTex = this.sphericalTex = null;
        this.host.scene.remove(this.root);
    }
}

/**
 * What a MEDSEA series' description says and the dataset does not: grid,
 * extent (from 100 m above sea level down to its deepest level), depth
 * levels, value range, unit, time span.
 * @param {Object} md - The dataset's dataMetadata (filled in place)
 * @param {Object} meta - The series' metadata file (MEDSEALoader)
 */
function describeMedsea(md, meta) {
    const { nx, ny, nz } = meta.grid;
    const gb = meta.geoBounds;
    const frames = meta.frames;
    const [first, last] = [frames[0], frames[frames.length - 1]];
    md.dimensions ||= { x: nx, y: ny, z: nz };
    md.bounds ||= {
        lon: [gb.lonMin, gb.lonMax],
        lat: [gb.latMin, gb.latMax],
        depth: [100, -Math.round(gb.depthMax)],
    };
    if (!md.depthLevels && meta.depthLevels?.length > 1) md.depthLevels = meta.depthLevels;
    md.valueRange ||= meta.valueRange;
    md.unit ||= meta.units || 'degC';
    md.timeRange ||= { min: first.timeMs, max: last.timeMs };
    const span = `${first.timeISO.slice(0, 10)} to ${last.timeISO.slice(0, 10)}`;
    md.description ||= `CMEMS ${meta.product} ${meta.variableLong || meta.variable || ''} (${span})`;
}

/** A grid covering the whole world uploads only its window under the view. */
function isWorld(dataset) {
    const b = datasetBBox(dataset);
    return b.east - b.west >= 359 && b.north - b.south >= 179;
}

/**
 * Values as volume texels over their own range (volumeTexels.js: NaN = no data).
 * @returns {{values: Float32Array, min: number, max: number}}
 */
export function normalisedValues(values) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < values.length; i++) {
        if (values[i] < min) min = values[i];
        if (values[i] > max) max = values[i];
    }
    const out = new Float32Array(values.length);
    for (let i = 0; i < values.length; i++) out[i] = texelOf(values[i], min, max - min);
    return { values: out, min, max };
}

/** The window's values, subsampled (nearest) to its texture size. */
function extractWindow(grid, win) {
    const { nx, ny, nz, world } = grid;
    const { x0, y0, sx, sy, res } = win;
    const out = new Float32Array(res.x * res.y * res.z);
    const step = (size, n) => (size > 1 ? (size - 1) / Math.max(n - 1, 1) : 0);
    const kx = step(sx, res.x);
    const ky = step(sy, res.y);
    const kz = step(nz, res.z);
    for (let z = 0; z < res.z; z++) {
        const srcZ = Math.round(z * kz);
        for (let y = 0; y < res.y; y++) {
            const srcY = y0 + Math.round(y * ky);
            const row = srcZ * nx * ny + srcY * nx + x0;
            const dst = z * res.x * res.y + y * res.x;
            for (let x = 0; x < res.x; x++) out[dst + x] = world[row + Math.round(x * kx)] || 0;
        }
    }
    return out;
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}
