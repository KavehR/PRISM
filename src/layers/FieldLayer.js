/**
 * FieldLayer.js - Layer of a 2-D field dataset: grids of values over lat ×
 * lon (one or several tiles, each possibly a series of frames over time),
 * drawn as coloured relief surfaces (FieldSurface). The grids are the
 * dataset's own (`_localData.tiles`: a local import or a project file's
 * copy), an OGC WCS coverage (wcsMetadata), a gridded service request
 * (dataSource.request, see RemoteGridLoader) or the grid files it points to
 * (dataSource.files: PRISM .json + .bin pairs). Relief follows fieldMetadata.relief: 'height' (values are
 * metres up), 'depth' (metres down) or 'flat', through the shared vertical
 * rule: metres × WORLD_Y_PER_METER × surface (above 0) or depth (below 0)
 * exaggeration. On the timeline each area shows the tile whose period holds
 * the time, at that time's frame.
 */
import * as THREE from 'three';
import { decodeCoverage } from '../data/decoders/GeoTIFFDecoder.js';
import { FieldSurface, loadFieldShaders, noDataFloor } from '../rendering/renderers/FieldSurface.js';
import { GLOBE_Y_PER_METER, WORLD_Y_PER_METER } from '../utils/CoordinateTransforms.js';
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';
import { datasetBBox, datasetOpacity } from './common.js';

const log = createLogger('FieldLayer');

/** Colour ramp of a field that brings none (viridis). */
export const DEFAULT_FIELD_STOPS = Object.freeze([
    { position: 0, color: '#440154' },
    { position: 0.25, color: '#3b528b' },
    { position: 0.5, color: '#21918c' },
    { position: 0.75, color: '#5ec962' },
    { position: 1, color: '#fde725' },
]);

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `timeline` {register, unregister, progress}
 */
export function createFieldLayer(dataset, host) {
    return new FieldLayer(dataset, host);
}

/** @returns {Object[]} The 2-D field layers among the app's layers */
export function fieldLayers(app) {
    return app?.layers ? [...app.layers.values()].filter((l) => l instanceof FieldLayer) : [];
}

/** @returns {Object|null} The 2-D field layer of that dataset */
export function fieldLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof FieldLayer ? layer : null;
}

/** @returns {boolean} Whether the dataset's grids are frames over a time span */
export function isTimed(dataset) {
    const tr = dataset.fieldMetadata?.timeRange;
    return !!tr && tr.max > tr.min;
}

class FieldLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `field-layer:${dataset.id}`;
        host.scene.add(this.root);
        this.tiles = [];
        this._abort = new AbortController();
        this._visible = true;
        this._mode = host.projection();
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        this._opacity = datasetOpacity(dataset, 1);
        this._range = { min: 0, max: 1 }; // raw values, set once loaded

        // The gradient editor drives this ramp; the stops stay on the dataset.
        const fm = dataset.fieldMetadata;
        this.gradient = rampAdapter((texture, stops) => {
            for (const t of this.tiles) t.surface.setRamp(texture);
            fm.gradientStops = stops.map((s) => ({ ...s }));
        });
        this.gradient.setGradientStops(fm.gradientStops?.length ? fm.gradientStops : DEFAULT_FIELD_STOPS);
        this._applyColours();

        if (isTimed(dataset)) this.setProgress = (progress) => this._showTime(progress);
        /** Resolves true once the grids are drawn, false when they could not load. */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`Grids of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _load() {
        const [shaders, grids] = await Promise.all([loadFieldShaders(), this._readGrids()]);
        if (this._disposed || !grids?.length) return false;
        const ds = this.dataset;
        const fm = ds.fieldMetadata;
        this._range = valueRange(grids);
        fm.valueRange = { ...this._range };
        grids.forEach((g, i) => {
            const saved = fm.tiles?.[i] || {};
            const frame = g.steps > 1 ? new Float32Array(g.frameSize) : g.data.subarray(0, g.frameSize);
            const surface = new FieldSurface(this.root, shaders, g, this.gradient.texture, frame);
            this.tiles.push({
                ...g,
                name: saved.name ?? g.name,
                group: saved.group,
                visible: saved.visible !== false,
                surface,
                step: -1,
            });
        });
        // What the Outliner and Go to layer read before (or without) the grids
        fm.tiles = this.tiles.map((t) => ({
            name: t.name,
            ...(t.group !== undefined && { group: t.group }),
            visible: t.visible,
            bounds: { ...t.bounds },
        }));
        const b = this.getBounds();
        ds.dataMetadata.bounds = { ...ds.dataMetadata.bounds, lon: [b.west, b.east], lat: [b.south, b.north] };
        const [first] = this.tiles;
        ds.dataMetadata.description ||=
            this.tiles.length > 1 ? `${this.tiles.length} grids` : `${first.nLon}×${first.nLat}`;

        this._applyColours();
        this._applyLift();
        for (const t of this.tiles) t.surface.setOpacity(this._opacity);
        if (this._view) this.setViewport(this._view);
        if (this.setProgress) {
            this.setProgress(this.host.timeline?.progress?.() ?? 0);
            this.host.timeline?.register(this);
        } else {
            for (const t of this.tiles) this._setStep(t, 0);
            this._applyShown();
        }
        return true;
    }

    /** @returns {Promise<Object[]|null>} The grids, from the dataset or its files */
    async _readGrids() {
        const local = this.dataset._localData;
        if (local?.tiles?.length) return local.tiles.map((t, i) => gridOf(t.meta, t.data, t.name ?? `Grid ${i + 1}`));
        const wm = this.dataset.wcsMetadata;
        if (wm?.serverUrl && wm.coverageId) return [await readCoverage(this.dataset, this._abort.signal)];
        const src = this.dataset.dataSource || {};
        if (src.type === 'remote' && src.request) {
            const { fetchRemoteGrid } = await import('../data/loaders/RemoteGridLoader.js');
            const tile = await fetchRemoteGrid(src.request, { signal: this._abort.signal });
            // Kept for a portable save
            this.dataset._localData = { tiles: [tile] };
            return [gridOf(tile.meta, tile.data, src.request.variable)];
        }
        const files = gridFiles(src);
        if (!files.length) return null;
        return Promise.all(files.map((path) => readGridFile(path, this._abort.signal)));
    }

    /** Timeline: each area shows the tile whose period holds the time, at that frame. */
    _showTime(progress) {
        const tr = this.dataset.fieldMetadata.timeRange;
        const t = tr.min + Math.min(1, Math.max(0, progress)) * (tr.max - tr.min);
        const areas = new Map();
        for (const tile of this.tiles) {
            const key = areaKey(tile.bounds);
            if (!areas.has(key)) areas.set(key, []);
            areas.get(key).push(tile);
        }
        for (const tiles of areas.values()) {
            const timed = tiles.filter((x) => x.visible && Number.isFinite(x.startMs));
            // The latest period started by t, else the earliest
            let pick = null;
            for (const x of timed) if (x.startMs <= t && (!pick || x.startMs > pick.startMs)) pick = x;
            if (!pick) for (const x of timed) if (!pick || x.startMs < pick.startMs) pick = x;
            for (const x of tiles) {
                x.onNow = !Number.isFinite(x.startMs) || x === pick;
                if (x === pick) this._setStep(x, stepAt(x, t));
            }
            for (const x of tiles) if (x.step < 0) this._setStep(x, 0);
        }
        this._applyShown();
    }

    _setStep(tile, step) {
        if (step === tile.step) return;
        tile.step = step;
        const off = step * tile.frameSize;
        tile.surface.setFrame(tile.data.subarray(off, off + tile.frameSize));
    }

    _applyShown() {
        for (const t of this.tiles) t.surface.setShown(this._visible && t.visible && t.onNow !== false, this._mode);
    }

    /** Sign of the heights and lift per metre above / below 0, from the relief setting. */
    _applyLift() {
        const relief = this.dataset.fieldMetadata.relief;
        const sign = relief === 'depth' ? -1 : 1;
        const on = relief === 'height' || relief === 'depth' ? 1 : 0;
        const { surface, depth } = this._exag;
        for (const t of this.tiles) {
            t.surface.setLift(
                sign,
                on * WORLD_Y_PER_METER * surface,
                on * WORLD_Y_PER_METER * depth,
                on * GLOBE_Y_PER_METER * surface,
                on * GLOBE_Y_PER_METER * depth
            );
        }
    }

    /** Colour range in heights (depths flip), shared by the tiles and the gradient editor's labels. */
    _applyColours() {
        const ds = this.dataset;
        const relief = ds.fieldMetadata.relief;
        const { min, max } = this._range;
        const [lo, hi] = relief === 'depth' ? [-max, -min] : [min, max];
        const metres = relief === 'height' || relief === 'depth';
        Object.assign(this.gradient.settings, {
            normMin: lo,
            normMax: hi,
            title: metres ? 'Elevation' : ds.name,
            unit: metres ? 'm' : ds.dataMetadata?.unit || '',
        });
        for (const t of this.tiles) t.surface.setColourRange(lo, hi);
    }

    /** Relief control: 'height', 'depth' or 'flat'. */
    setRelief(relief) {
        this.dataset.fieldMetadata.relief = relief;
        this._applyLift();
        this._applyColours();
    }

    /** Outliner eye of one tile. */
    setTileVisible(index, visible) {
        const tile = this.tiles[index];
        if (!tile) return;
        tile.visible = !!visible;
        const saved = this.dataset.fieldMetadata.tiles?.[index];
        if (saved) saved.visible = tile.visible;
        if (this.setProgress) this.setProgress(this.host.timeline?.progress?.() ?? 0);
        else this._applyShown();
    }

    /**
     * Value under the pointer (Data Analysis probe): the nearest shown tile hit.
     * @param {THREE.Raycaster} raycaster
     * @returns {{value: number, unit: string, distance: number, u: number, v: number,
     *   step?: number, steps?: number}|null} Heights in metres when the field has relief,
     *   else the raw value; u, v across the grid
     */
    pick(raycaster) {
        let best = null;
        for (const t of this.tiles) {
            const mesh = t.surface.shownMesh;
            if (!mesh) continue;
            const hit = raycaster.intersectObject(mesh, false)[0];
            if (!hit?.uv || (best && hit.distance >= best.distance)) continue;
            let { x: u, y: v } = hit.uv;
            if (mesh === t.surface.planar) {
                const w = t.surface.planarMaterial.uniforms;
                u = w.uvOffset.value.x + u * w.uvScale.value.x;
                v = w.uvOffset.value.y + v * w.uvScale.value.y;
            }
            const col = Math.min(t.nLon - 1, Math.max(0, Math.floor(u * t.nLon)));
            const row = Math.min(t.nLat - 1, Math.max(0, Math.floor(v * t.nLat)));
            const raw = t.surface.frame[row * t.nLon + col];
            if (!(raw >= noDataFloor(t.noData))) continue;
            const relief = this.dataset.fieldMetadata.relief;
            const metres = relief === 'height' || relief === 'depth';
            best = {
                value: relief === 'depth' ? -raw : raw,
                unit: metres ? 'm' : this.dataset.dataMetadata?.unit || '',
                distance: hit.distance,
                u,
                v,
                ...(t.steps > 1 && { step: t.step, steps: t.steps }),
            };
        }
        return best;
    }

    /** @returns {number} Bytes of the layer's value textures */
    get textureBytes() {
        return this.tiles.reduce((sum, t) => sum + t.surface.textureBytes, 0);
    }

    setVisible(visible) {
        this._visible = !!visible;
        this._applyShown();
    }

    setProjection(mode) {
        this._mode = mode;
        this._applyShown();
    }

    setViewport(view) {
        this._view = view;
        for (const t of this.tiles) t.surface.setView(view);
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this._applyLift();
    }

    setOpacity(opacity) {
        this._opacity = opacity;
        for (const t of this.tiles) t.surface.setOpacity(opacity);
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
    }

    getBounds() {
        const boxes = this.tiles.length
            ? this.tiles.map((t) => t.bounds)
            : this.dataset.fieldMetadata.tiles?.map((t) => t.bounds);
        if (!boxes?.length || !boxes.every(Boolean)) return datasetBBox(this.dataset);
        return {
            west: Math.min(...boxes.map((b) => b.west)),
            east: Math.max(...boxes.map((b) => b.east)),
            south: Math.min(...boxes.map((b) => b.south)),
            north: Math.max(...boxes.map((b) => b.north)),
        };
    }

    dispose() {
        this._disposed = true;
        this._abort.abort();
        if (this.setProgress) this.host.timeline?.unregister(this);
        for (const t of this.tiles) t.surface.dispose();
        this.tiles = [];
        this.gradient.texture?.dispose();
        this.host.scene.remove(this.root);
    }
}

/**
 * A colour ramp the gradient editor drives as it drives a DEM renderer
 * (gradientStops, settings {normMin, normMax, title, unit}, setGradientStops):
 * each change makes a 256 × 1 texture, handed to `onChange(texture, stops)`.
 */
function rampAdapter(onChange) {
    return {
        gradientStops: [],
        settings: { normMin: 0, normMax: 1 },
        texture: null,
        setGradientStops(stops) {
            this.gradientStops = stops;
            const data = new Uint8Array(256 * 4);
            for (let i = 0; i < 256; i++) data.set([...rampColour(stops, i / 255), 255], i * 4);
            this.texture?.dispose();
            this.texture = new THREE.DataTexture(data, 256, 1, THREE.RGBAFormat);
            this.texture.needsUpdate = true;
            onChange(this.texture, stops);
        },
    };
}

/** [r, g, b] of the ramp at t (0..1), linear between stops. */
function rampColour(stops, t) {
    if (!stops.length) return [128, 128, 128];
    let lo = stops[0];
    let hi = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
        if (t >= stops[i].position && t <= stops[i + 1].position) {
            lo = stops[i];
            hi = stops[i + 1];
            break;
        }
    }
    const span = hi.position - lo.position;
    const f = span > 0 ? (t - lo.position) / span : 0;
    const rgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    const a = rgb(lo.color);
    const b = rgb(hi.color);
    return a.map((x, k) => Math.round(x + (b[k] - x) * f));
}

/**
 * GetCoverage URL. WCS 2.x subsets with `SUBSET=axis(min,max)` (Long/Lat);
 * CRS84 output keeps lon-first order, matching our bbox convention.
 */
function getCoverageUrl(wm, bbox) {
    const u = new URL(wm.serverUrl);
    const params = u.searchParams;
    const v = wm.version || '2.0.1';
    params.set('SERVICE', 'WCS');
    params.set('VERSION', v);
    params.set('REQUEST', 'GetCoverage');
    if (v.startsWith('2')) {
        params.set('COVERAGEID', wm.coverageId);
        params.set('SUBSET', `Long(${bbox.west},${bbox.east})`);
        params.append('SUBSET', `Lat(${bbox.south},${bbox.north})`);
        params.set('FORMAT', 'image/tiff');
        params.set('OUTPUTCRS', 'http://www.opengis.net/def/crs/OGC/1.3/CRS84');
    } else {
        params.set('IDENTIFIER', wm.coverageId);
        params.set(
            'BOUNDINGBOX',
            `${bbox.west},${bbox.south},${bbox.east},${bbox.north},urn:ogc:def:crs:OGC:1.3:CRS84`
        );
        params.set('FORMAT', 'image/tiff');
        params.set('GRIDBASECRS', 'urn:ogc:def:crs:OGC:1.3:CRS84');
    }
    return u.toString();
}

/** A WCS coverage (GetCoverage as GeoTIFF) as a grid; the decoded extent goes back to wcsMetadata. */
async function readCoverage(dataset, signal) {
    const wm = dataset.wcsMetadata;
    const bbox = wm.bbox || datasetBBox(dataset);
    const res = await fetch(getCoverageUrl(wm, bbox), {
        headers: { Accept: 'image/tiff, application/octet-stream, */*' },
        signal,
    });
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`GetCoverage HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const decoded = await decodeCoverage(await res.arrayBuffer(), { fallbackBbox: bbox });
    const { nLon, nLat } = decoded;
    // Grids run south → north; a GeoTIFF's rows usually start at the north edge
    const data = decoded.northUp ? flipRows(decoded.data, nLon, nLat) : decoded.data;
    wm.bbox = { ...decoded.bbox };
    wm.nodataValue = decoded.nodataValue;
    wm.decodedAt = Date.now();
    const meta = { grid: { nLon, nLat }, bounds: decoded.bbox, noDataValue: decoded.nodataValue };
    return gridOf(meta, data, wm.coverageId);
}

function flipRows(data, nLon, nLat) {
    const out = new Float32Array(data.length);
    for (let y = 0; y < nLat; y++) out.set(data.subarray((nLat - 1 - y) * nLon, (nLat - y) * nLon), y * nLon);
    return out;
}

/** Grid files a dataset points to: PRISM .json + .bin pairs (older files: S-102 jsonUrl, S-104 basePath + names). */
function gridFiles(src) {
    if (Array.isArray(src.files) && src.type === 'grid-files') return src.files;
    if (src.jsonUrl) return [src.jsonUrl];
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
    return gridOf(meta, new Float32Array(await bin.arrayBuffer()), name);
}

/**
 * A grid from PRISM grid-file metadata ({grid: {nLon, nLat}, bounds,
 * noDataValue, time?: {steps, first, last}}) and its values: frames one
 * after another, rows south → north.
 */
function gridOf(meta, data, name) {
    const { nLon, nLat } = meta.grid;
    const frameSize = nLon * nLat;
    let steps = Math.max(1, meta.time?.steps || 1);
    if (data.length < steps * frameSize) {
        log.warn(`${name}: ${data.length} values, expected ${steps * frameSize}`);
        steps = Math.max(1, Math.floor(data.length / frameSize));
    }
    return {
        name,
        bounds: { west: meta.bounds.west, east: meta.bounds.east, south: meta.bounds.south, north: meta.bounds.north },
        nLon,
        nLat,
        noData: Number.isFinite(meta.noDataValue) ? meta.noDataValue : -9999,
        data,
        frameSize,
        steps,
        // Frame times: listed, or evenly spaced from first to last
        times: Array.isArray(meta.time?.times) ? meta.time.times : null,
        startMs: Array.isArray(meta.time?.times) ? meta.time.times[0] : parseTime(meta.time?.first),
        endMs: Array.isArray(meta.time?.times) ? meta.time.times[steps - 1] : parseTime(meta.time?.last),
    };
}

/** Frame of a timed grid at time t: the last frame that started by t. */
function stepAt(tile, t) {
    if (tile.times) {
        let step = 0;
        while (step + 1 < tile.steps && tile.times[step + 1] <= t) step++;
        return step;
    }
    const dt = tile.steps > 1 ? (tile.endMs - tile.startMs) / (tile.steps - 1) : 0;
    const step = dt > 0 ? Math.floor((t - tile.startMs) / dt + 1e-6) : 0;
    return Math.min(tile.steps - 1, Math.max(0, step));
}

/** Epoch ms of an ISO 8601 time, basic (20251201T000000Z) or extended form. */
function parseTime(t) {
    if (typeof t === 'number') return t;
    if (typeof t !== 'string') return NaN;
    const m = t.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.parse(t);
}

/** Range of the valid values of all grids; NaN cells become no-data. */
function valueRange(grids) {
    let min = Infinity;
    let max = -Infinity;
    for (const g of grids) {
        const d = g.data;
        const floor = noDataFloor(g.noData);
        for (let i = 0; i < d.length; i++) {
            const v = d[i];
            if (v !== v) d[i] = g.noData;
            else if (v >= floor) {
                if (v < min) min = v;
                if (v > max) max = v;
            }
        }
    }
    if (!(max >= min)) return { min: 0, max: 1 };
    return max > min ? { min, max } : { min, max: min + 1 };
}

/** Tiles over the same area are one place at different times. */
function areaKey(b) {
    return [b.west, b.east, b.south, b.north].map((v) => v.toFixed(5)).join(',');
}
