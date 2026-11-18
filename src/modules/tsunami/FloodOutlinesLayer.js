/**
 * FloodOutlinesLayer.js - Layer of a flood-outlines dataset (C6 World Tsunami
 * Risk; Kaveh 2026-11-11, "Outlines over clear bands": crisp lines of
 * constant screen width around each band, visible at every zoom, loaded by
 * view): the line tiles of tools/tsunami/outlines.mjs, each band's edge in
 * its colour over a dark edge. On the plane the data viewport's tiles at the
 * drape's level, nothing outside the viewport; on the globe every tile at the
 * terrain's globe level, its near side only (a plane at the horizon, moved
 * with the camera each frame). On the ground (the terrain's height, the sea
 * surface over water) under the shared exaggeration, drawn after the terrain
 * (the Outliner's order), never hidden by it: the heights read and the
 * terrain drawn differ by more than a lift would cover.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { dataUrl } from '../../utils/appUrls.js';
import { GLOBE_R, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { createLogger } from '../../utils/Logger.js';
import { FinestGround, placedR, placedY, placementMetres } from '../../utils/placement.js';
import { FAT_LINE_POINT, GlobeBoxClip, grownRadius, throttled } from '../../layers/grownGlobe.js';
import { datasetOpacity, followTerrain } from '../../layers/common.js';
import { decodeLineTile, planarLevel, tileBox, tilesOver } from './lineTiles.js';

const log = createLogger('FloodOutlinesLayer');

const FORMAT = 'prism-flood-outlines/v1';
const DEFAULT_ORDER = 100; // until the Outliner gives one (the dark edge at it, the colours one above)
const PLANAR_LIFT = 0.00005; // world units over the ground
const GLOBE_LIFT = 0.0003; // over the coarser globe relief
const HALO_OPACITY = 0.6; // the dark edge, × the opacity
const CACHE = 400; // tiles kept
export const DEFAULT_WIDTH = 2; // px

/** @returns {FloodOutlinesLayer} */
export function createFloodOutlinesLayer(dataset, host) {
    return new FloodOutlinesLayer(dataset, host);
}

class FloodOutlinesLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this._visible = true;
        this._mode = 'planar';
        this._view = null;
        this._exag = { surface: 1, depth: 1 };
        this._tiles = new Map(); // "z/x/y" → decoded tile, null (none), or a promise while it loads
        this._want = null; // {mode, keys} the view asks for
        this._built = null; // its key once drawn
        this._abort = new AbortController();
        const width = Number(dataset.visualization?.lineWidth);
        this._width = Number.isFinite(width) && width > 0 ? width : DEFAULT_WIDTH;
        this._opacity = datasetOpacity(dataset, 1);
        this._order = DEFAULT_ORDER;
        this._clip = [
            new THREE.Plane(new THREE.Vector3(1, 0, 0), 0.5),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0.5),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), 0.5),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.5),
        ];
        // The globe's near side: points p with p·ĉ ≥ R²/|c| (c the camera)
        this._horizon = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
        // On the globe only inside its data viewport box; lifts and heights over its growth
        this._globeClip = new GlobeBoxClip();
        this._growth = 1;
        this._regrow = throttled(() => this._place());
        this._materials = {
            planarHalo: this._material(false, true),
            planarLine: this._material(true, true),
            sphereHalo: this._material(false, false),
            sphereLine: this._material(true, false),
        };
        this.planar = new THREE.Group();
        this.planar.name = 'flood-outlines-planar';
        this.sphere = new THREE.Group();
        this.sphere.name = 'flood-outlines-spherical';
        host.scene?.add(this.planar);
        host.scene?.add(this.sphere);
        this._show();
        this._follow = followTerrain(
            host.terrain,
            () => {
                this._update();
                this._place();
            },
            () => this._visible
        );
        /** Resolves true once the outlines' index is read, false when it could not be. */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`Outlines of ${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    /** A line material: the band's colours, or the dark edge under them; clipped to the data viewport or the globe's near side. */
    _material(colours, planar) {
        const m = new LineMaterial({
            color: colours ? 0xffffff : 0x000000,
            vertexColors: colours,
            linewidth: colours ? this._width : this._width + 2,
            transparent: true,
            opacity: colours ? this._opacity : this._opacity * HALO_OPACITY,
            depthTest: false,
            depthWrite: false,
        });
        m.clippingPlanes = planar ? this._clip : [this._horizon];
        if (!planar) this._globeClip.patch(m, FAT_LINE_POINT);
        return m;
    }

    async _load() {
        const base = this.dataset.dataSource?.path;
        if (!base) return false;
        const read = async (file) => {
            const res = await fetch(dataUrl(`${base}/${file}`), { signal: this._abort.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status} for ${base}/${file}`);
            return res.json();
        };
        const meta = await read('outlines.json');
        if (meta.format !== FORMAT) throw new Error(`${base}/outlines.json: not ${FORMAT}`);
        const index = await read(meta.index || 'index.json');
        if (this._disposed) return false;
        this.meta = meta;
        this._have = new Set();
        for (const [z, keys] of Object.entries(index.zooms || {})) for (const k of keys) this._have.add(`${z}:${k}`);
        this._colours = meta.bands.map((b) => new THREE.Color(b.color));
        this.dataset._outlineKm = meta.bands.map((b) => b.km);
        this._update();
        return true;
    }

    /**
     * The tiles the view asks for: the data viewport's at the drape's level; on the globe the whole globe's at the
     * terrain's globe level, its data viewport box's at the level the plane takes for a view that wide (never
     * coarser).
     */
    _wanted() {
        if (!this.meta) return null;
        const max = this.meta.maxZoom ?? 9;
        let z, tiles;
        if (this._mode === 'spherical') {
            const level = this.host.terrain?.layer()?.renderer?.globeLevel?.();
            z = Math.max(0, Math.min(max, Number.isFinite(level) ? level : 4));
            const box = this._globeClip.cutting;
            if (!box) {
                tiles = tilesOver(z, -180, 180, -90, 90);
            } else {
                const everyLon = box.west <= -180 && box.east >= 180;
                const height = box.north - box.south;
                const width = everyLon ? 2 * height : box.east - box.west + (box.west > box.east ? 360 : 0);
                z = Math.max(z, planarLevel(width, max));
                tiles =
                    everyLon || box.west <= box.east
                        ? tilesOver(z, box.west, box.east, box.south, box.north)
                        : [
                              ...tilesOver(z, box.west, 180, box.south, box.north),
                              ...tilesOver(z, -180, box.east, box.south, box.north),
                          ];
            }
        } else {
            const v = this._view;
            if (!v) return null;
            z = planarLevel(v.lonMax - v.lonMin, max);
            tiles = tilesOver(z, v.lonMin, v.lonMax, v.latMin, v.latMax);
        }
        const nx = 2 ** z;
        const keys = tiles
            .filter(({ x, y }) => this._have.has(`${z}:${y * nx + x}`))
            .map(({ x, y }) => `${z}/${x}/${y}`);
        return { mode: this._mode, keys, id: `${this._mode}|${keys.join(';')}` };
    }

    /** Ask for the tiles the view needs; draw them once all are in. */
    _update() {
        if (!this._visible || this._disposed) return;
        const want = this._wanted();
        if (!want) return;
        this._want = want;
        for (const key of want.keys) if (!this._tiles.has(key)) this._fetch(key);
        this._buildWhenReady();
    }

    _fetch(key) {
        const [z, x, y] = key.split('/').map(Number);
        const url = dataUrl(
            `${this.dataset.dataSource.path}/${this.meta.tiles.replace('{z}', z).replace('{x}', x).replace('{y}', y)}`
        );
        const job = fetch(url, { signal: this._abort.signal })
            .then((res) => (res.ok ? res.arrayBuffer() : null))
            .then((buf) => (buf ? decodeLineTile(buf, tileBox(z, x, y)) : null))
            .catch(() => null)
            .then((tile) => {
                if (this._disposed) return;
                this._tiles.set(key, tile);
                this._trimCache();
                this._buildWhenReady();
            });
        this._tiles.set(key, job);
    }

    /** At most CACHE tiles: the oldest the view does not ask for go. */
    _trimCache() {
        if (this._tiles.size <= CACHE) return;
        const keep = new Set(this._want?.keys ?? []);
        for (const [key, tile] of this._tiles) {
            if (this._tiles.size <= CACHE) break;
            if (!keep.has(key) && !(tile instanceof Promise)) this._tiles.delete(key);
        }
    }

    _buildWhenReady() {
        const want = this._want;
        if (!want || want.id === this._built) return;
        if (want.keys.some((key) => this._tiles.get(key) instanceof Promise)) return;
        this._build(want);
    }

    /** The view's lines as segments: their points (lon, lat), band colours and the meshes. */
    _build(want) {
        let segments = 0,
            points = 0;
        const tiles = want.keys.map((key) => this._tiles.get(key)).filter(Boolean);
        for (const t of tiles) {
            points += t.lonLat.length / 2;
            segments += t.lonLat.length / 2 - t.ends.length;
        }
        const lonLat = new Float64Array(points * 2);
        const first = new Uint32Array(segments); // each segment's first point
        const colours = new Float32Array(segments * 6);
        let p = 0,
            s = 0;
        for (const t of tiles) {
            lonLat.set(t.lonLat, p * 2);
            let start = 0;
            for (let i = 0; i < t.ends.length; i++) {
                const c = this._colours[t.bands[i]] ?? this._colours[0];
                for (let k = start; k < t.ends[i] - 1; k++, s++) {
                    first[s] = p + k;
                    const o = s * 6;
                    colours[o] = colours[o + 3] = c.r;
                    colours[o + 1] = colours[o + 4] = c.g;
                    colours[o + 2] = colours[o + 5] = c.b;
                }
                start = t.ends[i];
            }
            p += t.lonLat.length / 2;
        }
        this._clear();
        this._built = want.id;
        this._lonLat = lonLat;
        this._first = first;
        this._ground = new FinestGround();
        this._heights = new Float32Array(points);
        if (segments === 0) return;
        const planar = want.mode === 'planar';
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(this._positions(planar));
        geometry.setColors(colours);
        const group = planar ? this.planar : this.sphere;
        const m = this._materials;
        const halo = new LineSegments2(geometry, planar ? m.planarHalo : m.sphereHalo);
        const line = new LineSegments2(geometry, planar ? m.planarLine : m.sphereLine);
        for (const mesh of [halo, line]) {
            mesh.frustumCulled = false;
            group.add(mesh);
        }
        this._meshes = [halo, line];
        this._applyOrder();
        this._geometry = geometry;
        this._builtPlanar = planar;
        this.tick();
        this.host.requestRender?.(2);
    }

    _applyOrder() {
        (this._meshes ?? []).forEach((mesh, i) => (mesh.renderOrder = this._order + i));
    }

    /** Each rendered frame: the globe's horizon follows the camera (its sea level as the globe has grown). */
    tick() {
        if (this._mode !== 'spherical' || !this._visible) return;
        const camera = this.host.camera?.();
        if (!camera) return;
        const c = camera.position;
        const d = c.length();
        const R = grownRadius(GLOBE_R.dem, this._growth);
        if (!(d > R)) return;
        this._horizon.normal.copy(c).divideScalar(d);
        this._horizon.constant = -(R * R) / d;
    }

    /** The globe grown k times: the lines' heights over k. */
    setGrowth(k) {
        this._growth = k;
        if (this._builtPlanar === false) this._regrow();
    }

    /** The globe's data viewport box: the lines only inside it, the box's tiles. */
    setGlobeBox(box) {
        this._globeClip.set(box, this._mode === 'spherical');
        if (this._mode === 'spherical') this._update();
    }

    /**
     * Segment ends placed on the ground: on the plane in lon/lat units (X lon, Z −lat; the group maps
     * them), Y the height; on the globe at the height's radius.
     */
    _positions(planar) {
        const ll = this._lonLat,
            first = this._first,
            heights = this._heights;
        const terrain = this.host.terrain;
        for (let k = 0; k < heights.length; k++) {
            heights[k] = placementMetres('surface', this._ground.at(terrain, k, ll[k * 2], ll[k * 2 + 1]));
        }
        const pos = new Float32Array(first.length * 6);
        const at = (k, o) => {
            const lon = ll[k * 2],
                lat = ll[k * 2 + 1];
            if (planar) {
                pos[o] = lon;
                pos[o + 1] = placedY(heights[k], this._exag) + PLANAR_LIFT;
                pos[o + 2] = -lat;
            } else {
                lonLatToSphere(
                    lon,
                    lat,
                    grownRadius(placedR(heights[k], this._exag) + GLOBE_LIFT, this._growth),
                    pos,
                    o
                );
            }
        };
        for (let s = 0; s < first.length; s++) {
            at(first[s], s * 6);
            at(first[s] + 1, s * 6 + 3);
        }
        return pos;
    }

    /** The lines on the ground again (the terrain or the exaggeration changed). */
    _place() {
        const g = this._geometry;
        if (!g) return;
        const start = g.attributes.instanceStart;
        start.data.array.set(this._positions(this._builtPlanar));
        start.data.needsUpdate = true;
        g.computeBoundingBox();
        g.computeBoundingSphere();
        this._follow.placed();
        this.host.requestRender?.(2);
    }

    _clear() {
        for (const group of [this.planar, this.sphere]) {
            while (group.children.length) group.remove(group.children[0]);
        }
        this._geometry?.dispose();
        this._geometry = null;
        this._meshes = null;
        this._built = null;
    }

    setVisible(visible) {
        this._visible = !!visible;
        this._show();
        if (this._visible) {
            this._update();
            this._follow.show();
        }
        this.host.requestRender?.(2);
    }

    setProjection(mode) {
        this._mode = mode;
        this._globeClip.set(this._globeClip.box, mode === 'spherical');
        this._show();
        this._update();
        this.host.requestRender?.(2);
    }

    _show() {
        this.planar.visible = this._visible && this._mode === 'planar';
        this.sphere.visible = this._visible && this._mode === 'spherical';
    }

    setViewport(view) {
        this._view = view;
        this._applyViewport();
        this._update();
    }

    /** The plane's group maps lon/lat to the scene as the data viewport does; the clip planes hold its edges. */
    _applyViewport() {
        const v = this._view;
        if (!v) return;
        const lonRange = v.lonMax - v.lonMin,
            latRange = v.latMax - v.latMin;
        const sx = v.scaleX / lonRange,
            sz = v.scaleZ / latRange;
        this.planar.scale.set(sx, 1, sz);
        this.planar.position.set(-(v.lonMin + lonRange / 2) * sx, 0, (v.latMax - latRange / 2) * sz);
        this.planar.updateMatrixWorld(true);
        const hx = v.scaleX / 2,
            hz = v.scaleZ / 2;
        this._clip[0].constant = hx;
        this._clip[1].constant = hx;
        this._clip[2].constant = hz;
        this._clip[3].constant = hz;
        this.host.requestRender?.(2);
    }

    // On the ground: the surface exaggeration lifts them with the land
    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this._place();
    }

    setOpacity(opacity) {
        this._opacity = opacity;
        const m = this._materials;
        m.planarLine.opacity = m.sphereLine.opacity = opacity;
        m.planarHalo.opacity = m.sphereHalo.opacity = opacity * HALO_OPACITY;
        this.host.requestRender?.(2);
    }

    /** Width of the lines in pixels (the dark edge 2 px wider). */
    setLineWidth(px) {
        const w = Number(px);
        if (!(w > 0)) return;
        this._width = w;
        const m = this._materials;
        m.planarLine.linewidth = m.sphereLine.linewidth = w;
        m.planarHalo.linewidth = m.sphereHalo.linewidth = w + 2;
        this.host.requestRender?.(2);
    }

    /** The Outliner's order (after the terrain's depth clear): the dark edge at it, the colours above. */
    setRenderOrder(order) {
        if (!Number.isFinite(order)) return;
        this._order = order;
        this._applyOrder();
        this.host.requestRender?.(2);
    }

    getBounds() {
        return { west: -180, east: 180, south: -60, north: 75 };
    }

    dispose() {
        this._disposed = true;
        this._regrow.cancel();
        this._abort.abort();
        this._follow.dispose();
        this._clear();
        for (const m of Object.values(this._materials)) m.dispose();
        for (const group of [this.planar, this.sphere]) group.parent?.remove(group);
        this._tiles.clear();
        this.host.requestRender?.(2);
    }
}
