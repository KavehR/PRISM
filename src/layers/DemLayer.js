/**
 * DemLayer.js - Layer of a tiled DEM dataset: the pyramid described by the
 * JSON at dataSource.metadataPath (its `pyramid` block: z/x/y tile folder,
 * levels, formats, alignment, unit; demPyramid.js), drawn by a
 * DEMTileRenderer on the host's shared DEM engine (one worker pool, tile
 * cache and GPU atlas for every DEM).
 * Planar: the tiles under the view at the zoom that covers it, cut to the
 * view, heights on the shared vertical rule (metres × WORLD_Y_PER_METER ×
 * surface or depth exaggeration). Globe: the same engine over what the camera
 * sees inside the globe's data viewport box, with a margin (Kaveh 2026-11-18,
 * "Globe Detail by Distance": setGlobeView, setGlobeBox; before, the whole
 * box: 2026-11-15, "A: patch over the box"), so its level and mesh follow the
 * camera's distance, its mesh's points placed on the sphere by its atlas
 * shader; without the GPU
 * atlas one whole-world texture, the pyramid's data on its own latitudes.
 * Under the Acceleration Structure "Quadtree" (the globe's default, the
 * plane's by its row: each projection its own) the pyramid's own tiles, each
 * at the level its distance from the camera needs (GlobeQuadtree.js), on the
 * sphere or laid flat on the plane (Kaveh 2026-11-20, phase 5).
 * DEMs draw before every other layer (the scene clears depth after them),
 * so the Outliner order leaves them where they are. A DEM of metres may hold
 * the reference-terrain role (host.terrain, Terrain.js).
 */
import * as THREE from 'three';
import { DEMTileRenderer } from '../rendering/renderers/DEMTileRenderer.js';
import { DEMEngine } from '../rendering/renderers/DEMEngine.js';
import { planePlace } from '../rendering/renderers/GlobeQuadtree.js';
import {
    DATA_EXTENTS,
    STACK_OFFSET_M,
    WORLD_SIZE,
    WORLD_Y_PER_METER,
    metersToWorldY,
} from '../utils/CoordinateTransforms.js';
import { dataUrl } from '../utils/appUrls.js';
import { demPyramid } from '../utils/demPyramid.js';
import { demValueAt } from '../utils/DemSample.js';
import { createLogger } from '../utils/Logger.js';
import { datasetOpacity } from './common.js';
import { inGlobeBox } from './grownGlobe.js';
import { boxAround, boxMiddle, boxSpan, cutBox, growBox, holdsBox, lonWidth, sameBox } from '../app/GlobeVisible.js';

const log = createLogger('DemLayer');

const RENDER_THROTTLE_MS = 500; // tiles re-render at most this often while the view moves
// The globe's Quadtree commits at every camera move that changes its nodes, and as its tiles stream in (Kaveh
// 2026-11-21, phase 4): the layers placed on the ground (each re-places every point: C6's outlines 0.9 s) hear its
// 'tiles' once its commits rest this long; with the camera still, new heights at least every QUADTREE_TILES_MS
// while they keep coming
export const QUADTREE_REST_MS = 300;
export const QUADTREE_TILES_MS = 1000;

/**
 * How long the layers placed on the globe's Quadtree wait, from a commit, to hear its 'tiles' (Kaveh 2026-11-21,
 * phase 4): until its commits rest QUADTREE_REST_MS; with the camera still, new heights waiting since `heightsSince`
 * at most QUADTREE_TILES_MS since then
 * @param {number} now - ms (performance.now)
 * @param {number} movedAt - When the camera last moved
 * @param {number|null} heightsSince - Since when new heights wait (null: none)
 * @returns {number} ms
 */
export function quadtreeGroundWait(now, movedAt, heightsSince) {
    const still = !(now - movedAt < QUADTREE_REST_MS);
    const last = still && heightsSince != null ? heightsSince + QUADTREE_TILES_MS - now : Infinity;
    return Math.max(0, Math.min(QUADTREE_REST_MS, last));
}

// The globe's patch (Kaveh 2026-11-18, "Globe Detail by Distance": A, "Margin around the box"): what the camera sees
// inside the data viewport box, grown by this much of its size on every side (at least PATCH_MIN_PAD degrees, never
// past the one window its level draws); a new box only when what is seen leaves it, once a box PATCH_SHRINK of its
// size would do, or when its level changes
const PATCH_MARGIN = 0.2;
const PATCH_MIN_PAD = 0.05;
const PATCH_SHRINK = 0.7;
// Auto (follow viewport) never draws a coarser level, even fully zoomed out (Kaveh 2026-11-13: was 3)
export const AUTO_MIN_LEVEL = 5;
/**
 * The globe's Auto levels (Kaveh 2026-11-18: "shift the default baseline to L6 ... all next layers depending the
 * camera distance ... +1 ... further ... 5, 4 and 3, and stay baselined to 3 at the furthest", then "switch to 7, 8
 * and 9 sooner to always keep the planet ideally crisped"; 2026-11-19: "Transpose again the whole Auto Data
 * Resolution levels ... the default baseline set now to 7 ... switch to 6, only when the whole earth is entirely
 * visible and small enough to have its size occupy only half of 3D render viewport"): past the baseline, the finer
 * of `shift` levels above the plane's rule for the box the patch draws and, with `crisp`, the level whose samples are
 * no larger than 1 / `samplesPerPixel` screen pixel on the ground under the camera; else `baseline` while the globe's
 * diameter on screen is more than `baselineSize` of the 3-D view's height (the switch's Front pose: 0.57), a level
 * less from there and each time it halves again, never below `floor`. The plane keeps AUTO_MIN_LEVEL. Read on each
 * choice (tests and measures may set it).
 */
export const GLOBE_LEVELS = {
    crisp: true,
    samplesPerPixel: 2,
    shift: 2,
    baseline: 7,
    baselineSize: 0.5,
    floor: 3,
};
/**
 * The globe's Acceleration Structures (Kaveh 2026-11-20, Visualization Controls › Projection › Acceleration Structure):
 * the Visible Patch (one level over what the camera sees, the plane's engine) and the Quadtree (GEBCO's own tiles, each
 * at the level its distance needs: GlobeQuadtree.js). One choice for every DEM, kept by the shared engine; not saved.
 */
export const GLOBE_STRUCTURES = Object.freeze([
    { value: 'patch', label: 'Visible Patch' },
    { value: 'quadtree', label: 'Quadtree' },
]);
/**
 * The structure every load starts with: the Quadtree from its phase 4, once his Firefox look passed (Kaveh 2026-11-20,
 * [1/3]; 2026-11-21); the Visible Patch before
 */
export const DEFAULT_GLOBE_STRUCTURE = 'quadtree';
/**
 * The plane's (Kaveh 2026-11-20, phase 5, "Quadtree on the plane too": the row acts on both projections, each its
 * own): the Quadtree too (Kaveh 2026-11-22, the plane's default after his Firefox look); its one-level window (the
 * Visible Patch) by the row
 */
export const DEFAULT_PLANE_STRUCTURE = 'quadtree';
// A centre shift under about one viewport grid cell is zoom rounding, not a pan (H04 grid)
const CELL_LON = (DATA_EXTENTS.lonMax - DATA_EXTENTS.lonMin) / WORLD_SIZE.x;
const CELL_LAT = (DATA_EXTENTS.latMax - DATA_EXTENTS.latMin) / WORLD_SIZE.y;

/** Shading controls → renderer setters (DEMTileRenderer). */
const SHADING = {
    shadingModel: 'setShadingModel',
    ambient: 'setAmbient',
    diffuseIntensity: 'setDiffuseIntensity',
    specularIntensity: 'setSpecularIntensity',
    specularColor: 'setSpecularColor',
    shininess: 'setShininess',
    glossiness: 'setGlossiness',
    fresnelBoost: 'setFresnelBoost',
    roughness: 'setRoughness',
    anisotropy: 'setAnisotropy',
    anisoRotation: 'setAnisoRotation',
    aoIntensity: 'setAoIntensity',
    lightAzimuth: 'setLightAzimuth',
    lightElevation: 'setLightElevation',
};

// Engines of hosts that bring none (tests): one per scene
const engines = new WeakMap();

const METRES = new Set(['m', 'metre', 'metres', 'meter', 'meters']);

/** @returns {boolean} Whether a unit is metres */
function inMetres(unit) {
    const name = String(unit ?? '');
    return METRES.has(name.trim().toLowerCase());
}

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `dems`: the shared DEMEngine (else one
 *   per scene); `terrain`: told when the pyramid is read and after each tile commit
 */
export function createDemLayer(dataset, host) {
    return new DemLayer(dataset, host);
}

/** @returns {Object[]} The DEM layers among the app's layers, in creation order */
export function demLayers(app) {
    return app?.layers ? [...app.layers.values()].filter((l) => l instanceof DemLayer) : [];
}

/**
 * Degrees a DEM's plane covers as drawn: its size and zoom at its last commit
 * (a new plane size, like a new level, shows when its tiles land: sized from
 * the new size at once, the mesh showed the old wider window half-size for a
 * few frames, Kaveh 2026-11-14). The pyramid's width fills the mosaic
 * (DEMTileRenderer.centerOnLatLon), so one mosaic pixel spans the pyramid's
 * own longitude and latitude extents over that width.
 * @param {Object} dem - DEMTileRenderer with metadata
 * @returns {{lon: number, lat: number}}
 */
export function demCoverage(dem) {
    const m = dem.metadata;
    const size = dem._renderedPlaneSize ?? dem.planeSize;
    const perPx = size / (dem.tileSize * Math.pow(2, dem._renderedZoom ?? dem.zoom));
    return { lon: perPx * (m.maxX - m.minX), lat: perPx * (m.maxY - m.minY) * (m.width / m.height) };
}

/** @returns {Object|null} The first DEM layer created, without building a list */
export function firstDemLayer(app) {
    for (const layer of app?.layers?.values() ?? []) if (layer instanceof DemLayer) return layer;
    return null;
}

/** @returns {Object|null} The DEM layer of that dataset */
export function demLayerOf(app, datasetId) {
    const layer = app?.layers?.get(datasetId);
    return layer instanceof DemLayer ? layer : null;
}

/** @returns {Object|null} The DEM the per-DEM rows act on: the selected one, else the terrain, else the first */
export function activeDemLayer(app) {
    return demLayerOf(app, app.projectManager.activeDatasetId) ?? app.layers?.terrain.layer() ?? firstDemLayer(app);
}

/** @returns {'patch'|'quadtree'} The globe's Acceleration Structure now (every DEM's) */
export function globeStructure(app) {
    return app?.demEngine?.globeStructure ?? DEFAULT_GLOBE_STRUCTURE;
}

/** @returns {'patch'|'quadtree'} The plane's Acceleration Structure now (every DEM's) */
export function planeStructure(app) {
    return app?.demEngine?.planeStructure ?? DEFAULT_PLANE_STRUCTURE;
}

/** @returns {'patch'|'quadtree'} A projection's Acceleration Structure now ('planar' | 'spherical') */
export function structureOf(app, mode) {
    return mode === 'spherical' ? globeStructure(app) : planeStructure(app);
}

/**
 * The globe's Acceleration Structure for every DEM (Kaveh 2026-11-20): kept by the shared engine for the DEMs made
 * later, each DEM switched now (on the globe the new one takes over at once).
 * @param {Object} app
 * @param {'patch'|'quadtree'} structure
 */
export function setGlobeStructure(app, structure) {
    const next = structure === 'quadtree' ? 'quadtree' : 'patch';
    const engine = app?.layers?.host?.dems ?? app?.demEngine;
    if (engine) engine.globeStructure = next;
    for (const layer of demLayers(app)) layer.setStructure(next, 'spherical');
    app?.requestRender?.(2);
}

/**
 * The plane's Acceleration Structure for every DEM (Kaveh 2026-11-20, phase 5): as the globe's, its own choice.
 * @param {Object} app
 * @param {'patch'|'quadtree'} structure
 */
export function setPlaneStructure(app, structure) {
    const next = structure === 'quadtree' ? 'quadtree' : 'patch';
    const engine = app?.layers?.host?.dems ?? app?.demEngine;
    if (engine) engine.planeStructure = next;
    for (const layer of demLayers(app)) layer.setStructure(next, 'planar');
    app?.requestRender?.(2);
}

/**
 * A projection's Acceleration Structure for every DEM: the Projection folder's row acts on the projection shown
 * @param {Object} app
 * @param {'patch'|'quadtree'} structure
 * @param {'planar'|'spherical'} mode
 */
export function setStructure(app, structure, mode) {
    if (mode === 'spherical') setGlobeStructure(app, structure);
    else setPlaneStructure(app, structure);
}

function engineOf(host) {
    if (host.dems) return host.dems;
    let engine = engines.get(host.scene);
    if (!engine) {
        engine = new DEMEngine();
        engines.set(host.scene, engine);
    }
    return engine;
}

class DemLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.engine = engineOf(host);
        this.root = new THREE.Group();
        this.root.name = `dem-layer:${dataset.id}`;
        // Shown with its first tiles: a new plane would draw flat until then
        this.root.visible = false;
        host.scene.add(this.root);
        this._visible = false;
        this._mode = host.projection();
        this._view = null;
        this._globeBox = null; // the globe's data viewport box (setGlobeBox)
        this._seen = null; // what the camera sees of the globe (setGlobeView)
        this._seenHeight = null; // the camera's height above sea level then, globe radii (null: orthographic)
        this._seenSize = null; // the globe's diameter on screen then, over the 3-D view's height
        this._seenPixel = null; // a screen pixel's size on the ground under the camera then, radians of arc
        this._seenMiddle = null; // the ground in the middle of the screen then, {lon, lat}
        this._seenCamera = null; // the camera the globe is drawn with then (the quadtree's selection)
        this._seenRows = 0; // the canvas's rows then, in page pixels
        this._planeCamera = null; // the plane's camera (setPlaneView: the plane's quadtree's selection)
        this._planeMiddle = null; // the drawn ground in the middle of the screen then, {lon, lat}
        this._planeRows = 0;
        this._patchBox = null; // the box the globe's patch draws (_repatch)
        this._patchZoom = null; // its level (null: the plane's rule over the data viewport box)
        this._patchHeld = false; // a picked level held over its window, the coarse globe around it
        this._exag = { surface: 1, depth: 1 };
        this._clip = null;
        this._drawn = null; // {zoom, x, y, size} of the window the shown tiles were drawn in
        this._center = null; // view centre of the last tile render
        this._lonRange = 0;
        this._lastRender = 0;
        this._renderTimer = null; // a throttled render of the view a move ended on
        // The quadtree's ground told to the layers placed on it once its commits rest (_quadtreeRendered): the timer,
        // since when new heights wait, when the camera last moved
        this._groundTimer = null;
        this._heightsSince = null;
        this._movedAt = -Infinity;

        const src = dataset.dataSource || {};
        const r = new DEMTileRenderer(this.root, {
            planeSize: 1024,
            tileSize: 256,
            initialZoom: 3,
            folder: dataUrl(src.tileFolder || ''),
            coordinateScale: 1 / 1024,
            engine: this.engine,
            // A plane grown for a level above the auto one (8192 a side at the
            // world's level 5) keeps no CPU copy while the atlas draws it
            releaseSnapshotOnAtlas: true,
            // The world at level 5 is 512 tiles: level 3's 32 show first, whole,
            // then level 4 and level 5 tile by tile as they arrive, the centre first
            coarseFirst: true,
            // The mesh's heights read once per commit, not every frame (an 8192
            // plane cost 17 ms a frame: Kaveh 2026-11-13, "Bake the heights")
            bakeHeights: true,
            // On the globe the plane's engine over the data viewport's box, its points on the sphere
            // (Kaveh 2026-11-15, "A: patch over the box"; setGlobeBox)
            globePatch: true,
            // Or GEBCO's own tiles by distance (Kaveh 2026-11-20, the Acceleration Structure): every DEM's choice, the
            // globe's and the plane's (phase 5)
            globeStructure: this.engine.globeStructure ?? DEFAULT_GLOBE_STRUCTURE,
            planeStructure: this.engine.planeStructure ?? DEFAULT_PLANE_STRUCTURE,
        });
        r.init();
        r.onTilesRendered = () => this._tilesRendered();
        // The GPU Atlas row or the Acceleration Structure turned the globe's patch or quadtree on or off: placed again
        r.onPatchChanged = () => this._placeGlobe();
        // The quadtree's tiles or nodes shown: the terrain's readers follow, the idle loop draws them
        r.onQuadtreeCommit = (dem, heights) => this._quadtreeRendered(heights, dem._globeQuadtree?.fadeLeft?.() ?? 0);
        // Made on the first switch to it: cut at the clipping box from the start
        r.onQuadtreeMade = (q) => q.setClip(this._clip);
        // The camera landed: the globe's patch chooses its box afresh for the pose it landed on, as the quadtree its
        // nodes (a box kept from mid-flight, the switch's from the plane, held the window off the view: 2026-11-29)
        r.onFlightEnded = () => {
            if (r._patch && r.projection === 'spherical') this._repatch(true);
        };
        r.onRenderComplete = () => {
            host.terrain?.rendered(this);
            // Tiles land after the input that asked for them: the idle loop must draw them
            host.requestRender?.(2);
        };
        r._datasetVisible = false;
        r.setVisible(false);
        this.renderer = r;

        // The gradient editor edits this ramp; the stops stay on the dataset.
        this.gradient = {
            get gradientStops() {
                return r.gradientStops;
            },
            get settings() {
                return r.settings;
            },
            setGradientStops: (stops) => {
                r.setGradientStops(stops);
                dataset.tileMetadata.gradientStops = stops.map((s) => ({ ...s }));
            },
        };

        /** Resolves true once the pyramid's description is read, false when it could not load. */
        this.ready = this._load().catch((err) => {
            if (!this._disposed) log.warn(`${dataset.name} did not load: ${err?.message || err}`);
            return false;
        });
    }

    async _load() {
        const r = this.renderer;
        const ds = this.dataset;
        const metadataPath = ds.dataSource?.metadataPath || '';
        await r.loadMetadata(dataUrl(metadataPath));
        if (this._disposed) return false;
        // What the pyramid says of itself (its metadata's `pyramid` block);
        // older entries' tile folder and alignment where it does not say.
        // Its tile folder is a path beside the metadata's: an install without
        // the tiles reads them from the data home (dataUrl)
        const p = demPyramid(r.metadata, metadataPath);
        if (p.unsupported.length) {
            log.error(`${ds.name} not drawn: ${p.unsupported.join('; ')}`);
            return false;
        }
        this.pyramid = p;
        if (p.tileFolder) r.options.folder = dataUrl(p.tileFolder);
        r.formats = p.formats;
        // Its levels: narrower views enlarge the last one, as at any maxZoom
        r.minZoom = p.zoom.min;
        r.maxZoom = p.zoom.max;
        r.zoom = Math.max(p.zoom.min, Math.min(p.zoom.max, p.zoom.start));
        // Both projections on the same base: one exaggeration rule
        r.setBaseRescales(WORLD_Y_PER_METER, WORLD_Y_PER_METER);
        r._userZoom = null; // the zoom follows the view
        // Source pixels the tiles are shifted by (pixel-area registration)
        const align = p.alignment ?? ds.tileMetadata?.alignment;
        r.alignmentOffset = { x: align?.x ?? 0, y: align?.y ?? 0 };
        // Its values in its unit: metres read as elevation, others by the dataset's name
        r.settings.unit = this.unit;
        if (!inMetres(p.unit)) r.settings.title = ds.name;
        // Data Info: its grid and value range
        const m = r.metadata;
        const ranged = Number.isFinite(m.Minimum) && Number.isFinite(m.Maximum);
        Object.assign(ds.tileMetadata, {
            width: m.width,
            height: m.height,
            statistics: ranged ? { min: m.Minimum, max: m.Maximum } : null,
            unit: this.unit,
        });
        if (r.planeMesh) r.planeMesh.frustumCulled = false;
        const webgl = this.engine.webgl;
        if (webgl) r.setGLContext(webgl.getContext(), webgl);

        if (ds.tileMetadata?.gradientStops?.length) r.setGradientStops(ds.tileMetadata.gradientStops);
        else ds.tileMetadata.gradientStops = r.gradientStops.map((s) => ({ ...s }));
        this.applyVisualization();
        r.setElevationExaggeration(this._exag.surface, this._exag.depth);
        this._loaded = true;
        this._applyClip();
        r.setProjection(this._mode);
        this._applyVisible(true);
        if (this._view) this._sync(true);
        // The globe's quadtree from the camera and the box handed over while the pyramid was read
        if (r._quadtree) this._placeGlobe();
        this.host.terrain?.update();
        return true;
    }

    /** Whether its values are elevations in metres; null until its pyramid is read. */
    get isElevation() {
        return this._loaded ? inMetres(this.pyramid.unit) : null;
    }

    /** The unit its values are read in ('m' for elevations, '' when the pyramid does not say). */
    get unit() {
        const unit = this.pyramid?.unit;
        return inMetres(unit) ? 'm' : (unit ?? '');
    }

    /**
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     * @param {{level: number}|null} [out] - Receives the zoom level read (DemSample.js)
     * @returns {number} The pyramid's value there from its loaded tiles (signed
     *   metres for an elevation DEM), NaN where unknown
     */
    elevationAt(lon, lat, out = null) {
        return this._loaded ? demValueAt(this.renderer, lon, lat, out) : NaN;
    }

    /**
     * A terrain mosaic's source shown or hidden on this DEM (Kaveh 2026-11-24, "One surface, finest wins":
     * MosaicSourceLayer.js): its quadtree draws the shown ones over its own pyramid where they have data, the finest
     * over the coarser (among equals the one shown last above)
     * @param {Object} layer - The source's layer (its `source`: MosaicSource, GlobeQuadtree.js)
     * @param {boolean} shown
     */
    setMosaicSource(layer, shown) {
        this._mosaic ??= new Map();
        if (shown && layer.source) {
            this._mosaic.delete(layer);
            this._mosaic.set(layer, layer.source);
        } else if (!this._mosaic.delete(layer)) {
            return;
        }
        const list = [...this._mosaic.values()].reverse().sort((a, b) => b.maxZoom - a.maxZoom);
        this.renderer.setMosaicSources(list);
        this.host.requestRender?.(2);
    }

    /** @returns {Object[]} Its mosaic's shown sources, finest first (MosaicSource) */
    get mosaicSources() {
        return this.renderer?.mosaicSources ?? [];
    }

    /**
     * @returns {{west, east, south, north}|null} The plane under the view, in degrees; under the plane's quadtree the
     *   data viewport it draws (no plane under the view: a draped picture is made over it)
     */
    planeBounds() {
        const view = this._view;
        if (!this._loaded || !view) return null;
        const r = this.renderer;
        if (r._quadtree && r.projection === 'planar') {
            return { west: view.lonMin, east: view.lonMax, south: view.latMin, north: view.latMax };
        }
        const { lon, lat } = demCoverage(this.renderer);
        const centerLon = (view.lonMin + view.lonMax) / 2;
        const centerLat = (view.latMin + view.latMax) / 2;
        return {
            west: centerLon - lon / 2,
            east: centerLon + lon / 2,
            south: centerLat - lat / 2,
            north: centerLat + lat / 2,
        };
    }

    /** Re-apply the dataset's look: render mode, shading and opacity. */
    applyVisualization() {
        const v = this.dataset.visualization || {};
        const r = this.renderer;
        this.setWireframe(v.renderMode === 'wireframe');
        for (const [key, setter] of Object.entries(SHADING)) if (v[key] != null) r[setter](v[key]);
        // From Camera unless the dataset says Sun (Kaveh 2026-11-16, Lighting Mode: "The default mode would be From Camera")
        r.setLightingMode(v.lightingMode ?? 'camera');
        if (v.samplingMode != null) r.setSamplingMode(parseInt(v.samplingMode));
        r.setOpacity(datasetOpacity(this.dataset, 1));
    }

    /** The Render Mode's wireframe, on the plane and on the globe (Kaveh 2026-11-16: "to check the tessellation") */
    setWireframe(on) {
        const r = this.renderer;
        for (const m of [
            r.planeMaterial,
            r._cpuMaterial,
            r._atlasMaterial,
            r.sphereMaterial,
            r._globeQuadtree?.material,
        ])
            if (m) m.wireframe = !!on;
        r.settings.wireframe = !!on;
        this.host.requestRender?.(2);
    }

    setVisible(visible) {
        this._visible = !!visible;
        if (this._loaded) this._applyVisible();
    }

    _applyVisible(initial = false) {
        const r = this.renderer;
        const was = r._datasetVisible;
        r.setVisible(this._visible);
        // Tiles were not kept current while hidden (the globe's patch is the plane's engine)
        if (this._visible && (!was || initial) && r.planeEngine) r.renderTiles();
    }

    setProjection(mode) {
        // What the camera sees and the boxes are the globe's: handed again on the way back (GlobeCamera.sync)
        if (mode !== this._mode) {
            this._seen = this._seenHeight = this._seenPixel = this._seenSize = this._seenMiddle = null;
            this._seenCamera = null;
            this._globeBox = this._patchBox = this._patchZoom = null;
            this._patchHeld = false;
        }
        this._mode = mode;
        if (!this._loaded) return;
        this.renderer.setProjection(mode);
        this._applyClip(); // the globe material may be new
        if (mode === 'planar' && this._view) this._sync(true);
        // On the globe's patch: placed at the box the globe hands over next (setGlobeBox), rendered then
        if (mode === 'spherical') this._center = null;
    }

    /** One view per change ({lonMin…latMax, scaleX, scaleZ}); the tiles follow it. */
    setViewport(view) {
        this._view = view;
        // Under the plane's quadtree the data moving under the camera is a move as the camera's own (its ground's
        // readers wait for the rest)
        if (this.renderer._quadtree && this._mode === 'planar') this._movedAt = performance.now();
        if (this._loaded) this._sync(false);
    }

    /**
     * The plane's camera (Kaveh 2026-11-20, phase 5, "Quadtree on the plane too"), handed by GlobeCamera.sync when it
     * moves: the plane's quadtree chooses its nodes by their distance from it.
     * @param {{camera: THREE.Camera, rows: number}|null} view - The camera the plane is drawn with; the canvas's rows
     *   in page pixels
     */
    setPlaneView(view) {
        this._planeCamera = view?.camera ?? null;
        this._planeRows = view?.rows ?? 0;
        // The drawn ground in the middle of the screen (Kaveh 2026-11-26: the loader starts there)
        this._planeMiddle = view?.middle ?? null;
        const r = this.renderer;
        if (!r._quadtree || this._mode !== 'planar' || !this._planeCamera) return;
        this._movedAt = performance.now();
        r._globeQuadtree?.setView(this._planeCamera, this._planeRows, this._planeMiddle);
    }

    /**
     * The globe's data viewport box (Kaveh 2026-11-15, "A: patch over the box"): on the globe the terrain draws it
     * with the plane's engine (the box's level, its tiles, atlas and bake), each point placed on the sphere.
     * @param {{west: number, east: number, south: number, north: number}|null} box - Degrees: its west past its
     *   east across 180°, every longitude for a polar cap (GlobeViewport.box)
     */
    setGlobeBox(box) {
        this._globeBox = box ? { west: box.west, east: box.east, south: box.south, north: box.north } : null;
        // The globe's quadtree draws no node outside it (the plane's takes the plane's view)
        if (this.renderer._quadtree && this._mode === 'spherical') this.renderer._globeQuadtree?.setBox(this._globeBox);
        this._repatch();
    }

    /**
     * What the camera sees of the globe (Kaveh 2026-11-18, "Globe Detail by Distance": A, "Visible patch"): the
     * patch draws only that, inside the data viewport box, so its level and mesh follow the camera's distance.
     * @param {{west: number, east: number, south: number, north: number, height?: number|null, pixel?: number|null,
     *   size?: number|null, centre?: {lon: number, lat: number}|null}|null} box - Degrees (GlobeVisible.visibleBox);
     *   `height`: the camera's above sea level, globe radii (null: orthographic); `pixel`: a screen pixel's size on
     *   the ground under the camera, radians of arc; `size`: the globe's diameter on screen over the 3-D view's height;
     *   `centre`: the ground in the middle of the screen
     */
    setGlobeView(box) {
        this._seen = box ? { west: box.west, east: box.east, south: box.south, north: box.north } : null;
        this._seenHeight = box?.height ?? null;
        this._seenPixel = box?.pixel ?? null;
        this._seenSize = box?.size ?? null;
        this._seenMiddle = box?.centre ?? null;
        // The camera the globe is drawn with and the canvas's rows in page pixels: the quadtree's nodes by distance
        // (Kaveh 2026-11-20); the patch keeps its box's level
        this._seenCamera = box?.camera ?? null;
        this._seenRows = box?.rows ?? 0;
        this._movedAt = performance.now();
        // (a view kept from the globe reaches a layer made on the plane: not the plane's camera)
        if (this.renderer._quadtree && this._mode === 'spherical' && this._seenCamera) {
            this.renderer._globeQuadtree?.setView(this._seenCamera, this._seenRows, this._seenMiddle);
        }
        this._repatch();
    }

    /**
     * A projection's Acceleration Structure (Kaveh 2026-11-20; the plane's from phase 5): 'patch' (the Visible Patch,
     * the plane's one-level window) or 'quadtree'. In the projection shown the new one is placed at once.
     * @param {'patch'|'quadtree'} structure
     * @param {'planar'|'spherical'} [mode] - Whose (default the globe's)
     */
    setStructure(structure, mode = 'spherical') {
        if (mode === 'planar') this.renderer.setPlaneStructure(structure);
        else this.renderer.setGlobeStructure(structure);
    }

    /**
     * The globe drawn again after a change of what draws it (the Acceleration Structure, the GPU Atlas row): the
     * quadtree from the camera and the box held; the patch from scratch (its box and level chosen again); the plane
     * and the whole sphere as before.
     */
    _placeGlobe() {
        const r = this.renderer;
        if (!this._loaded) return;
        if (r.projection === 'spherical' && r._quadtree) {
            const q = r._globeQuadtree;
            q?.setBox(this._globeBox);
            if (this._seenCamera) q?.setView(this._seenCamera, this._seenRows, this._seenMiddle);
            return;
        }
        if (r.projection === 'spherical' && r._patch) {
            this._patchBox = this._patchZoom = null;
            this._patchHeld = false;
            this._center = null;
            this._applyClip();
            if (this._globeBox) this._repatch(true);
            return;
        }
        // The plane: its quadtree from the view and the camera held (_sync), else the plane's engine as before (its
        // mesh shown with its first tiles: DEMTileRenderer._setQuadtree)
        this._sync(true);
    }

    /**
     * The quadtree showed something new (GlobeQuadtree commits): drawn from now, a redraw follows; the drape follows
     * its nodes at once ('nodes'); the layers placed on the ground and the readers of its values once its commits
     * rest, and with the camera still new heights at least every QUADTREE_TILES_MS ('tiles': Kaveh 2026-11-21, phase
     * 4, "cut if it costs frames")
     * @param {boolean} [heights] - Tiles newly drawn or the terrain shown; false: its nodes alone (the camera moved)
     * @param {number} [fading] - How long its tiles still ease in (ms; Kaveh 2026-11-23, "a cheap fade"): frames
     *   drawn that long
     */
    _quadtreeRendered(heights = true, fading = 0) {
        this.root.visible = true;
        this.host.requestRender?.(2, fading);
        this.host.terrain?.rendered(this, 'nodes');
        const now = performance.now();
        if (heights) this._heightsSince ??= now;
        clearTimeout(this._groundTimer);
        this._groundTimer = setTimeout(
            () => this._groundChanged(),
            quadtreeGroundWait(now, this._movedAt, this._heightsSince)
        );
    }

    /** The quadtree's ground told to its readers: the layers placed on it, the values' readers */
    _groundChanged() {
        this._groundTimer = null;
        this._heightsSince = null;
        if (this._disposed) return;
        this.host.terrain?.rendered(this);
        this.host.dataChanged?.(this.dataset.id);
    }

    /**
     * The globe patch's level for what is seen (Kaveh 2026-11-18): a Data Resolution level picked as it is, the
     * camera's distance no longer choosing it ("let the user manually pick whatever level he wants"); else Auto,
     * GLOBE_LEVELS: past the baseline the finer of `shift` above the plane's rule for the box with its margin and the
     * crisp level (its samples no larger than 1 / samplesPerPixel screen pixel on the ground under the camera: "ideally
     * crisped"); else `baseline` while the globe's diameter on screen is more than `baselineSize` of the view's height,
     * a level less from there and each time it halves again, never below `floor`; as far as one window of the atlas
     * holds what is seen (16,384 px with the doubled atlas, Kaveh 2026-11-19: L7 holds 180°, L9 45°; every
     * longitude, a pole on screen, to L6). A pick past it is held (Kaveh 2026-11-18, "Hold it in the centre"): drawn
     * over the window it fills in the middle of the screen, the coarse globe around it (_choosePatch, setUnderlay).
     * @param {{west, east, south, north}} seen - What is seen inside the data viewport box
     * @returns {{level: number, held: boolean}}
     */
    _globeLevel(seen) {
        const r = this.renderer;
        const span = boxSpan(seen);
        const fit = r.getMaxZoomForPlane(span);
        if (r._userZoom != null) {
            const level = Math.max(r.minZoom, Math.min(r._userZoom, r.maxZoom));
            return { level, held: level > fit };
        }
        const L = GLOBE_LEVELS;
        let finer = r.getMaxZoomForCoverage(Math.min(360, span * (1 + 2 * PATCH_MARGIN))) + L.shift;
        // A sample of level z spans 2π / (tileSize × 2^z) of the globe's arc, at most a screen pixel `_seenPixel` there
        // over samplesPerPixel
        const px = this._seenPixel;
        if (L.crisp && px > 0) {
            finer = Math.max(finer, Math.ceil(Math.log2((2 * Math.PI * L.samplesPerPixel) / (r.tileSize * px))));
        }
        const size = this._seenSize;
        let level;
        if (finer > L.baseline) level = finer;
        else if (!(size > 0) || size > L.baselineSize) level = L.baseline;
        else level = Math.max(L.floor, L.baseline - 1 - Math.floor(Math.log2(L.baselineSize / size)));
        return { level: Math.max(r.minZoom, Math.min(level, fit, r.maxZoom)), held: false };
    }

    /** @returns {number} Degrees one window of the patch covers at a level (the largest plane the atlas holds) */
    _windowCover(level) {
        const r = this.renderer;
        return (r.getMaxPlaneSize() / (r.tileSize * 2 ** level)) * 360;
    }

    /**
     * The patch's box and level now: what the camera sees inside the data viewport box with its margin (never past
     * the window its level draws), cut there, at _globeLevel; a held pick over the window it fills around the
     * ground in the middle of the screen; the data viewport box at the plane's rule until the camera's view is known;
     * the patch as it is while none of the data viewport box is in view.
     * @returns {{box: Object, level: number|null, held?: boolean, seen?: Object, middle?: Object}|null}
     */
    _choosePatch() {
        const data = this._globeBox;
        if (!data) return null;
        if (!this._seen) return { box: data, level: null };
        const seen = cutBox(this._seen, data);
        if (!seen) {
            return this._patchBox
                ? { box: this._patchBox, level: this._patchZoom, held: this._patchHeld }
                : { box: data, level: null };
        }
        const { level, held } = this._globeLevel(seen);
        if (held) {
            const middle = this._seenMiddle ?? boxMiddle(seen);
            // A hair inside its window: the window's plane holds it whole
            const around = boxAround(middle.lon, middle.lat, this._windowCover(level) * 0.98);
            return { box: cutBox(around, data) ?? around, level, held, seen, middle };
        }
        const grown = growBox(seen, PATCH_MARGIN, PATCH_MIN_PAD, this._windowCover(level));
        return { box: cutBox(grown, data) ?? seen, level, held, seen };
    }

    /**
     * A new box for the patch, only on a real change: what the camera sees inside the data viewport box has left the
     * patch's box, a box PATCH_SHRINK of its size would hold it (the camera came closer), its level is another (the
     * camera's distance, a Data Resolution pick), or the data viewport box no longer holds it; a held pick's window
     * once the middle of the screen leaves the middle fifth-and-more of it.
     * @param {boolean} [force] - Chosen again and placed even when it holds (Data Resolution, detail rows)
     */
    _repatch(force = false) {
        const r = this.renderer;
        if (!this._loaded || !r._patch || !this._globeBox) return;
        const now = this._patchBox;
        const next = this._choosePatch();
        if (!next) return;
        const same = next.level === this._patchZoom && !!next.held === !!this._patchHeld;
        if (!force && now && next.seen && same && holdsBox(this._globeBox, now)) {
            if (next.held) {
                const m = boxMiddle(now);
                const dLon = Math.abs(((((next.middle.lon - m.lon + 180) % 360) + 360) % 360) - 180);
                if (dLon < 0.2 * lonWidth(now) && Math.abs(next.middle.lat - m.lat) < 0.2 * (now.north - now.south)) {
                    return;
                }
            } else if (holdsBox(now, next.seen) && boxSpan(next.box) >= PATCH_SHRINK * boxSpan(now)) return;
        }
        if (!force && sameBox(next.box, now) && same) return;
        this._patchBox = next.box;
        this._patchZoom = next.level;
        this._patchHeld = !!next.held;
        // A held pick: the coarse globe's texture asked for before the window's tiles, ready when its first tiles
        // land (it was asked at that commit, its 32 tiles behind the window's thousands: seconds of no globe around)
        if (this._patchHeld && !r._underlayTexture) r._loadUnderlay();
        this._sync(force);
    }

    /**
     * @returns {{west, east, south, north}|null} The globe patch's window as its tiles were last drawn (the atlas's
     *   origin and plane at that commit), cut at the data viewport box: the coarse globe's hole
     */
    _drawnWindow() {
        const r = this.renderer;
        const u = r._atlasMaterial?.uniforms;
        if (!u?.geoAffine || !u.mosaicOrigin) return null;
        const a = u.geoAffine.value;
        const mo = u.mosaicOrigin.value;
        const size = r._renderedPlaneSize ?? r.planeSize;
        const west = a.x + mo.x * a.y;
        const east = a.x + (mo.x + size) * a.y;
        const north = a.z + mo.y * a.w;
        const south = a.z + (mo.y + size) * a.w;
        const window = boxAround((west + east) / 2, (north + south) / 2, east - west);
        return (this._globeBox && cutBox(window, this._globeBox)) ?? window;
    }

    /** @returns {{lonMin, lonMax, latMin, latMax}|null} The patch's box as the engine's view: east past 180° across it */
    _globeView() {
        if (!this._patchBox) {
            const chosen = this._choosePatch();
            this._patchBox = chosen?.box ?? null;
            this._patchZoom = chosen?.level ?? null;
            this._patchHeld = !!chosen?.held;
        }
        const b = this._patchBox;
        if (!b) return null;
        return { lonMin: b.west, lonMax: b.east > b.west ? b.east : b.east + 360, latMin: b.south, latMax: b.north };
    }

    /**
     * Place the plane under the view: zoom covering it, offset on its centre,
     * scale from the rendered coverage, cut at the frame. On the globe's patch
     * the same over the globe's box, its points placed by its own shader.
     * @param {boolean} force - Render the tiles even if the centre barely moved
     */
    _sync(force) {
        const r = this.renderer;
        const globe = r.projection === 'spherical';
        // The whole sphere draws itself; the globe's patch is the plane's engine over the globe's box
        if (globe && !r._patch) return;
        // The plane's quadtree (Kaveh 2026-11-20, phase 5): its nodes laid flat from the view, no plane mesh
        if (!globe && r._quadtree) {
            this._placePlaneQuadtree();
            return;
        }
        const view = globe ? this._globeView() : this._view;
        if (!r.planeMesh || !r.metadata || !view) return;
        // The box the patch draws, before its render: its tiles alone are fetched (DEMTileRenderer._patchTileBox); its
        // draped tiles' box (DrapeTiles)
        if (globe) r._patchView = view;
        const lonRange = view.lonMax - view.lonMin;
        const latRange = view.latMax - view.latMin;
        const centerLon = (view.lonMin + view.lonMax) / 2;
        const centerLat = (view.latMin + view.latMax) / 2;
        // On the globe its box may be taller than wide (what the camera sees towards a pole): the plane, square in
        // degrees, covers its longer side
        const span = globe ? Math.max(lonRange, latRange) : lonRange;

        const prev = this._center;
        // On the globe a box is handed over on a real change only (_repatch): a fiftieth of it moves it
        const moved =
            !prev ||
            (globe
                ? Math.abs(centerLon - prev.lon) > span / 50 || Math.abs(centerLat - prev.lat) > span / 50
                : Math.abs(centerLon - prev.lon) > CELL_LON * 0.9 || Math.abs(centerLat - prev.lat) > CELL_LAT * 0.9);
        const resized = Math.abs(span - this._lonRange) > (globe ? span / 50 : 1);
        // A jump (Go to layer), not a pan: no hysteresis on the new resolution
        if (prev && (Math.abs(centerLon - prev.lon) > lonRange || Math.abs(centerLat - prev.lat) > latRange)) {
            r._lastResolutionChangeTime = 0;
        }

        // The plane is sized over this view (a level above the auto one grows it)
        r.setViewportRange(span, globe ? span : latRange);
        // Data Resolution: the picked level, else Auto (the level whose plane
        // covers the view, never below AUTO_MIN_LEVEL: Kaveh 2026-11-13), as
        // far as the view allows (the largest plane drawn): a level past it
        // shows the finest it can rather than stalling. On the globe once the
        // camera's view is known: the level chosen with the patch (_globeLevel)
        const patchZoom = globe ? this._patchZoom : null;
        const wanted =
            patchZoom ?? r._userZoom ?? Math.max(r.getMaxZoomForCoverage(span), Math.min(AUTO_MIN_LEVEL, r.maxZoom));
        const zoom = Math.max(r.minZoom, Math.min(wanted, patchZoom ?? r.getMaxZoomForPlane(span), r.maxZoom));
        const zoomChanged = zoom !== r.zoom;
        // setZoomForProjection re-centres, which renders: a hidden DEM fetches nothing
        if (zoomChanged) {
            r._lastResolutionChangeTime = 0;
            r._skipNextRender = !r._datasetVisible;
            r.setZoomForProjection(zoom);
        } else if (r._computeOptimalSnapshotSize() !== r.planeSize) {
            // A level above the auto one over a wider (or narrower) view needs another plane
            r._lastResolutionChangeTime = 0;
            r._skipNextRender = !r._datasetVisible;
            r.setZoomForProjection(r.zoom);
        }

        r._skipNextRender = true; // renders are scheduled below
        r.centerOnLatLon(centerLat, centerLon);
        if (force || moved || resized) {
            // A hidden DEM fetches nothing; it renders when shown
            if (r._datasetVisible) this._render(force);
            this._center = { lon: centerLon, lat: centerLat };
            this._lonRange = span;
        }
        // setZoomForProjection centred on its own centre: no cross-zoom offset delta
        if (zoomChanged) r._renderedOffset = { x: r.offset.x, y: r.offset.y };

        if (globe) {
            // Its points placed on the sphere by its own shader, cut to the box by the clipping box
            r.setViewportClipping(false);
            return;
        }

        // Scale from the RENDERED zoom so the displayed tiles keep their size
        // until the new ones arrive; vertical scale stays 1 (shared metres rule).
        const { lon: covLon, lat: covLat } = demCoverage(r);
        const scaleX = view.scaleX * (covLon / lonRange);
        const scaleZ = view.scaleZ * (covLat / latRange);
        const geoSize = r._geoPhysSize ?? r.planeSize;
        r.planeMesh.scale.set(scaleX / geoSize, scaleZ / geoSize, 1.0);
        // The mesh slides after the view until the next commit; a draped overlay stays on the
        // committed ground, placed by the renderer (commitMeshGeo), never on this view's box.
        // Mosaic pixels of the plane as drawn (its size at its last commit, as its coverage)
        const delta = r.getOffsetDelta();
        const drawnSize = r._renderedPlaneSize ?? r.planeSize;
        r.planeMesh.position.set(
            delta.dx * (scaleX / drawnSize),
            metersToWorldY(STACK_OFFSET_M.dem),
            delta.dy * (scaleZ / drawnSize)
        );
        r.setViewportClipping(true, -view.scaleX / 2, view.scaleX / 2, -view.scaleZ / 2, view.scaleZ / 2);
    }

    /**
     * The plane's quadtree placed from the view (Kaveh 2026-11-20, phase 5, "Quadtree on the plane too"): the data
     * viewport's centre and scale, sea level at the DEM's stack offset (the plane mesh's Y), nothing outside the data
     * viewport, never coarser than the plane's Auto floor (AUTO_MIN_LEVEL); chosen from the plane's camera
     */
    _placePlaneQuadtree() {
        const r = this.renderer;
        const q = r._globeQuadtree;
        const view = this._view;
        if (!q || !view) return;
        const box = { west: view.lonMin, east: view.lonMax, south: view.latMin, north: view.latMax };
        q.setPlane(planePlace(view, metersToWorldY(STACK_OFFSET_M.dem)), box, {
            floor: Math.min(AUTO_MIN_LEVEL, r.maxZoom),
        });
        if (this._planeCamera) q.setView(this._planeCamera, this._planeRows, this._planeMiddle);
    }

    /**
     * Render the tiles now, or when the throttle allows: a view reached
     * inside it (a jump right after a draw) still gets its tiles.
     */
    _render(force) {
        const wait = force ? 0 : RENDER_THROTTLE_MS - (performance.now() - this._lastRender);
        if (wait <= 0) {
            clearTimeout(this._renderTimer);
            this._renderTimer = null;
            this._lastRender = performance.now();
            this.renderer.renderTiles();
            return;
        }
        this._renderTimer ??= setTimeout(() => {
            this._renderTimer = null;
            const r = this.renderer;
            if (this._disposed || !r._datasetVisible || !r.planeEngine) return;
            this._lastRender = performance.now();
            r.renderTiles();
        }, wait);
    }

    /** Pan released: the next view change renders the tiles at once. */
    settle() {
        this._lastRender = 0;
    }

    /** Re-place and re-render under the current view (after a zoom or detail change). */
    resync() {
        if (!this._loaded) return;
        // The quadtree, globe or plane: its nodes chosen again
        if (this.renderer._quadtree) {
            this.renderer._globeQuadtree?.update(true);
            return;
        }
        // On the globe's patch its level and box are chosen again (a Data Resolution pick, Auto)
        if (this.renderer._patch && this.renderer.projection === 'spherical') return this._repatch(true);
        if (this._view) this._sync(true);
    }

    _tilesRendered() {
        const r = this.renderer;
        this.root.visible = true;
        // The window these tiles were drawn in: on a zoom change the renderer
        // re-bases its offset on the new level before the new tiles land
        const at = r._renderedOffset;
        if (at) this._drawn = { zoom: r._renderedZoom, x: at.x, y: at.y, size: r.planeSize };
        // The clip box follows the window the tiles were drawn in
        this._applyClip();
        // A held pick on the globe (Kaveh 2026-11-18, "Hold it in the centre"): the coarse globe around the window
        // these tiles were drawn in; none once the patch holds what is seen
        if (r._patch && r.projection === 'spherical') r.setUnderlay(this._patchHeld ? this._drawnWindow() : null);
        if (!r.planeMesh) return;
        // Settled: the mesh offset folds back into the new tiles
        if (r._isSettled) {
            r.planeMesh.position.x = 0;
            r.planeMesh.position.z = 0;
            if (this._view) this._sync(false);
        }
        if (!r.planeMesh.visible && r._datasetVisible && r.planeEngine) r.planeMesh.visible = true;
        // Readers of its values (Raw Data) read the new tiles
        this.host.dataChanged?.(this.dataset.id);
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        if (this._loaded) this.renderer.setElevationExaggeration(surface, depth);
    }

    setOpacity(opacity) {
        this.renderer.setOpacity(opacity);
    }

    /**
     * The globe's Sun (Kaveh 2026-11-14): its Light Azimuth and Elevation measured from the data viewport centre's
     * horizon (the centre's frame), for its Lighting Mode "Sun"; the plane keeps its own light. Its "From Camera"
     * needs nothing from outside (its shaders light from the camera's frame).
     * @param {{frame: THREE.Quaternion|null}|null} sun
     */
    setSun(sun) {
        if (sun?.frame) this.renderer.setSunFrame(sun.frame);
    }

    /**
     * The globe grown k times under the camera (Kaveh 2026-11-15, "Globe grows, camera stays"): its relief and its
     * lift above sea level divided by k keep the plane's scale ("Like the plane").
     * @param {number} k
     */
    setGrowth(k) {
        this.renderer.setSphereGrowth(k);
    }

    // DEMs draw first, before the depth clear; their place in the Outliner order is fixed.
    setRenderOrder() {}

    /**
     * @param {number} lon - Degrees
     * @param {number} lat - Degrees
     * @returns {boolean} Whether its geographic clipping keeps a point, as its shaders do (west past east across
     *   180°): hover and the probe answer only there (Kaveh 2026-11-22, "Fix the hover and probe clipping issue")
     */
    clipKeeps(lon, lat) {
        return inGlobeBox(this._clip, lon, lat);
    }

    /**
     * @returns {{lon: number, lat: number, s: number, y0: number}|null} The plane's frame its ground lies in, whichever
     *   structure draws it (the quadtree laid flat, the one-level window: the same place, at the same sea level):
     *   hover and the probe find the point under the pointer from it
     */
    planeFrame() {
        return this._view ? planePlace(this._view, metersToWorldY(STACK_OFFSET_M.dem)) : null;
    }

    /** Geographic clipping box (degrees); the DEM shaders cut in their own UV space. */
    setClipping(box) {
        this._clip = { west: box.west, east: box.east, south: box.south, north: box.north };
        this._applyClip();
    }

    /**
     * The clip box as the shaders' UV bounds [u0, v0, 0, u1, v1, 1]: on the
     * plane, over the window the tiles were last drawn in (UV x east, y
     * north); on the globe, longitude / latitude over the whole sphere; the
     * globe's quadtree takes it in degrees (its nodes' own longitudes).
     */
    _applyClip() {
        const c = this._clip;
        const r = this.renderer;
        if (!c || !this._loaded) return;
        const planar = this._planarClip(c);
        for (const m of [r.planeMaterial, r._cpuMaterial, r._atlasMaterial]) {
            if (planar && m?.uniforms?.clippingValues) m.uniforms.clippingValues.value = planar.slice();
        }
        const globe = [(c.west + 180) / 360, (c.south + 90) / 180, 0, (c.east + 180) / 360, (c.north + 90) / 180, 1];
        if (r.sphereMaterial?.uniforms?.clippingValues) r.sphereMaterial.uniforms.clippingValues.value = globe;
        r._globeQuadtree?.setClip(c);
    }

    /**
     * @returns {number[]|null} Plane UV bounds of a box, null before the first tiles. Its longitudes on the copy
     *   nearest the window drawn: a box across 180° (the globe's), a window past it (the globe's patch there)
     */
    _planarClip(c) {
        const r = this.renderer;
        const m = r.metadata;
        const drawn = this._drawn;
        if (drawn?.zoom == null) return null;
        const mosaicSize = r.tileSize * Math.pow(2, drawn.zoom);
        const scale = mosaicSize / m.width;
        const offsetY = (mosaicSize - m.height * scale) / 2;
        // Mosaic pixels of the drawn window's west and north edges
        const left = -drawn.x;
        const top = -drawn.y;
        const unit = (x) => Math.min(1, Math.max(0, x));
        const u = (lon) => unit((((lon - m.minX) / m.resX) * scale - left) / drawn.size);
        const v = (lat) => unit(1 - (((lat - m.maxY) / m.resY) * scale + offsetY - top) / drawn.size);
        // Every longitude: none cut; else its west edge nearest the window's middle, its east one its width on
        const everyLon = c.west <= -180 && c.east >= 180;
        const width = c.east >= c.west ? c.east - c.west : c.east + 360 - c.west;
        if (everyLon || width >= 360) return [0, v(c.south), 0, 1, v(c.north), 1];
        const middle = m.minX + ((left + drawn.size / 2) / scale) * m.resX;
        const west = c.west + 360 * Math.round((middle - (c.west + width / 2)) / 360);
        return [u(west), v(c.south), 0, u(west + width), v(c.north), 1];
    }

    /** The pyramid's extent and elevation range (metres). */
    getBounds() {
        const m = this.renderer.metadata;
        if (!m) return { west: -180, east: 180, south: -90, north: 90 };
        const bounds = { west: m.minX, east: m.maxX, south: m.minY, north: m.maxY };
        if (Number.isFinite(m.Maximum) && Number.isFinite(m.Minimum)) {
            bounds.topM = Math.max(0, m.Maximum);
            bounds.bottomM = Math.min(0, m.Minimum);
        }
        return bounds;
    }

    dispose() {
        this._disposed = true;
        clearTimeout(this._renderTimer);
        clearTimeout(this._groundTimer);
        this.renderer.dispose();
        this.host.scene.remove(this.root);
    }
}
