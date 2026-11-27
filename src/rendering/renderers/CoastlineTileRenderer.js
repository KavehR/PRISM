/**
 * CoastlineTileRenderer.js — Tiled HD coastline renderer.
 *
 * Loads coastline tiles on demand based on the current viewport.
 * Tile scheme: <tileDir>/{z}/{x}/{y}.bin (or .json), tileDir under the data root
 * Each tile is a JSON array of linestrings: [[[lon,lat], ...], ...]
 * A square without coastline has no tile: <tileDir>/index.json lists those
 * that exist (tools/coastline_json_to_bin.cjs), and only those are asked for;
 * without it, every square in view is.
 *
 * Uses merged THREE.LineSegments (single draw call) for both planar and
 * spherical modes. Viewport clipping with segment splitting for planar.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { createLogger } from '../../utils/Logger.js';
import { GLOBE_R, LEGACY_PLANAR_Y, lonLatToSphere } from '../../utils/CoordinateTransforms.js';
import { dataUrl } from '../../utils/appUrls.js';
import { coastCover, coastShown, coastTileInBox, neededCoastTiles, parseCoastKey } from './coastTiles.js';

const log = createLogger('CoastlineTileRenderer');

const TILE_DIR = 'data/CoastlinesHD/tiles'; // default tile folder, under the data root
const INDEX_FORMAT = 'prism-tile-index/v1'; // <tileDir>/index.json: the tiles that exist

/**
 * Determine the best tile zoom for a given viewport longitude range.
 * Tiles at zoom z cover 360/2^z degrees of longitude each.
 * We pick the zoom where ~4-8 tiles span the viewport width.
 */
function zoomForViewport(lonRange) {
    // Target: each tile covers roughly 1/5 of the viewport width
    for (let z = 9; z >= 0; z--) {
        const tileLonSpan = 360 / 2 ** z;
        if (tileLonSpan >= lonRange / 6) return z;
    }
    return 0;
}

/**
 * @param {number} z - Level
 * @param {number[][]} columns - [first, last] tile columns (two across 180°)
 * @param {number} firstRow - Northernmost tile row
 * @param {number} lastRow - Southernmost tile row
 * @returns {Set<string>} The tiles' "z/x/y" keys
 */
function tileKeys(z, columns, firstRow, lastRow) {
    const keys = new Set();
    for (const [first, last] of columns) {
        for (let tx = first; tx <= last; tx++) {
            for (let ty = firstRow; ty <= lastRow; ty++) keys.add(`${z}/${tx}/${ty}`);
        }
    }
    return keys;
}

/**
 * CoastlineTileRenderer
 */
const SPHERE_RADIUS = GLOBE_R.coast; // on the terrain's sea level, as CoastlineRenderer
const _xyz = [0, 0, 0]; // lonLatToSphere scratch
// The globe's tiles' lines kept made (a tile drawn again costs nothing): about the tiles of a few views
const SPHERE_GEOMS = 800;

export class CoastlineTileRenderer {
    /**
     * @param {THREE.Object3D} scene - Holds the line groups
     * @param {{tileDir?: string, globeClip?: Object}} [options] - tileDir: tile folder under the data root;
     *   globeClip: GlobeBoxClip, on the globe only what lies inside its box is drawn
     */
    constructor(scene, { tileDir = TILE_DIR, globeClip = null } = {}) {
        this.scene = scene;
        this.tileDir = tileDir;
        this.globeClip = globeClip;
        this.globeBox = null; // the globe's data viewport box (setGlobeBox), null: the whole globe

        // Planar group
        this.groupPlanar = new THREE.Group();
        this.groupPlanar.name = 'coastlines-hd-planar';
        this.scene.add(this.groupPlanar);

        // Spherical group
        this.groupSpherical = new THREE.Group();
        this.groupSpherical.name = 'coastlines-hd-spherical';
        this.groupSpherical.visible = false;
        this.scene.add(this.groupSpherical);

        this.visible = false;
        this.projection = 'planar';
        this.opacity = 0.9;
        this.color = 0xffffff;
        this.planarYOffset = LEGACY_PLANAR_Y.coast;
        this.camera = null;

        // Viewport state
        this.viewport = { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 };
        this.meshScale = { x: 1, z: 1 };

        // Tile cache: "z/x/y" -> { lines: [...], fetching: bool }
        this._tileCache = new Map();
        this._loadedTileKeys = new Set(); // tiles currently rendered
        this._index = null; // promise of the tiles that exist (_tileIndex), read once
        this._currentZoom = 0;
        // The globe: where the terrain draws each level (setGroundParts; null: one level for the box), the tiles
        // that cover the world for it (coastCover), each shown tile its own line set, made once (coastTiles.js)
        this._groundParts = null;
        this._globePlan = null;
        this._sphereMeshes = new Map(); // key -> LineSegments drawn
        this._sphereGeoms = new Map(); // key -> BufferGeometry, oldest first (SPHERE_GEOMS)
        this._planarMaterial = null;
        this._sphericalMaterial = null;
        this._disposables = [];

        // Debounce viewport updates
        this._updateTimer = null;
        // The plane's lines: the view they are baked in, and the view's edges cutting them while it runs ahead
        this._built = null;
        this._planarClip = [
            new THREE.Plane(new THREE.Vector3(1, 0, 0), 1),
            new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), 1),
            new THREE.Plane(new THREE.Vector3(0, 0, -1), 1),
        ];

        log.info('CoastlineTileRenderer created');
    }

    // ====================================================================
    // VIEWPORT & RENDERING
    // ====================================================================

    setViewport(lonMin, lonMax, latMin, latMax) {
        this.viewport = { lonMin, lonMax, latMin, latMax };
        this._placePlanar();
        this._throttledLoad();
    }

    /**
     * Throttle tile loading: fire immediately if ≥100ms since last load,
     * otherwise schedule a trailing call. Pure debounce starved during
     * continuous per-frame panning (timer reset every 16ms, never fired).
     * @private
     */
    _throttledLoad() {
        const now = performance.now();
        if (!this._lastTileLoadTime || now - this._lastTileLoadTime >= 100) {
            this._lastTileLoadTime = now;
            clearTimeout(this._updateTimer);
            this._loadVisibleTiles();
        } else {
            clearTimeout(this._updateTimer);
            this._updateTimer = setTimeout(() => {
                this._lastTileLoadTime = performance.now();
                this._loadVisibleTiles();
            }, 100);
        }
    }

    setMeshScale(x, z) {
        this.meshScale = { x, z };
        this._placePlanar();
    }

    /**
     * The view as the plane draws it: its sides in world units (its longer one the mesh's), the units a degree, its
     * centre
     * @returns {{scaleX: number, scaleZ: number, k: number, lon: number, lat: number}|null}
     */
    _planarFit(vp = this.viewport) {
        if (!vp || !this.meshScale) return null;
        const lonRange = vp.lonMax - vp.lonMin;
        const latRange = vp.latMax - vp.latMin;
        if (!(lonRange > 0 && latRange > 0)) return null;
        const geoAspect = lonRange / latRange;
        let scaleX;
        let scaleZ;
        if (geoAspect > this.meshScale.x / this.meshScale.z) {
            scaleX = this.meshScale.x;
            scaleZ = scaleX / geoAspect;
        } else {
            scaleZ = this.meshScale.z;
            scaleX = scaleZ * geoAspect;
        }
        return {
            scaleX,
            scaleZ,
            k: scaleX / lonRange,
            lon: (vp.lonMin + vp.lonMax) / 2,
            lat: (vp.latMin + vp.latMax) / 2,
        };
    }

    /**
     * The plane's lines, baked in the view of their last rebuild, carried to the view now (Kaveh 2026-11-27: "when
     * dragging the inside the data viewport, the coastline is drifting a bit, before eventually joining the expected
     * position": a rebuild comes at most every 100 ms and the lines stood where they were baked): the group scaled and
     * shifted so each place's baked point lands where the view draws it now (a pan, a zoom), cut at the view's edges
     * until the next rebuild trims them
     */
    _placePlanar() {
        const built = this._built;
        const now = this._planarFit();
        if (!built || !now) return;
        const s = now.k / built.k;
        this.groupPlanar.scale.set(s, 1, s);
        this.groupPlanar.position.x = (built.lon - now.lon) * now.k;
        this.groupPlanar.position.z = (now.lat - built.lat) * now.k;
        const [west, east, north, south] = this._planarClip;
        west.constant = now.scaleX / 2;
        east.constant = now.scaleX / 2;
        north.constant = now.scaleZ / 2;
        south.constant = now.scaleZ / 2;
    }

    setPlanarYOffset(offset) {
        this.planarYOffset = offset;
        this.groupPlanar.position.y = offset;
    }

    setProjection(mode) {
        this.projection = mode;
        this._updateVisibility();
        if (this.visible) this._loadVisibleTiles();
    }

    setCamera(camera) {
        this.camera = camera;
    }

    /**
     * Where the terrain draws each level on the globe (Kaveh 2026-11-26, coastline detail by distance): each area's
     * tiles at its level, finer near the camera.
     * @param {(() => ({level: number, w: number, e: number, s: number, n: number}[]|null))|null} fn - The terrain's
     *   Quadtree's drawn parts (GlobeQuadtree drawnParts), null where it draws none (one level for the box)
     */
    setGroundParts(fn) {
        this._groundParts = fn;
    }

    /** The terrain drew other levels (its 'nodes', 'tiles'): the globe's tiles chosen again */
    groundChanged() {
        if (this.visible && this.projection === 'spherical') this._throttledLoad();
    }

    setVisible(visible) {
        this.visible = visible;
        this._updateVisibility();
        if (visible) this._loadVisibleTiles();
    }

    _updateVisibility() {
        this.groupPlanar.visible = this.visible && this.projection === 'planar';
        this.groupSpherical.visible = this.visible && this.projection === 'spherical';
    }

    setOpacity(opacity) {
        this.opacity = opacity;
        if (this._planarMaterial) this._planarMaterial.opacity = opacity;
        if (this._sphericalMaterial) this._sphericalMaterial.uniforms.baseOpacity.value = opacity;
    }

    setColor(color) {
        this.color = color;
        if (this._planarMaterial) this._planarMaterial.color.set(color);
        if (this._sphericalMaterial) this._sphericalMaterial.uniforms.color.value.set(color);
    }

    // ====================================================================
    // TILE LOADING
    // ====================================================================

    _loadVisibleTiles() {
        if (!this.visible) return;

        let z;
        let neededKeys;
        if (this.projection === 'spherical') {
            this._loadGlobe();
            return;
        } else {
            const { lonMin, lonMax, latMin, latMax } = this.viewport;
            const lonRange = lonMax - lonMin;
            // Skip HD tiles for very wide viewports (z0-z2 tiles are 30-60MB
            // each). z3 tiles (32 tiles, ~52MB total binary) are fine — the
            // cutoff only blocks the oversized z0-z2 range.
            if (lonRange > 360) {
                this._clearRendered();
                return;
            }
            z = Math.max(3, zoomForViewport(lonRange));
            const nx = 2 ** z;
            const ny = 2 ** (z - 1);
            neededKeys = tileKeys(
                z,
                [
                    [
                        Math.max(0, Math.floor(((lonMin + 180) / 360) * nx)),
                        Math.min(nx - 1, Math.floor(((lonMax + 180) / 360) * nx)),
                    ],
                ],
                Math.max(0, Math.floor(((90 - latMax) / 180) * ny)),
                Math.min(ny - 1, Math.floor(((90 - latMin) / 180) * ny))
            );
        }
        this._currentZoom = z;

        // Remove tiles that are no longer needed
        for (const key of this._loadedTileKeys) {
            if (!neededKeys.has(key)) {
                this._loadedTileKeys.delete(key);
            }
        }

        // Fetch missing tiles
        for (const key of neededKeys) {
            if (this._tileCache.has(key)) {
                // Already cached — just make sure it's rendered
                if (!this._loadedTileKeys.has(key)) {
                    this._loadedTileKeys.add(key);
                }
            } else {
                this._fetchTile(key);
            }
        }

        // Rebuild geometry from all loaded tiles
        this._rebuildGeometry();
    }

    /**
     * The globe's tiles without the terrain's drawn parts (no Quadtree): those under its data viewport box at the
     * level the plane takes for a view that wide (the whole globe: z3, 32 tiles), its lines cut at the box's edges
     * by the layer's GlobeBoxClip (Kaveh 2026-11-16, "Inside the box only").
     * @private
     * @returns {{z: number, keys: Set<string>}}
     */
    _globeTiles() {
        const box = this.globeBox ?? { west: -180, east: 180, south: -90, north: 90 };
        const everyLon = box.west <= -180 && box.east >= 180;
        const width = everyLon ? 360 : box.east - box.west + (box.west > box.east ? 360 : 0);
        // A polar cap (every longitude, part of the latitudes): sized by its height, drawn 2:1 as the plane's world
        const height = box.north - box.south;
        const z = Math.max(3, zoomForViewport(everyLon && height < 180 ? 2 * height : width));
        const nx = 2 ** z;
        const ny = 2 ** (z - 1);
        const column = (lon) => Math.min(nx - 1, Math.max(0, Math.floor(((lon + 180) / 360) * nx)));
        let columns;
        if (everyLon) columns = [[0, nx - 1]];
        else if (box.west <= box.east) columns = [[column(box.west), column(box.east)]];
        else
            columns = [
                [column(box.west), nx - 1],
                [0, column(box.east)],
            ]; // across 180°
        const rows = (lat) => Math.min(ny - 1, Math.max(0, Math.floor(((90 - lat) / 180) * ny)));
        return { z, keys: tileKeys(z, columns, rows(box.north), rows(box.south)) };
    }

    /**
     * The globe's data viewport box: the tiles under it are drawn (GlobeViewport.box).
     * @param {{west: number, east: number, south: number, north: number}|null} box - Degrees; null: the whole globe
     */
    setGlobeBox(box) {
        this.globeBox = box ?? null;
        if (this.projection === 'spherical') this._throttledLoad();
    }

    /**
     * The tiles that exist, from the folder's index.json (read once).
     * @private
     * @returns {Promise<Set<string>|null>} Their "z/x/y" keys; null without an
     *   index (every tile in view is asked for)
     */
    _tileIndex() {
        this._index ??= fetch(dataUrl(`${this.tileDir}/index.json`))
            .then((res) => (res.ok ? res.json() : null))
            .then((file) => {
                if (file?.format !== INDEX_FORMAT) return null;
                const keys = new Set();
                for (const [z, columns] of Object.entries(file.tiles)) {
                    for (const [x, ys] of Object.entries(columns)) for (const y of ys) keys.add(`${z}/${x}/${y}`);
                }
                return keys;
            })
            .catch(() => null);
        return this._index;
    }

    async _fetchTile(key) {
        if (this._tileCache.has(key)) return;

        // Mark as fetching (prevent duplicate requests)
        this._tileCache.set(key, { lines: null, fetching: true });

        try {
            // A tile the index does not list: no coastline in that square, nothing to ask for
            const index = await this._tileIndex();
            if (index && !index.has(key)) {
                this._tileCache.set(key, { lines: [], fetching: false });
                this._loadedTileKeys.add(key);
                return;
            }

            // Try binary tile first (faster: no JSON.parse overhead)
            let lines;
            const binResp = await fetch(dataUrl(`${this.tileDir}/${key}.bin`));
            if (binResp.ok) {
                lines = this._parseBinaryTile(await binResp.arrayBuffer());
            } else {
                // Fall back to JSON tile
                const jsonResp = await fetch(dataUrl(`${this.tileDir}/${key}.json`));
                if (jsonResp.ok) {
                    lines = await jsonResp.json();
                }
            }

            // LOD fallback: if tile is missing, try the parent zoom tile
            // and clip its data to this child tile's geographic bounds.
            // Covers gaps in the tile pyramid without re-generation.
            if (!lines) {
                lines = await this._fetchParentFallback(key);
            }
            if (this._disposed) return;

            this._tileCache.set(key, { lines: lines || [], fetching: false });
            this._loadedTileKeys.add(key);
            const wanted =
                this.projection === 'spherical'
                    ? !!this._globePlan?.cover.has(key)
                    : key.startsWith(`${this._currentZoom}/`);
            if (wanted) {
                // Batch multiple tile arrivals into one rebuild (50ms window).
                // At z3 full globe, 32 tiles arrive over ~200ms — without this,
                // each triggers a full 6.7M-vertex rebuild (32× wasted work).
                clearTimeout(this._tileRebuildTimer);
                this._tileRebuildTimer = setTimeout(() => this._rebuildGeometry(), 50);
            }
        } catch (err) {
            log.warn(`Failed to fetch tile ${key}:`, err.message);
            this._tileCache.set(key, { lines: [], fetching: false });
        }
    }

    /**
     * Fetch the parent tile (zoom-1) and clip its lines to the child tile's
     * geographic bounds. Used as LOD fallback when a tile is missing.
     * @private
     */
    async _fetchParentFallback(key) {
        const parts = key.split('/');
        const z = parseInt(parts[0], 10);
        const tx = parseInt(parts[1], 10);
        const ty = parseInt(parts[2], 10);
        if (z <= 0) return null;

        const pz = z - 1;
        const px = Math.floor(tx / 2);
        const py = Math.floor(ty / 2);
        const parentKey = `${pz}/${px}/${py}`;
        const index = await this._tileIndex();
        if (index && !index.has(parentKey)) return null;

        // Get parent lines (cache or fetch)
        let parentLines;
        const cached = this._tileCache.get(parentKey);
        if (cached && cached.lines) {
            parentLines = cached.lines;
        } else {
            const binResp = await fetch(dataUrl(`${this.tileDir}/${parentKey}.bin`));
            if (binResp.ok) {
                parentLines = this._parseBinaryTile(await binResp.arrayBuffer());
            } else {
                const jsonResp = await fetch(dataUrl(`${this.tileDir}/${parentKey}.json`));
                if (jsonResp.ok) parentLines = await jsonResp.json();
            }
        }
        if (!parentLines || parentLines.length === 0) return null;

        // Child tile geographic bounds
        const nx = 2 ** z;
        const ny = 2 ** (z - 1);
        const cLonMin = (tx / nx) * 360 - 180;
        const cLonMax = ((tx + 1) / nx) * 360 - 180;
        const cLatMax = 90 - (ty / ny) * 180;
        const cLatMin = 90 - ((ty + 1) / ny) * 180;

        // Clip parent lines to child bounds
        const filtered = [];
        for (const line of parentLines) {
            const clipped = line.filter(
                ([lon, lat]) => lon >= cLonMin && lon <= cLonMax && lat >= cLatMin && lat <= cLatMax
            );
            if (clipped.length >= 2) filtered.push(clipped);
        }
        return filtered.length > 0 ? filtered : null;
    }

    /**
     * Parse a binary coastline tile into the same lines format as JSON.
     * Layout: uint32 numLinestrings, uint32[N] pointCounts, float32[] coords
     * @private
     */
    _parseBinaryTile(buffer) {
        const dv = new DataView(buffer);
        const numLines = dv.getUint32(0, true);
        if (numLines === 0) return [];

        const headerEnd = 4 + numLines * 4;
        const coords = new Float32Array(buffer, headerEnd);
        const lines = new Array(numLines);
        let ci = 0;

        for (let i = 0; i < numLines; i++) {
            const count = dv.getUint32(4 + i * 4, true);
            const line = new Array(count);
            for (let j = 0; j < count; j++) {
                line[j] = [coords[ci], coords[ci + 1]];
                ci += 2;
            }
            lines[i] = line;
        }
        return lines;
    }

    // ====================================================================
    // GEOMETRY
    // ====================================================================

    _rebuildGeometry() {
        // The globe: its tiles each their own lines, shown or taken off (no rebuild of the others)
        if (this.projection === 'spherical') {
            this._showGlobe();
            return;
        }
        // Skip rebuild if tile set + viewport haven't changed since last build.
        // Prevents redundant 6.7M-vertex rebuilds during rapid setViewport calls.
        const zoom = this._currentZoom;
        const vp = this.viewport;
        const tiles = [];
        for (const key of this._loadedTileKeys) {
            if (!key.startsWith(`${zoom}/`)) continue;
            const c = this._tileCache.get(key);
            if (c && c.lines && !c.fetching) tiles.push(key);
        }
        // The plane's lines are baked in its view
        const where = `${vp.lonMin}|${vp.lonMax}|${vp.latMin}|${vp.latMax}`;
        const buildKey = `${zoom}|${tiles.sort().join(',')}|${where}`;
        if (buildKey === this._lastBuildKey) return;
        this._lastBuildKey = buildKey;

        this._clearRendered();
        // The view the vertices are baked in: the group carries them to the view as it moves (_placePlanar)
        this._built = this._planarFit();
        this.groupPlanar.scale.set(1, 1, 1);
        this.groupPlanar.position.x = 0;
        this.groupPlanar.position.z = 0;
        if (!this.visible) return;

        this._rebuildPlanar();
    }

    _rebuildPlanar() {
        if (!this._planarMaterial) {
            this._planarMaterial = new THREE.LineBasicMaterial({
                color: this.color,
                transparent: true,
                opacity: this.opacity,
                depthTest: false,
                depthWrite: false,
                // The view's edges while a moved view runs ahead of the lines baked (_placePlanar)
                clippingPlanes: this._planarClip,
            });
        }

        const { lonMin, lonMax, latMin, latMax } = this.viewport;
        const lonRange = lonMax - lonMin;
        const latRange = latMax - latMin;
        const fit = this._planarFit();
        if (!fit) return;
        const { scaleX, scaleZ } = fit;

        const epsilon = 0.001;
        const zoom = this._currentZoom;

        // Merged LineSegments: collect all segment vertex pairs into one flat array.
        // Each consecutive inside-viewport pair becomes 2 vertices (6 floats).
        // This reduces draw calls from O(linestrings) to exactly 1.
        const verts = [];

        for (const key of this._loadedTileKeys) {
            if (!key.startsWith(`${zoom}/`)) continue;
            const cached = this._tileCache.get(key);
            if (!cached || !cached.lines || cached.fetching) continue;

            for (const lineString of cached.lines) {
                let prevX,
                    prevZ,
                    prevInside = false;

                for (const [lon, lat] of lineString) {
                    const normX = (lon - lonMin) / lonRange;
                    const normY = (latMax - lat) / latRange;
                    const inside =
                        normX >= -epsilon && normX <= 1 + epsilon && normY >= -epsilon && normY <= 1 + epsilon;

                    if (inside) {
                        const x = (normX - 0.5) * scaleX;
                        const z = (normY - 0.5) * scaleZ;

                        if (prevInside) {
                            verts.push(prevX, 0, prevZ, x, 0, z);
                        }
                        prevX = x;
                        prevZ = z;
                    }
                    prevInside = inside;
                }
            }
        }

        if (verts.length > 0) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
            const mesh = new THREE.LineSegments(geom, this._planarMaterial);
            mesh.frustumCulled = false;
            this.groupPlanar.add(mesh);
        }

        this.groupPlanar.position.y = this.planarYOffset;
        const segCount = verts.length / 6;
        if (segCount > 0) log.info(`HD planar: ${segCount} segments, 1 draw call (z${zoom})`);
    }

    /** The globe's lines' material, made once (cut at the globe's box by the layer's GlobeBoxClip) */
    _sphericalMat() {
        if (!this._sphericalMaterial) {
            // Note: cameraPosition is NOT declared as a custom uniform — Three.js
            // auto-injects it as a built-in and updates it every frame. The previous
            // version snapshotted it once at construction time (bug).
            this._sphericalMaterial = new THREE.ShaderMaterial({
                uniforms: {
                    color: { value: new THREE.Color(this.color) },
                    baseOpacity: { value: this.opacity },
                },
                vertexShader: `
                    varying vec3 vPosition;
                    varying vec3 vViewDirection;
                    void main() {
                        vPosition = position;
                        vec4 wp = modelMatrix * vec4(position, 1.0);
                        vViewDirection = normalize(cameraPosition - wp.xyz);
                        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                    }
                `,
                fragmentShader: `
                    uniform vec3 color;
                    uniform float baseOpacity;
                    varying vec3 vPosition;
                    varying vec3 vViewDirection;
                    void main() {
                        vec3 normal = normalize(vPosition);
                        float facing = dot(normal, vViewDirection);
                        float opacity = mix(0.05, baseOpacity, smoothstep(-1.0, 0.5, facing));
                        gl_FragColor = vec4(color, opacity);
                    }
                `,
                transparent: true,
                depthTest: false,
                depthWrite: false,
            });
            // Only inside the globe's data viewport box (the layer's cut)
            this.globeClip?.patch(this._sphericalMaterial);
        }
        return this._sphericalMaterial;
    }

    /**
     * The globe's tiles (Kaveh 2026-11-26, coastline detail by distance): each area at the level the terrain draws
     * there (its drawn parts), else the box's one level; the tiles covering the world for it, none inside another,
     * those meeting the box asked for, then shown as they come (coastTiles.js).
     * @private
     */
    _loadGlobe() {
        const parts = this._groundParts?.() ?? null;
        const needed = parts?.length ? neededCoastTiles(parts) : this._globeTiles().keys;
        const plan = coastCover(needed);
        let finest = 0;
        for (const key of plan.cover) {
            if (!coastTileInBox(key, this.globeBox)) continue;
            finest = Math.max(finest, parseCoastKey(key).z);
            if (!this._tileCache.has(key)) this._fetchTile(key);
        }
        this._globePlan = plan;
        this._currentZoom = finest;
        this._showGlobe();
    }

    /**
     * Show the globe's tiles that have come (coastShown: a split tile whole until its children have come), each its
     * own line set; the others taken off (their lines kept made: SPHERE_GEOMS).
     * @private
     */
    _showGlobe() {
        if (!this._globePlan || this.projection !== 'spherical') return;
        // A tile outside the box asks for nothing: as if come, drawing nothing
        const ready = (key) => {
            if (!coastTileInBox(key, this.globeBox)) return true;
            const c = this._tileCache.get(key);
            return !!c && !c.fetching && !!c.lines;
        };
        const shown = coastShown(this._globePlan, ready);
        for (const [key, mesh] of this._sphereMeshes) {
            if (shown.has(key)) continue;
            this.groupSpherical.remove(mesh);
            this._sphereMeshes.delete(key);
        }
        if (!this.visible) return;
        for (const key of shown) {
            if (this._sphereMeshes.has(key)) continue;
            const geom = this._sphereGeom(key);
            if (!geom) continue;
            const mesh = new THREE.LineSegments(geom, this._sphericalMat());
            mesh.name = key;
            this.groupSpherical.add(mesh);
            this._sphereMeshes.set(key, mesh);
        }
    }

    /**
     * A tile's lines on the globe (at its sea level: SPHERE_RADIUS), made once and kept (the oldest not drawn let go
     * past SPHERE_GEOMS).
     * @private
     * @returns {THREE.BufferGeometry|null} Null for a tile without lines
     */
    _sphereGeom(key) {
        let geom = this._sphereGeoms.get(key);
        if (geom) {
            this._sphereGeoms.delete(key);
            this._sphereGeoms.set(key, geom);
            return geom;
        }
        const lines = this._tileCache.get(key)?.lines;
        if (!lines?.length) return null;
        let segments = 0;
        for (const ls of lines) if (ls.length >= 2) segments += ls.length - 1;
        if (segments === 0) return null;
        const positions = new Float32Array(segments * 6);
        let o = 0;
        for (const ls of lines) {
            if (ls.length < 2) continue;
            let px, py, pz;
            for (let i = 0; i < ls.length; i++) {
                lonLatToSphere(ls[i][0], ls[i][1], SPHERE_RADIUS, _xyz);
                if (i > 0) {
                    positions[o++] = px;
                    positions[o++] = py;
                    positions[o++] = pz;
                    positions[o++] = _xyz[0];
                    positions[o++] = _xyz[1];
                    positions[o++] = _xyz[2];
                }
                px = _xyz[0];
                py = _xyz[1];
                pz = _xyz[2];
            }
        }
        geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geom.computeBoundingSphere();
        this._sphereGeoms.set(key, geom);
        // The oldest not drawn let go
        for (const [k, g] of this._sphereGeoms) {
            if (this._sphereGeoms.size <= SPHERE_GEOMS) break;
            if (this._sphereMeshes.has(k)) continue;
            g.dispose();
            this._sphereGeoms.delete(k);
        }
        return geom;
    }

    // ====================================================================
    // TIER 4: IDLE PREFETCH
    // ====================================================================

    /**
     * Prefetch tiles surrounding the viewport so the next pan/zoom
     * finds them already cached.
     *
     * @param {number} [dx=0] — pan direction bias (-1 left, +1 right)
     * @param {number} [dy=0] — pan direction bias (-1 up, +1 down)
     *
     * Base padding ±25% in every direction. When a pan direction is
     * supplied, doubles the padding on that side (50%) for look-ahead.
     */
    prefetchSurrounding(dx = 0, dy = 0) {
        if (!this.visible || this.projection !== 'planar') return;

        const { lonMin, lonMax, latMin, latMax } = this.viewport;
        const lonRange = lonMax - lonMin;
        const latRange = latMax - latMin;
        const base = 0.25;

        // Directional bias: 50% look-ahead in travel direction, 25% behind
        const padW = base * (dx < 0 ? 2 : 1);
        const padE = base * (dx > 0 ? 2 : 1);
        const padN = base * (dy < 0 ? 2 : 1);
        const padS = base * (dy > 0 ? 2 : 1);

        const eLonMin = lonMin - lonRange * padW;
        const eLonMax = lonMax + lonRange * padE;
        const eLatMin = latMin - latRange * padS;
        const eLatMax = latMax + latRange * padN;

        const eLonRange = eLonMax - eLonMin;
        if (eLonRange > 360) return;

        const z = Math.max(3, zoomForViewport(eLonRange));
        const nx = 2 ** z;
        const ny = 2 ** (z - 1);

        const txMin = Math.max(0, Math.floor(((eLonMin + 180) / 360) * nx));
        const txMax = Math.min(nx - 1, Math.floor(((eLonMax + 180) / 360) * nx));
        const tyMin = Math.max(0, Math.floor(((90 - eLatMax) / 180) * ny));
        const tyMax = Math.min(ny - 1, Math.floor(((90 - eLatMin) / 180) * ny));

        let prefetched = 0;
        for (let tx = txMin; tx <= txMax; tx++) {
            for (let ty = tyMin; ty <= tyMax; ty++) {
                const key = `${z}/${tx}/${ty}`;
                if (!this._tileCache.has(key)) {
                    this._fetchTile(key);
                    prefetched++;
                }
            }
        }
        if (prefetched > 0) log.info(`Prefetched ${prefetched} surrounding HD tiles`);
    }

    /** The plane's lines taken off and let go */
    _clearRendered() {
        const grp = this.groupPlanar;
        while (grp.children.length > 0) {
            const child = grp.children[0];
            child.geometry?.dispose();
            grp.remove(child);
        }
    }

    /** The globe's tiles taken off (their lines kept made, unless `release`) */
    _clearGlobe(release = false) {
        for (const mesh of this._sphereMeshes.values()) this.groupSpherical.remove(mesh);
        this._sphereMeshes.clear();
        if (!release) return;
        for (const geom of this._sphereGeoms.values()) geom.dispose();
        this._sphereGeoms.clear();
    }

    // ====================================================================
    // CLEANUP
    // ====================================================================

    dispose() {
        // Tiles still on their way are dropped when they arrive
        this._disposed = true;
        clearTimeout(this._tileRebuildTimer);
        this._clearRendered();
        this._clearGlobe(true);
        if (this._planarMaterial) {
            this._planarMaterial.dispose();
            this._planarMaterial = null;
        }
        if (this._sphericalMaterial) {
            this._sphericalMaterial.dispose();
            this._sphericalMaterial = null;
        }
        this._tileCache.clear();
        this._loadedTileKeys.clear();
        if (this.groupPlanar.parent) this.groupPlanar.parent.remove(this.groupPlanar);
        if (this.groupSpherical.parent) this.groupSpherical.parent.remove(this.groupSpherical);
        clearTimeout(this._updateTimer);
        log.info('CoastlineTileRenderer disposed');
    }
}

export default CoastlineTileRenderer;
