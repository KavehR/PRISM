/**
 * DEMTileRenderer.js - Tiled DEM streaming renderer
 *
 * Renders tiled Digital Elevation Model data with:
 * - Streaming tile loading via WorkerPool (LZ4 decompression)
 * - LRU cache for tile management
 * - Vertex displacement from elevation data
 * - Gradient colormap rendering
 */

import * as THREE from 'three';
import { BaseRenderer, RendererState } from './BaseRenderer.js';
import { WorkerPool } from '../../workers/WorkerPool.js';
import { LRUCache } from '../../data/cache/LRUCache.js';
import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';
import { TileAtlas, supportsAtlas } from '../TileAtlas.js';
import { MEMORY_CAPS, workerCount } from '../../utils/EngineConfig.js';
import {
    calculateVisibleTileRange,
    calculateValidTileBounds,
    latLonToMosaicPixel,
    mosaicPixelToLatLon,
    GLOBE_R,
} from '../../utils/CoordinateTransforms.js';
import { TODAY_FORMATS, hasFormat } from '../../utils/demPyramid.js';
import { ELEVATION_STOPS } from '../../utils/gradientRamp.js';
import { PICTURE_SCALE_GLSL, pictureScaleUniforms } from '../pictureScale.js';
import {
    ATLAS_SAMPLE_GLSL,
    ATLAS_UNIFORMS_GLSL,
    DRAPE_TILES_GLSL,
    DRAPE_UNIFORMS_GLSL,
    PLANE_LIGHT_GLSL,
    TERRAIN_COLOUR_GLSL,
    TERRAIN_FRAGMENT_HEAD_GLSL,
    drapeUniforms,
} from './terrainShading.js';
import { GlobeQuadtree } from './GlobeQuadtree.js';
import { TILE, composeTile, neighboursRead, readFrom, weightsOf } from './demMosaic.js';

const log = createLogger('DEMTileRenderer');

// Default tile size
const DEFAULT_TILE_SIZE = 256;
// A mosaic source's tile without blend weights: every pixel with data drawn whole
const FULL_WEIGHT = new Float32Array(TILE * TILE).fill(1);
const DEFAULT_PLANE_SIZE = 2048;
// Firefox caps drawElements at 30M indices (webgl.max-vert-ids-per-draw).
// A 4095×4095 segment plane = ~100M indices, exceeding this limit.
// When planeSize exceeds this, we tile the geometry into a grid of sub-planes
// so each draw call stays under the limit while preserving full vertex density.
const MAX_SEGMENTS_PER_TILE = 1024;
// The largest plane a level above the auto one grows to (mosaic px a side)
const MAX_PLANE_SIZE = 16384;
// The coarse globe under the globe's patch while a picked level is held in the middle (setUnderlay): the whole
// world at this level (32 tiles, a 2048-px texture)
const UNDERLAY_LEVEL = 3;
// A window's tiles and the coarser levels shown under them while they arrive: a third more (1/4 + 1/16 + ...)
const WINDOW_ROOM = 4 / 3;
// Coarse first (coarseFirst): a render with more tiles than this to fetch
// first fetches and shows the coarser levels under them, from the first with
// at most this many tiles up (the world at level 5: level 3, then level 4)
const COARSE_FIRST_TILES = 64;
// A coarse-first render shows its tiles as they arrive, at most this often:
// each showing re-bakes the mesh's heights (bakeHeights)
const STREAM_SHOW_MS = 250;

/**
 * Tiles in the order a coarse-first render fetches them: from the view's centre out, so the middle sharpens first.
 * Columns wrap round the world. Plain function: unit tests run renders on stand-ins.
 * @param {{key: string}[]} tiles - Keys ending /zoom/x/y, all of one level
 * @param {number} cx - The view's centre, in that level's tiles (columns may run past the world's edge)
 * @param {number} cy
 * @param {number} numTiles - That level's tiles round the world
 * @returns {{key: string}[]} A new array, nearest first
 */
function centreFirst(tiles, cx, cy, numTiles) {
    const half = numTiles / 2;
    const order = tiles.map((tile) => {
        const [x, y] = tile.key.split('/').slice(-2).map(Number);
        let dx = (x + 0.5 - cx) % numTiles;
        if (dx > half) dx -= numTiles;
        else if (dx < -half) dx += numTiles;
        const dy = y + 0.5 - cy;
        return [dx * dx + dy * dy, tile];
    });
    order.sort((a, b) => a[0] - b[0]);
    return order.map((entry) => entry[1]);
}

/**
 * The ground a planar material now shows, recorded where its mosaic is committed (atlas origin, CPU snapshot):
 * its centre and size in degrees, from the mosaic pixel at the plane's corner (alignment removed). The draped
 * overlay is placed on it, never on the view: between commits the view runs ahead and the mesh only slides
 * after it (getOffsetDelta), so an overlay placed on the view drifts off the relief until the next commit
 * (Kaveh 2026-11-13, NASA's Blue Marble off GEBCO's Cyprus while the arrows pan). Plain functions, not
 * methods: unit tests run the commits on stand-ins that copy only some of the renderer's methods.
 * @param {Object} dem - The renderer (metadata, tileSize, planeSize)
 * @param {Object} mat - The material just committed
 * @param {number} left - Mosaic pixel at the plane's corner (u = 0), x
 * @param {number} top - Mosaic pixel at the plane's corner (v = 0), y
 * @param {number} zoom - The committed zoom
 */
function commitMeshGeo(dem, mat, left, top, zoom) {
    const md = dem.metadata;
    if (!md || !mat?.uniforms) return;
    const ps = dem.planeSize;
    const mosaic = dem.tileSize * (1 << zoom);
    const ms = mosaic / md.width; // mosaic pixels per source column
    const covLon = (ps / ms) * md.resX;
    const covLat = (ps / ms) * Math.abs(md.resY);
    if (!(covLon > 0 && covLat > 0)) return;
    mat.userData ??= {};
    mat.userData.meshGeo = {
        lon: md.minX + ((left + ps / 2) / ms) * md.resX,
        lat: md.maxY + ((top + ps / 2 - (mosaic - md.height * ms) / 2) / ms) * md.resY,
        covLon,
        covLat,
    };
    applyMeshGeo(dem, mat);
}

/**
 * A mosaic pixel's longitude and latitude at a zoom, as the atlas shader reads its heights (its alignment shift and
 * the square mosaic's centred rows folded in, as commitMeshGeo): lon = x + m.x · y, lat = z + m.y · w (degrees).
 * The globe's patch places its points by it (globePatch).
 * @param {Object} dem - The renderer (metadata, tileSize)
 * @param {THREE.Vector4} out
 * @param {number} zoom - The committed zoom
 * @param {number} ax - The alignment shift at that zoom, mosaic pixels
 * @param {number} ay
 */
function setGeoAffine(dem, out, zoom, ax, ay) {
    const md = dem.metadata;
    const mosaic = dem.tileSize * (1 << zoom);
    const ms = mosaic / md.width;
    const offY = (mosaic - md.height * ms) / 2;
    out.set(md.minX - (ax / ms) * md.resX, md.resX / ms, md.maxY - ((ay + offY) / ms) * md.resY, md.resY / ms);
}

/**
 * The tile cache's entry for this pyramid's tile (z, tx, ty), as the height reads (sampleAtMosaic) ask for it:
 * remembered by number until the cache changes (its version), the last one kept for a sample's other corners.
 * A read then builds no text key and leaves the cache's order alone; the CPU readers ask about a million a
 * second (the currents' smoke checks the seabed under each particle every frame), which through the cache took
 * half the frame (Kaveh 2026-11-13, "Fast tile reads"). The entry, not its heights: a budget may drop them in
 * place (_enforceTileBudget). A cache without a version (unit tests' stand-ins), or a tile outside the level's
 * grid, is asked as before.
 * @param {Object} dem - The renderer (tileCache, options.folder)
 * @param {number} z - Zoom level
 * @param {number} tx - Tile column
 * @param {number} ty - Tile row
 * @returns {Object|null|undefined} The entry ({floatData}), else nothing
 */
function sampleEntry(dem, z, tx, ty) {
    const cache = dem.tileCache;
    // The keys' space: its own pyramid's, or under its quadtree's mosaic the tiles composed there (tileKey)
    const folder = (dem.options.folder || 'dem') + (dem._quadtree ? (dem._mosaicSpace ?? '') : '');
    const side = 2 ** z;
    if (typeof cache?.version !== 'number' || !(tx >= 0 && ty >= 0 && tx < side && ty < side)) {
        return cache?.get(dem.tileKey(z, tx, ty));
    }
    let memo = dem._sampleMemo;
    if (!memo || memo.version !== cache.version || memo.folder !== folder) {
        memo = dem._sampleMemo = { version: cache.version, folder, levels: [], z: -1, x: 0, y: 0, entry: null };
    } else if (memo.z === z && memo.x === tx && memo.y === ty) {
        return memo.entry;
    }
    const level = (memo.levels[z] ??= new Map());
    const index = ty * side + tx;
    let entry = level.get(index);
    if (entry === undefined) {
        entry = cache.peek(dem.tileKey(z, tx, ty)) ?? null;
        level.set(index, entry);
    }
    memo.z = z;
    memo.x = tx;
    memo.y = ty;
    memo.entry = entry;
    return entry;
}

/**
 * The source a mosaic tile draws at a pixel (Kaveh 2026-11-24, "One surface, finest wins": its `drawn` and `sources`,
 * DEMTileRenderer._composeIntoCache)
 * @param {Object} entry - A tile cache entry
 * @param {number} i - The pixel
 * @returns {Object|null} MosaicSource; null: the terrain's own pyramid
 */
function drawnSource(entry, i) {
    const k = entry.drawn ? entry.drawn[i] : 0;
    return k > 0 ? (entry.sources?.[k - 1] ?? null) : null;
}

/**
 * Place the overlay on a material's committed ground: meshGeoBounds (the geographic branch of the drape) and
 * overlayPanOffset (its equal-size branch), both from that ground and the overlay's centre, in the overlay's
 * frame (the nearest copy across the date line; latitude too when it wraps). Before any commit the pan offset
 * goes back to 0, as it always did.
 * @param {Object} dem - The renderer (_overlayCompositeGeoCenter, _wrapLatitude)
 * @param {Object} mat - One of its planar materials
 */
function applyMeshGeo(dem, mat) {
    const u = mat?.uniforms;
    if (!u) return;
    const g = mat.userData?.meshGeo;
    if (!g) {
        if (u.overlayPanOffset) u.overlayPanOffset.value.x = u.overlayPanOffset.value.y = 0;
        return;
    }
    let { lon, lat } = g;
    const c = dem._overlayCompositeGeoCenter;
    if (c) {
        let dLon = lon - c.lon;
        while (dLon > 180) dLon -= 360;
        while (dLon < -180) dLon += 360;
        let dLat = lat - c.lat;
        if (dem._wrapLatitude) {
            while (dLat > 90) dLat -= 180;
            while (dLat < -90) dLat += 180;
        }
        lon = c.lon + dLon;
        lat = c.lat + dLat;
        if (u.overlayPanOffset) {
            u.overlayPanOffset.value.x = dLon / g.covLon;
            u.overlayPanOffset.value.y = dLat / g.covLat;
        }
    }
    const b = u.meshGeoBounds?.value;
    if (b) {
        b.x = lon - g.covLon / 2; // west
        b.y = lat - g.covLat / 2; // south
        b.z = lon + g.covLon / 2; // east
        b.w = lat + g.covLat / 2; // north
    }
}

/** The atlas material's uniforms the height bake reads (the same objects: each commit reaches it). */
const BAKE_SHARED_UNIFORMS = Object.freeze([
    'tileAtlas0',
    'tileAtlas1',
    'tileAtlas2',
    'tileAtlas3',
    'tileAtlas4',
    'tileAtlas5',
    'atlasLayersPerTex',
    'visibleTileCount',
    'tileOrigin',
    'tileMap',
    'atlasPackSide',
    'mosaicOrigin',
    'tileSize',
    'wrapY',
    'dataOffsetY',
    'dataHeight',
    'wrapDataTilesY',
    'mean',
    'planeSize',
]);

/** The height bake's quad: the whole target. */
const BAKE_VERTEX_GLSL = `
precision highp float;
in vec3 position;
void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * The height bake: texel (i, j) = mesh point (i, j); its height and its four
 * neighbours one mosaic pixel away, found as the atlas vertex shader finds them.
 */
const BAKE_FRAGMENT_GLSL = `
precision highp float;
precision highp int;
${ATLAS_UNIFORMS_GLSL}
uniform float mean;
uniform float planeSize;
uniform float meshGrid;
layout(location = 0) out vec4 bakedHeights;
layout(location = 1) out vec4 bakedDown;
${ATLAS_SAMPLE_GLSL}
void main() {
    vec2 uv = floor(gl_FragCoord.xy) / meshGrid;
    vec2 mosaic = vec2(mosaicOrigin.x + uv.x * planeSize, mosaicOrigin.y + (1.0 - uv.y) * planeSize);
    bakedHeights = vec4(
        sampleAtlas(mosaic),
        sampleAtlas(mosaic + vec2(-1.0, 0.0)),
        sampleAtlas(mosaic + vec2(1.0, 0.0)),
        sampleAtlas(mosaic + vec2(0.0, -1.0))
    );
    bakedDown = vec4(sampleAtlas(mosaic + vec2(0.0, 1.0)), 0.0, 0.0, 1.0);
}
`;

/**
 * The globe's sea level as the globe's grown under the camera (setSphereGrowth): its lift above the unit sphere
 * divided by the growth.
 * @param {Object} dem - DEMTileRenderer
 * @returns {number}
 */
function grownSphereRadius(dem) {
    const k = dem._sphereGrowth > 1 ? dem._sphereGrowth : 1;
    return 1 + ((dem.sphereRadius ?? GLOBE_R.dem) - 1) / k;
}

/**
 * The globe's relief: its exaggerations over the globe's growth (setSphereGrowth), so that grown it keeps the plane's
 * metres-to-scene scale, and its sea level as grown. A function, not a method: setElevationExaggeration runs on light
 * fixtures too.
 * @param {Object} dem - DEMTileRenderer
 */
function applySphereRelief(dem) {
    if (dem._baseSphericalRescaleY == null) return;
    const k = dem._sphereGrowth > 1 ? dem._sphereGrowth : 1;
    const surf = dem._surfaceExaggeration ?? dem._elevationExaggeration ?? 1;
    const depth = dem._depthExaggeration ?? surf;
    dem.settings.sphericalRescaleY = (dem._baseSphericalRescaleY * surf) / k; // legacy
    const up = (dem._baseSphericalRescaleY * surf) / k;
    const down = (dem._baseSphericalRescaleY * depth) / k;
    const u = dem.sphereMaterial?.uniforms;
    if (u) {
        u.rescaleYSurface.value = up;
        u.rescaleYDepth.value = down;
        if (u.sphereRadius) u.sphereRadius.value = grownSphereRadius(dem);
    }
    // The globe's patch (the atlas material on the sphere) and its quadtree: the same relief and sea level
    for (const a of [dem._atlasMaterial?.uniforms, dem._globeQuadtree?.material?.uniforms]) {
        if (!a?.globeRadius) continue;
        a.globeRescaleSurface.value = up;
        a.globeRescaleDepth.value = down;
        a.globeRadius.value = grownSphereRadius(dem);
    }
    // The quadtree's culling reads the relief's bounds
    dem._globeQuadtree?.reliefChanged();
}

/**
 * A material's picture placed by longitude and latitude (the globe's patch, the quadtree): its image, opacity, whether
 * the terrain keeps its colours under it, its box (degrees); none: no picture
 * @param {THREE.ShaderMaterial|null|undefined} material
 * @param {{texture: THREE.Texture, opacity: number, bounds: Object|null, keepGround?: boolean}|null} o
 */
function pictureOn(material, o) {
    const u = material?.uniforms;
    if (!u?.overlayTexture) return;
    u.overlayTexture.value = o?.texture ?? null;
    u.overlayOpacity.value = o ? o.opacity : 0.0;
    u.overlayKeepsGround.value = o?.keepGround ? 1.0 : 0.0;
    if (o?.bounds) u.overlayBounds.value.set(o.bounds.west, o.bounds.south, o.bounds.east, o.bounds.north);
}

/**
 * DEMTileRenderer - Streaming tiled DEM visualization
 */
export class DEMTileRenderer extends BaseRenderer {
    /**
     * Create a DEMTileRenderer
     * @param {THREE.Scene} scene - Three.js scene
     * @param {Object} options - Configuration options
     */
    constructor(scene, options = {}) {
        super('dem-tile', scene, options);

        // Configuration
        this.planeSize = options.planeSize || DEFAULT_PLANE_SIZE;
        this.tileSize = options.tileSize ?? DEFAULT_TILE_SIZE;
        this.minZoom = options.minZoom ?? 0;
        this.maxZoom = options.maxZoom ?? 9;
        // Levels each tile format exists at: raw .bin is fetched where it
        // exists (no worker decompression), .lz4 where .bin is absent or fails
        this.formats = options.formats ?? TODAY_FORMATS;
        // The finer elevation sources shown over its own pyramid, finest first (Kaveh 2026-11-24, "One surface,
        // finest wins": setMosaicSources; the quadtree draws them, demMosaic.js)
        this.mosaicSources = [];
        this._sourceFetches = new Map(); // a source tile's fetch in flight, by its key

        // Opt-in fixed snapshot (mosaic) size, in texels per side.
        //
        // Auto mode otherwise pins planeSize to DEFAULT_PLANE_SIZE (2048).
        // A host that needs a larger fixed mosaic — the bathymetric flight
        // spin-off, which displays far more geography per view than the
        // main viewport — sets this instead of the 2048 default.  It is
        // deliberately a FIXED size, not an adaptive one: variable
        // planeSize previously made some zoom levels unreachable (see
        // _computeOptimalSnapshotSize).
        //
        // null for every existing caller, which leaves _computeOptimalSnapshotSize
        // byte-for-byte unchanged for them.  Must be a power of two >= 256;
        // anything else is rejected and falls back to the default.
        // Opt-in: release the CPU snapshot buffer while the GPU atlas path
        // is active.  On that path the shader samples tileAtlas and never
        // reads snapshotRawData, yet it stays resident — planeSize² Float32,
        // i.e. 1 GB at a 16384 mosaic.  Off by default so every existing
        // caller keeps the buffer permanently allocated as before.
        this._releaseSnapshotOnAtlas = options.releaseSnapshotOnAtlas === true;
        // Opt-in: a render with many tiles to fetch first fetches and shows a
        // coarser level's few (Kaveh 2026-11-13, "Level 5, coarse first").
        this._coarseFirst = options.coarseFirst === true;
        // Opt-in: the mesh's heights baked at each atlas commit, read by the
        // atlas vertex shader (_bakeMeshHeights; Kaveh 2026-11-13, "Bake the heights")
        this._bakeHeights = options.bakeHeights === true;
        // Opt-in: on the globe the plane's engine draws the data viewport's box,
        // its mesh's points placed on the sphere (Kaveh 2026-11-15, "A: patch
        // over the box"), wherever the GPU atlas draws; the whole-sphere mesh
        // otherwise. _patch: the globe drawn so now (setProjection)
        this._globePatch = options.globePatch === true;
        this._patch = false;
        // The globe's Acceleration Structure (Kaveh 2026-11-20): 'patch' (Visible Patch, above) or 'quadtree' (GEBCO's
        // own tiles by distance, GlobeQuadtree.js), wherever the GPU atlas draws; _quadtree: the globe drawn so now
        this._globeStructure = options.globeStructure === 'quadtree' ? 'quadtree' : 'patch';
        // The plane's (Kaveh 2026-11-20, phase 5, "Quadtree on the plane too"): 'patch' (its one-level window, the
        // plane's engine) or 'quadtree' (the same nodes laid flat); _quadtree: the projection shown drawn so now
        this._planeStructure = options.planeStructure === 'quadtree' ? 'quadtree' : 'patch';
        this._quadtree = false;
        this._globeQuadtree = null;
        // The plane's mesh waits for its next tiles after the quadtree drew (_setQuadtree)
        this._planeStale = false;
        // The patch has shown a level since it was set: its next levels without the ladder's middle steps
        // (_renderTilesAtlas; Kaveh 2026-11-19, "Cut the cost now")
        this._patchShown = false;
        // The box the globe's patch draws, as the engine's view (DemLayer: east past 180° across it): its tiles alone
        // are fetched (_patchTileBox)
        this._patchView = null;
        // The draped picture of each projection (setOverlayTexture, setGlobeOverlay): the patch shows the globe's
        this._planeOverlay = null;
        this._globeOverlay = null;
        // The picture recoloured on another ramp (setOverlayRecolour, pictureScale.js): its scale, its slot
        this._overlayRecolour = [0, 0];

        const pinnedSnapshot = options.snapshotSize;
        this._pinnedSnapshotSize =
            Number.isFinite(pinnedSnapshot) &&
            pinnedSnapshot >= 256 &&
            (pinnedSnapshot & (pinnedSnapshot - 1)) === 0
                ? pinnedSnapshot
                : null;

        // Coordinate scale factor to align with VolumeRenderer
        // Default 1.0 keeps original coordinates, 1/planeSize normalizes to [-0.5, 0.5]
        this.coordinateScale = options.coordinateScale || 1.0;

        // State
        this.zoom = options.initialZoom ?? 3;
        this.offset = { x: 0, y: 0 };
        this.metadata = null;

        // Visualization settings
        this.settings = {
            wireframe: false,
            useGPU: true,
            rescaleY: 1.0,
            sphericalRescaleY: 8.333e-8, // Same as WORLD_Y_PER_METER for visual parity
            stdDevMult: 3.0,
            filter: 'linear',
            topography: true,
            bathymetry: true,
            opacity: 1.0,
            // Shading / lighting — 0=unlit 1=lambert 2=phong 3=blinn-phong 4=anisotropic
            shadingModel: 0, // default: unlit
            ambient: 0.25,
            diffuseIntensity: 0.85,
            specularIntensity: 0.6,
            specularColor: [1.0, 1.0, 1.0],
            shininess: 55.0,
            glossiness: 0.43,
            fresnelBoost: 0.5,
            roughness: 0.4,
            anisotropy: 0.5,
            anisoRotation: 0.0,
            aoIntensity: 0.25,
            lightAzimuth: 315.0, // degrees, NW = classic cartographic hillshade
            lightElevation: 45.0, // degrees above horizon
            // 'sun': Azimuth from north, Elevation above the (data viewport centre's) horizon; 'camera': the light
            // rides with the camera, Azimuth on screen (0 up, 90 right), Elevation from the screen towards the camera
            // (Kaveh 2026-11-16, Lighting Mode: the app's DEM layers start From Camera, DemLayer)
            lightingMode: 'sun',
            samplingMode: 0, // 0=per-vertex 1=per-fragment
        };

        // Elevation exaggeration multiplier (1.0 = default, user-adjustable per layer)
        this._elevationExaggeration = 1.0;
        this._baseRescaleY = null; // set after metadata load
        this._baseSphericalRescaleY = null; // set after metadata load

        // Gradient stops until the metadata names its own
        this.gradientStops = ELEVATION_STOPS.map((s) => ({ ...s }));

        // Worker pool for tile decompression
        this.workerPool = null;

        // Worker pool, tile cache and GPU atlas shared by every DEM of a host
        // (DEMEngine), else this renderer's own.
        this._engine = options.engine || null;
        this._cacheAutoScaleTimer = null;
        if (this._engine) {
            this._engine.acquire(this);
            this.tileCache = this._engine.tileCache;
        } else {
            // Tile cache (adaptive sizing based on device memory)
            this._initialCacheSize = this._computeInitialCacheSize();
            this.tileCache = new LRUCache(this._initialCacheSize, {
                onEvict: (key, tile) => {
                    if (tile && tile.floatData) {
                        tile.floatData = null;
                    }
                },
            });
        }

        // Geometries and materials (planar)
        this.planeGeometry = null;
        this.planeMaterial = null;
        this.planeMesh = null;
        this.displacementTexture = null;
        this.gradientTexture = null;

        // Spherical projection
        this.sphereGeometry = null;
        this.sphereMaterial = null;
        this.sphereMesh = null;
        this._sphereTessellation = 3; // default level (256×128), while planar
        this._sphereDetailChosen = false; // a level set: the globe keeps it (GLOBE_TESSELLATION until then)
        this._geoClippingEnabled = false; // disabled by default — viewport clipping handles bounds
        this.projection = 'planar';
        this.sphereRadius = GLOBE_R.dem;
        // How many times the globe is grown under the camera (setSphereGrowth): its relief and lift divided by it
        this._sphereGrowth = 1;
        // The globe's data viewport centre's frame (setSunFrame): the light's azimuth and elevation are measured from
        // its horizon; north up at 0°E 0°N until the app sets it
        this._sunFrame = new THREE.Quaternion();
        this.camera = null;
        this._loadingGlobe = false;
        this._datasetVisible = true; // Track outliner visibility state
        this._globeDisplacementTexture = null; // Separate globe texture (never shared with planar)
        this._globePlaneSize = 0; // Actual texture size of globe displacement texture
        this._globeZoom = null; // Globe zoom level (null = use max available)
        this._pendingGlobeReload = false; // Flag for queued globe reload

        // Planar tessellation — independent of data resolution (planeSize).
        // Constructor option avoids allocating the default 2047-segment geometry
        // only to immediately replace it with setPlanarTessellation.
        this._planarSegments = options.planarSegments ?? DEFAULT_PLANE_SIZE - 1;
        this._geoPhysSize = null; // actual physical dims of current PlaneGeometry

        // Raw data buffer
        this.snapshotRawData = null;
        this.currentAssembledData = null;
        this.currentAssembledSize = 0;

        // Assembly reuse (publishCachedCPUView).  Panning inside an
        // unchanged tile range re-derives an identical assembly, so the
        // fill(NaN) + per-tile copy is pure waste — only the sampling
        // window moves.  _assemblyKey records what the buffer currently
        // holds; _assemblyBuf pins the exact array it was built in, so any
        // other path that REPLACES the buffer invalidates the cache for
        // free (identity check).  Paths that overwrite the same buffer
        // in place must clear _assemblyKey explicitly.
        this._assemblyKey = null;
        this._assemblyBuf = null;

        // Monotonic tile-arrival counter.  Bumped wherever a decoded tile
        // enters tileCache, so a cached assembly is invalidated as soon as
        // any new tile could change it.
        this._tileEpoch = 0;

        // Atlas tile→layer indirection map, as a lookup TEXTURE rather than
        // shader uniform arrays.  The arrays were fixed at 256 entries, so
        // any view needing more visible tiles fell back to the CPU assembly
        // path — a hard cliff at mosaics above 4096 (17×17 = 289 tiles).
        // A texture has no such bound: the only remaining limit is how many
        // tiles the atlas can hold at once (maxLayers).
        // Layout matches the JS flat index exactly: width = tilesX,
        // height = tilesY, texel (gx, gy) at fi = gy * tilesX + gx.
        // RGBA32F channels: r = tileLayer, g = parentLayer, b = parentZoomDiff.
        this._tileMapTex = null;
        this._tileMapData = null;
        this._tileMapW = 0;
        this._tileMapH = 0;

        // Tile assembly origin (for proper sampling)
        this.assemblyOriginX = 0;
        this.assemblyOriginY = 0;

        // Manual alignment adjustment (in source pixels, positive = shift east/south)
        // Use for fine-tuning alignment with coastlines
        this.alignmentOffset = { x: 0, y: 0 };

        // Dynamic snapshot resolution
        this._maxTextureSize = MEMORY_CAPS.demTexturePx;
        this._lastResolutionChangeTime = 0;

        // Mini-map canvas
        this.miniMapCanvas = null;
        this.miniMapCtx = null;

        // Statistics
        this.minZ = 0;
        this.maxZ = 0;

        // Track the offset at which tiles were last rendered (for smooth mesh positioning)
        this._renderedOffset = null; // null = not yet initialized

        // Opt-in: snap mosaicOrigin to the vertex sampling stride
        // (planeSize / _planarSegments) instead of the nearest integer pixel.
        // This keeps the vertex sampling grid phase-locked across atlas
        // commits, eliminating relief alternation from sub-grid aliasing.
        // Default false preserves standard integer rounding for all callers.
        this._latticeAlignedPan = false;

        // Opt-in: continuous Y wrapping (repeat data from opposite edge).
        // When true, the shader wraps mosaic.y into the data range and
        // the CPU uses canonical source-tile addressing with modular
        // grid indexing.  Default false preserves standard clamped Y.
        this._wrapLatitude = false;

        // Track the viewport range at which tiles were last rendered (for smooth zoom)
        this._renderedViewportRange = { lon: 0, lat: 0 };
        this._currentViewportRange = null;

        // Optional callback invoked after tiles are rendered (for resetting mesh position)
        this.onTilesRendered = null;

        // Callback invoked after a successful tile render commit. Used by
        // drape-mode WMS overlays to composite atomically with the DEM.
        this.onRenderComplete = null;

        // Render versioning — prevents stale async renders from completing
        this._renderVersion = 0;

        // Stable-target support: when _targetLocked is true (standalone
        // flight opt-in), dem.zoom is the intentional target authority and
        // is NOT re-derived on pan.  Only viewScale change or fresh init
        // may re-evaluate.  _atlasCommitDirty flags that cached tile
        // arrivals need publication via updateAtlasView.
        this._targetLocked = false;
        this._atlasCommitDirty = false;
        this._ghostRefetchTimer = null;

        // Settle debounce for tile rendering:
        // - One-shot (>100ms since last call): fires in 16ms
        // - Burst (held keys): settle timer fires 150ms after last call.
        //   During active zoom the old texture stays visible (deferred
        //   disposal) and mesh scale adapts every frame — blurry-but-complete,
        //   like Google Maps. No partial renders, no position oscillation.
        this._lastRenderRequest = 0;
        this._renderTimer = null;
        this._settleTimer = null;

        // GPU Tile Atlas — zero-CPU-assembly rendering via TEXTURE_2D_ARRAY.
        // Initialized in setGLContext() when WebGL2 is detected.
        this.useAtlas = false;
        this._tileAtlas = null;
        this._cpuMaterial = null; // Reference to CPU-path material (for fallback)
        this._lodBuffer = null; // Reusable buffer for LOD upsampling (avoids alloc per tile)
        this._failedTiles = new Set(); // Cache keys confirmed absent (404/410) — never re-fetch at this zoom
        this._tileRetryCount = new Map(); // key → count for transient failures (bounded retry)
        this._inFlightFetches = new Map(); // URL → Promise<ArrayBuffer|null> — dedup concurrent fetches
        this._lifetimeAbort = new AbortController(); // cancelled on dispose — kills physical HTTP requests

        log.info('DEMTileRenderer created');
    }

    /**
     * Initialize the renderer
     */
    init() {
        this.initBase();

        // Create plane geometry
        this._createPlaneGeometry();

        // Create shader material
        this._createMaterial();

        // Create mesh (single plane or tiled group for Firefox compat)
        this.planeMesh = this._createPlaneMesh();
        this.planeMesh.rotation.x = -Math.PI / 2;
        this.planeMesh.name = 'dem-plane';

        // Horizontal (scale.x/y) folds in coordinateScale so world extent =
        // planeSize × scale = 1. Vertical (scale.z → world Y after −π/2
        // rotation about X) is pinned to 1.0 so metres→world-Y collapses to
        // `rescaleY` alone, independent of planeSize/viewport (depth-glue).
        if (this.coordinateScale !== 1.0) {
            this.planeMesh.scale.set(this.coordinateScale, this.coordinateScale, 1.0);
            log.info('DEM plane scaled by:', this.coordinateScale);
        }

        this.addToScene(this.planeMesh);

        // Create spherical geometry, material, and mesh
        this._createSphericalGeometry();
        this._createSphericalMaterial();
        this.sphereMesh = new THREE.Mesh(this.sphereGeometry, this.sphereMaterial);
        this.sphereMesh.name = 'dem-sphere';
        this.sphereMesh.visible = false; // starts in planar mode
        this.sphereMesh.frustumCulled = false;
        this.addToScene(this.sphereMesh);

        // Initialize worker pool
        this._initWorkerPool();

        // Initialize raw data buffer.  Atlas-first hosts allocate it lazily
        // via _ensureSnapshotBuffer() only if something falls back to CPU
        // assembly — at a 32768 mosaic this would be a 4 GB TypedArray.
        this.snapshotRawData = this._releaseSnapshotOnAtlas
            ? null
            : new Float32Array(this.planeSize * this.planeSize);

        // Create gradient texture
        this._updateGradientTexture();

        // Start adaptive cache auto-scaling (every 30s); a shared engine scales its own
        if (!this._engine) this._cacheAutoScaleTimer = setInterval(() => this._autoscaleCache(), 30000);

        this.state = RendererState.READY;
        log.info('DEMTileRenderer initialized');
    }

    /**
     * Initialize worker pool for tile decompression
     * @private
     */
    _initWorkerPool() {
        if (this._engine) {
            this.workerPool = this._engine.workerPool;
            return;
        }
        // Use root-level lz4Worker.js which has correct paths to LZ4 WASM bundle
        const workerUrl = new URL('../../../lz4Worker.js', import.meta.url).href;
        const threadCount = workerCount();
        this.workerPool = new WorkerPool(workerUrl, threadCount);
        log.info(`WorkerPool initialized with ${threadCount} workers`);
    }

    /**
     * Compute initial cache size based on device memory
     * @returns {number} Max tile count clamped to [200, 4000]
     * @private
     */
    _computeInitialCacheSize() {
        const budget = MEMORY_CAPS.demTileCache;
        const deviceMemGB = navigator.deviceMemory || budget.defaultDeviceMemoryGB;
        // Each tile is tileSize^2 * 4 bytes (Float32)
        const bytesPerTile = this.tileSize * this.tileSize * 4;
        const maxTiles = Math.floor((deviceMemGB * budget.deviceMemoryShare * 1024 * 1024 * 1024) / bytesPerTile);
        const clamped = Math.max(budget.minTiles, Math.min(budget.maxTiles, maxTiles));
        log.info(`Adaptive cache: deviceMemory=${deviceMemGB}GB, maxTiles=${clamped}`);
        return clamped;
    }

    /**
     * Auto-scale cache based on JS heap pressure
     * @private
     */
    _autoscaleCache() {
        if (!performance.memory) return;

        const used = performance.memory.usedJSHeapSize;
        const limit = performance.memory.jsHeapSizeLimit;
        const usage = used / limit;
        const currentMax = this.tileCache.maxSize;

        if (usage > 0.8) {
            const newMax = Math.max(200, Math.floor(currentMax * 0.8));
            if (newMax !== currentMax) {
                this.tileCache.setMaxSize(newMax);
                log.info(`Cache shrunk: heap ${(usage * 100).toFixed(0)}%, ${currentMax} -> ${newMax} tiles`);
            }
        } else if (usage < 0.5) {
            const newMax = Math.min(this._initialCacheSize, Math.floor(currentMax * 1.1));
            if (newMax !== currentMax) {
                this.tileCache.setMaxSize(newMax);
                log.info(`Cache grown: heap ${(usage * 100).toFixed(0)}%, ${currentMax} -> ${newMax} tiles`);
            }
        }
    }

    /**
     * Store GL context for querying max texture size.
     * When a WebGLRenderer is provided, also initializes the GPU tile atlas
     * if WebGL2 is available.
     * @param {WebGLRenderingContext} gl
     * @param {THREE.WebGLRenderer} [renderer]
     */
    setGLContext(gl, renderer) {
        if (gl) {
            this._maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
            log.info(`GL MAX_TEXTURE_SIZE: ${this._maxTextureSize}`);
        }
        // The height bake renders with it (_bakeMeshHeights)
        if (renderer) this._webgl = renderer;
        if (renderer && !this._tileAtlas && supportsAtlas(renderer)) {
            this._initAtlas(renderer);
        }
    }

    /**
     * Initialize GPU tile atlas for zero-CPU-assembly planar rendering.
     * @param {THREE.WebGLRenderer} renderer
     * @private
     */
    _initAtlas(renderer) {
        try {
            // Visible tile count this renderer will demand: the range spans
            // a partial row and column, so one more than the mosaic divides
            // into. TileAtlas packs multiple tiles per layer if that exceeds
            // GL_MAX_ARRAY_TEXTURE_LAYERS; it stays unpacked otherwise.
            const perSide = Math.floor(this.planeSize / this.tileSize) + 1;
            if (this._engine) {
                this._tileAtlas = this._engine.atlasFor(renderer, perSide * perSide);
                if (!this._tileAtlas) throw new Error('shared atlas unavailable');
            } else {
                this._tileAtlas = new TileAtlas(renderer, this.tileSize, 2048, perSide * perSide);
                this._tileAtlas.initGL();
                // Made again, empty, after a WebGL context loss (the shared one: DEMEngine)
                this._tileAtlas.onRestored = () => this.gpuRestored();
            }

            // Create atlas material and swap it in
            this._cpuMaterial = this.planeMaterial;
            this._createAtlasMaterial();
            this.planeMaterial = this._atlasMaterial;

            // Update mesh material (single mesh or tiled group)
            if (this.planeMesh) {
                if (this.planeMesh.isMesh) {
                    this.planeMesh.material = this.planeMaterial;
                } else if (this.planeMesh.isGroup) {
                    this.planeMesh.traverse((child) => {
                        if (child.isMesh) child.material = this.planeMaterial;
                    });
                }
            }

            this.useAtlas = true;
            this._atlasWanted = true;
            log.info(`GPU Tile Atlas enabled (${this._tileAtlas.maxLayers} layers) — toggle: setUseAtlas(false)`);
        } catch (err) {
            log.warn('GPU Tile Atlas init failed:', err.message);
            this._tileAtlas = null;
            this.useAtlas = false;
        }
    }

    /**
     * Toggle GPU tile atlas on/off at runtime. Swaps mesh material accordingly.
     * Console: `APP.demRendererGEBCO.setUseAtlas(false)`
     * @param {boolean} enabled
     */
    setUseAtlas(enabled) {
        if (!this._tileAtlas || !this._cpuMaterial || !this._atlasMaterial) return;
        // The choice (the GPU Atlas row); useAtlas is the path a render took
        this._atlasWanted = !!enabled;
        this.useAtlas = !!enabled;
        const mat = this.useAtlas ? this._atlasMaterial : this._cpuMaterial;
        this.planeMaterial = mat;
        if (this.planeMesh) {
            if (this.planeMesh.isMesh) {
                this.planeMesh.material = mat;
            } else if (this.planeMesh.isGroup) {
                this.planeMesh.traverse((c) => {
                    if (c.isMesh) c.material = mat;
                });
            }
        }

        if (this.useAtlas) {
            // Re-entering atlas: clear stale layer mappings so the shader
            // doesn't use tiles from the previous ON session at wrong grid
            // positions. Tiles are re-uploaded from tileCache on demand.
            // A shared atlas holds other DEMs' tiles: keep it.
            if (!this._engine) this._tileAtlas.clear();
            this._atlasFilled = 0;
        } else {
            this._tileAtlas.unpin(this);
            // Switching to CPU path — reset assembled buffer so
            // _renderTilesInternal rebuilds it at the correct size/zoom.
            this.currentAssembledData = null;
            this.currentAssembledSize = 0;
            this.displacementTexture = null;

            // Sync uniforms that external setters may have updated on
            // _atlasMaterial while it was the active planeMaterial.
            const au = this._atlasMaterial.uniforms;
            const cu = this._cpuMaterial.uniforms;
            cu.rampTexture.value = this.gradientTexture;
            cu.debugRampStops.value = au.debugRampStops.value;
            cu.clippingValues.value = au.clippingValues.value.slice();
            cu.contourEnabled.value = au.contourEnabled.value;
            cu.contourInterval.value = au.contourInterval.value;
            cu.contourMajorInterval.value = au.contourMajorInterval.value;
            cu.contourOpacity.value = au.contourOpacity.value;
            cu.viewportClipEnabled.value = au.viewportClipEnabled.value;
            cu.circularClipEnabled.value = au.circularClipEnabled.value;
            cu.circularClipCenter.value.copy(au.circularClipCenter.value);
            cu.circularClipRadius.value = au.circularClipRadius.value;
            // Sync shading uniforms
            cu.shadingModel.value = au.shadingModel.value;
            cu.uAmbient.value = au.uAmbient.value;
            cu.uDiffuseIntensity.value = au.uDiffuseIntensity.value;
            cu.uSpecularIntensity.value = au.uSpecularIntensity.value;
            cu.uShininess.value = au.uShininess.value;
            cu.uAoIntensity.value = au.uAoIntensity.value;
            cu.uLightAzimuth.value = au.uLightAzimuth.value;
            cu.uLightElevation.value = au.uLightElevation.value;
            cu.uLightFromCamera.value = au.uLightFromCamera.value;
        }

        log.info(`GPU Tile Atlas ${this.useAtlas ? 'enabled' : 'disabled'}`);
        // On the globe the patch (or the quadtree) comes and goes with the atlas (the whole sphere without it), on the
        // plane its quadtree (the plane's engine without it); its host re-places it
        if (this._patch !== this.drawsPatch() || this._quadtree !== this.drawsQuadtree()) {
            this.setProjection(this.projection);
            this.onPatchChanged?.(this._patch);
        }
        this.renderTiles();
    }

    /**
     * Lightweight material swap between atlas and CPU shaders.
     * Used by _renderTilesAtlas when the tile count exceeds the 256-slot
     * uniform limit (zoom ≥ 5 on full-globe viewport) and the CPU path
     * must take over.  When the atlas can handle the tile count again
     * (e.g. user zooms back in), the atlas material is restored.
     *
     * Unlike setUseAtlas(), this does NOT clear caches or trigger a render —
     * it is safe to call inside an in-flight render cycle.
     * @param {boolean} atlas - true = atlas material, false = CPU material
     * @private
     */
    _ensurePlanarMaterial(atlas) {
        const target = atlas ? this._atlasMaterial : this._cpuMaterial;
        if (!target || this.planeMaterial === target) return;

        // Sync shared uniforms atlas → CPU so gradient/clipping aren't stale
        if (!atlas && this._atlasMaterial) {
            this._tileAtlas?.unpin(this); // no longer shows atlas tiles
            const au = this._atlasMaterial.uniforms;
            const cu = this._cpuMaterial.uniforms;
            cu.rampTexture.value = this.gradientTexture;
            cu.debugRampStops.value = au.debugRampStops.value;
            const cv = au.clippingValues.value;
            cu.clippingValues.value = Array.isArray(cv) ? cv.slice() : cv;
            cu.contourEnabled.value = au.contourEnabled.value;
            cu.contourInterval.value = au.contourInterval.value;
            cu.contourMajorInterval.value = au.contourMajorInterval.value;
            cu.contourOpacity.value = au.contourOpacity.value;
            cu.viewportClipEnabled.value = au.viewportClipEnabled.value;
            cu.circularClipEnabled.value = au.circularClipEnabled.value;
            cu.circularClipCenter.value.copy(au.circularClipCenter.value);
            cu.circularClipRadius.value = au.circularClipRadius.value;
        }

        this.planeMaterial = target;
        this.useAtlas = atlas;
        if (this.planeMesh) {
            if (this.planeMesh.isMesh) {
                this.planeMesh.material = target;
            } else if (this.planeMesh.isGroup) {
                this.planeMesh.traverse((c) => {
                    if (c.isMesh) c.material = target;
                });
            }
        }
    }

    /**
     * Lightweight atlas uniform update — rebuilds scratch tile/parent maps
     * from current offset/zoom and commits uniforms atomically.
     * Returns false when too many tiles are missing (caller falls back to
     * the throttled renderTiles which fetches).
     *
     * When opts.withParents is true (stable-target opt-in), missing target
     * tiles are backed by parent-atlas sub-quadrant sampling, ghosts are
     * cleaned up for active refetch, and the 50% fill threshold is bypassed.
     * This mode is the single coherent atlas-map commit owner for both
     * immediate target-domain publication and progressive tile arrivals.
     *
     * @param {{ withParents?: boolean }} [opts]
     * @returns {boolean}
     */
    updateAtlasView(opts) {
        if (!this.useAtlas || !this._tileAtlas || !this.metadata || this._disposed) return false;
        // Auto-consume dirty state: when _targetLocked and tiles have arrived
        // since the last commit, the normal call auto-enables withParents so
        // the commit uses parent fallback for still-missing tiles.
        const withParents = opts?.withParents === true || (this._targetLocked && this._atlasCommitDirty);

        const ts = this.tileSize;
        const ox = this.offset.x;
        const oy = this.offset.y;
        const ps = this.planeSize;
        const z = this.zoom;

        // Mosaic scale + alignment (needed early for snapped tile range)
        if (this._mosaicScaleZoom !== z) {
            this._mosaicScaleCached = (ts * (1 << z)) / this.metadata.width;
            this._mosaicScaleZoom = z;
        }
        const ms = this._mosaicScaleCached;
        const ax = Math.round(this.alignmentOffset.x * ms);
        const ay = Math.round(this.alignmentOffset.y * ms);
        const moX = this._snapMosaicOrigin(-ox + ax);
        const moY = this._snapMosaicOrigin(-oy + ay);

        // Visible tile range.  When lattice-aligned, derive from the snapped
        // mosaicOrigin (shader samples mosaicOrigin..mosaicOrigin+planeSize
        // including the UV=1 endpoint).  Otherwise keep original offset-based
        // range to preserve ordinary PRISM behaviour.
        const numTiles = 1 << z; // 2^zoom
        let sX, eX, sY, eY;
        if (this._latticeAlignedPan) {
            sX = Math.floor(moX / ts);
            eX = Math.floor((moX + ps) / ts);
            sY = Math.floor(moY / ts);
            eY = Math.floor((moY + ps) / ts);
        } else if (this._patch) {
            ({ sX, eX, sY, eY } = this._patchTileRange(moX, moY));
        } else {
            sX = Math.floor(-ox / ts);
            eX = Math.floor((ps - ox - 1) / ts);
            sY = Math.floor(-oy / ts);
            eY = Math.floor((ps - oy - 1) / ts);
        }
        const tilesX = eX - sX + 1;
        const tilesY = eY - sY + 1;
        // The globe's patch reads only its box's tiles (Kaveh 2026-11-19, "Cut the cost now")
        const box = this._patch ? this._patchTileBox(z, sX, eX, sY, eY) : null;

        // Valid tile bounds — cache per zoom (doesn't change within a zoom)
        if (this._validBoundsZoom !== z) {
            const b = calculateValidTileBounds(this.metadata, z, this.maxZoom, ts);
            this._vTxMin = b.validTxMin;
            this._vTxMax = b.validTxMax;
            this._vTyMin = b.validTyMin;
            this._vTyMax = b.validTyMax;
            this._vExists = b.dataExists;
            this._validBoundsZoom = z;
        }

        // Y-wrap: compute data range for canonical tile addressing.
        // tilesY_eff = min(dataTilesY, viewTilesY) keeps slot count bounded.
        // Anchor = first canonical tile in the current view — mod by the
        // full dataTilesY period ensures any tilesY consecutive canonical
        // tiles map to distinct gy values (collision-free).
        const wrapLat = this._wrapLatitude && this._vExists;
        let dataStartTileY, dataTilesY, tilesY_eff, dataOffsetYPx, dataHeightPx, anchorTileY;
        if (wrapLat) {
            dataStartTileY = this._vTyMin;
            dataTilesY = this._vTyMax - this._vTyMin + 1;
            tilesY_eff = Math.min(dataTilesY, tilesY);
            const mosaicSize = ts * numTiles;
            const scaledH = this.metadata.height * ms;
            dataOffsetYPx = (mosaicSize - scaledH) / 2;
            dataHeightPx = scaledH;
            // Viewport-anchored canonical tile for gy origin
            const rawSY = this._mod(sY, numTiles);
            anchorTileY = dataStartTileY + this._mod(rawSY - dataStartTileY, dataTilesY);
        } else {
            tilesY_eff = tilesY;
        }

        const totalSlots = tilesX * tilesY_eff;
        // The indirection map is a texture now, so the old 256-entry
        // uniform-array bound is gone.  What remains is physical: every
        // visible tile needs its own atlas layer.
        const maxSlots = this._tileAtlas?.capacity ?? 256;
        if (totalSlots > maxSlots) return false;

        // Scratch arrays (reuse, fill only used portion — synchronous,
        // never shared across an await boundary).  Grown to fit, never
        // shrunk, so steady-state panning does no allocation.
        if (!this._atlasLayerMap || this._atlasLayerMap.length < totalSlots) {
            this._atlasLayerMap = new Int32Array(totalSlots);
            this._atlasParentLMap = new Int32Array(totalSlots);
            this._atlasParentZDiff = new Int32Array(totalSlots);
        }
        const lm = this._atlasLayerMap;
        const plm = this._atlasParentLMap;
        const pzd = this._atlasParentZDiff;
        // Fill only the used portion
        for (let k = 0; k < totalSlots; k++) {
            lm[k] = -1;
            plm[k] = -1;
            pzd[k] = 0;
        }

        const atlas = this._tileAtlas;
        const cache = this.tileCache.cache; // direct Map access (no LRU touch in fast path)
        const failed = this._failedTiles;
        const folder = this.options.folder || 'dem';
        const vExists = this._vExists;
        const txMin = this._vTxMin,
            txMax = this._vTxMax;
        const tyMin = this._vTyMin,
            tyMax = this._vTyMax;

        let filled = 0,
            needed = 0,
            hasGhosts = false,
            glNotReady = false;

        for (let i = sX; i <= eX; i++) {
            const tileX = ((i % numTiles) + numTiles) % numTiles;
            const gx = i - sX;
            for (let j = sY; j <= eY; j++) {
                let tileY, fi;
                if (wrapLat) {
                    // Canonical source tile: wrap into data range
                    const rawTileY = this._mod(j, numTiles);
                    tileY = dataStartTileY + this._mod(rawTileY - dataStartTileY, dataTilesY);
                    // Viewport-anchored gy: mod by dataTilesY period.
                    // Any tilesY consecutive canonical tiles produce
                    // distinct gy ∈ [0, tilesY-1] (collision-free).
                    const gy = this._mod(tileY - anchorTileY, dataTilesY);
                    fi = gy * tilesX + gx;
                } else {
                    tileY = ((j % numTiles) + numTiles) % numTiles;
                    fi = (j - sY) * tilesX + gx;
                }

                if (!(vExists && tileX >= txMin && tileX <= txMax && tileY >= tyMin && tileY <= tyMax)) continue;

                const cacheKey = `${folder}/${z}/${tileX}/${tileY}`;

                // The globe's patch past its box (out of view, never fetched: _patchTileBox): the tile if the atlas
                // holds it, else its parent; not needed
                if (box && (i < box.startX || i > box.endX || j < box.startY || j > box.endY)) {
                    const layer = atlas.tileToLayer.get(cacheKey);
                    if (layer !== undefined && layer >= 0) lm[fi] = layer;
                    else if (withParents) this._findParentInAtlas(tileX, tileY, fi, plm, pzd, z);
                    continue;
                }

                // Failed tiles: parent fallback in withParents mode, a hole
                // without a parent (no data there); skip entirely in fast
                // path (shader returns mean).
                if (failed.has(cacheKey)) {
                    if (withParents) {
                        needed++;
                        this._findParentInAtlas(tileX, tileY, fi, plm, pzd, z);
                        if (plm[fi] < 0) lm[fi] = this._noDataLayer();
                    }
                    continue;
                }

                needed++;
                // Atlas lookup (no LRU age bump in fast path — lightweight)
                const layer = withParents
                    ? atlas.getLayer(cacheKey)
                    : atlas.tileToLayer.get(cacheKey);
                if (layer !== undefined && layer >= 0) {
                    lm[fi] = layer;
                    filled++;
                } else {
                    // Try tile cache → atlas upload
                    const cachedEntry = cache.get(cacheKey);
                    if (cachedEntry?.floatData) {
                        const l = atlas.upload(cacheKey, cachedEntry.floatData);
                        if (l >= 0) {
                            lm[fi] = l;
                            filled++;
                        } else {
                            // GL not ready (-1) — cached data is usable once
                            // GL initializes; retain dirty for bounded retry.
                            glNotReady = true;
                            if (withParents) {
                                this._findParentInAtlas(tileX, tileY, fi, plm, pzd, z);
                            }
                        }
                    } else if (withParents) {
                        // Ghost (cached key, no floatData, evicted from atlas)
                        // or not yet fetched — parent fallback now, queue refetch.
                        if (cachedEntry && !cachedEntry.floatData) {
                            this.tileCache.delete(cacheKey);
                            hasGhosts = true;
                        }
                        this._findParentInAtlas(tileX, tileY, fi, plm, pzd, z);
                    }
                    // fast path (no withParents): keep -1, shader returns mean
                }
            }
        }

        // Fast path: bail if <50% filled — let full render fetch missing tiles.
        // withParents: always commit (parent fallback covers gaps).
        if (!withParents && needed > 0 && filled < needed >>> 1) return false;

        // Ghost cleanup: schedule a bounded refetch so stationary
        // convergence resolves ghost entries without observer sync.
        if (hasGhosts && !this._ghostRefetchTimer) {
            this._ghostRefetchTimer = setTimeout(() => {
                this._ghostRefetchTimer = null;
                if (!this._disposed) this.renderTiles();
            }, 300);
        }

        // Commit to uniforms (write directly, no .set() copy for scalar/vec2)
        const u = this.planeMaterial.uniforms;
        // Atlas samplers are bound further down, once per slice — the atlas
        // is several array textures now, not one.
        u.visibleTileCount.value.x = tilesX;
        u.visibleTileCount.value.y = wrapLat ? tilesY_eff : tilesY;
        u.tileOrigin.value.x = sX;
        u.tileOrigin.value.y = wrapLat ? anchorTileY : sY;
        // Y-wrap uniforms
        if (u.wrapY) {
            u.wrapY.value = wrapLat ? 1.0 : 0.0;
            u.dataOffsetY.value = wrapLat ? dataOffsetYPx : 0.0;
            u.dataHeight.value = wrapLat ? dataHeightPx : ts * numTiles;
            u.wrapDataTilesY.value = wrapLat ? dataTilesY : 1.0;
        }
        // Publish the indirection map as a texture.  Dimensions track the
        // visible grid exactly, so the shader can texelFetch(gx, gy) and
        // the JS flat index (gy * tilesX + gx) addresses the same texel.
        const mapW = tilesX;
        const mapH = wrapLat ? tilesY_eff : tilesY;
        if (!this._tileMapTex || this._tileMapW !== mapW || this._tileMapH !== mapH) {
            if (this._tileMapTex) this._tileMapTex.dispose();
            this._tileMapData = new Float32Array(mapW * mapH * 4);
            this._tileMapTex = new THREE.DataTexture(
                this._tileMapData, mapW, mapH, THREE.RGBAFormat, THREE.FloatType);
            this._tileMapTex.minFilter = THREE.NearestFilter;
            this._tileMapTex.magFilter = THREE.NearestFilter;
            this._tileMapTex.generateMipmaps = false;
            this._tileMapTex.flipY = false;
            this._tileMapW = mapW;
            this._tileMapH = mapH;
            this.trackDisposable(this._tileMapTex);
        }
        // Other DEMs upload into a shared atlas: keep the tiles shown here.
        if (this._engine) atlas.pin(this, [lm, plm], totalSlots);
        const tm = this._tileMapData;
        for (let k = 0; k < totalSlots; k++) {
            const o = k * 4;
            tm[o] = lm[k];
            tm[o + 1] = plm[k];
            tm[o + 2] = pzd[k];
        }
        this._tileMapTex.needsUpdate = true;
        u.tileMap.value = this._tileMapTex;

        // Atlas commit succeeded: the CPU snapshot buffer is dead weight
        // until something falls back to CPU assembly, which re-creates it
        // via _ensureSnapshotBuffer().  The visible tile count is fixed for
        // a given mosaic, so this does not oscillate frame to frame.
        if (this._releaseSnapshotOnAtlas && this.snapshotRawData) {
            this.snapshotRawData = null;
        }
        if (u.atlasPackSide) u.atlasPackSide.value = this._tileAtlas?.packSide ?? 1;
        if (u.atlasLayersPerTex && this._tileAtlas) {
            u.atlasLayersPerTex.value = this._tileAtlas.layersPerTexture;
            // Unused samplers must still bind a valid texture or the draw is
            // incomplete; point them at the first slice.
            const texs = this._tileAtlas.textures;
            for (let i = 0; i < 6; i++) {
                const slot = u['tileAtlas' + i];
                if (slot) slot.value = texs[i] ?? texs[0];
            }
        }
        u.tileSize.value = ts;
        u.planeSize.value = ps;

        // Mosaic origin (snapped + aligned, computed early for tile range)
        u.mosaicOrigin.value.x = moX;
        u.mosaicOrigin.value.y = moY;
        // The globe's patch: its points' longitude and latitude at this zoom
        if (u.geoAffine) setGeoAffine(this, u.geoAffine.value, z, ax, ay);

        // The draped overlay follows the ground just committed, in the same task (commitMeshGeo)
        commitMeshGeo(this, this.planeMaterial, moX - ax, moY - ay, z);

        // Sync shared uniforms (mean, stdDev, rescaleY, etc.)
        if (this._updateMaterialUniforms) this._updateMaterialUniforms();

        // Force uniform re-upload (same reasoning as _renderTilesAtlas commit)
        this.planeMaterial.uniformsNeedUpdate = true;

        // The mesh's heights from this commit, read every frame (bakeHeights;
        // optional call: unit tests run this commit on stand-ins without it)
        this._bakeMeshHeights?.();

        // Record rendered state from the committed mosaicOrigin so
        // getOffsetDelta() returns the snapping residual for mesh displacement.
        // _renderedOffset = alignPixels - mosaicOrigin; this identity holds for
        // both integer rounding and lattice-aligned snapping.
        if (!this._renderedOffset) this._renderedOffset = { x: 0, y: 0 };
        this._renderedOffset.x = ax - u.mosaicOrigin.value.x;
        this._renderedOffset.y = ay - u.mosaicOrigin.value.y;
        this._renderedZoom = z;
        // The plane as drawn: a new size shows from its own commit (DemLayer sizes the mesh from it)
        this._renderedPlaneSize = ps;
        if (this._currentViewportRange) {
            this._renderedViewportRange = { ...this._currentViewportRange };
        }
        this._atlasFilled = filled;

        this.needsUpdate = true;
        // GL-not-ready (-1) means cached data couldn't be uploaded yet.
        // Actively mark dirty so the normal lifecycle retries — covers both
        // the case where dirty was already true AND the case where this
        // commit began with dirty=false (e.g., explicit withParents call).
        // The caller's cadence gate (100ms in syncStandaloneDEM) prevents
        // per-frame callback churn.
        if (glNotReady) {
            this._atlasCommitDirty = true;
        } else {
            this._atlasCommitDirty = false;
        }

        // _isSettled: true when no newer request has superseded this commit.
        // Must be set BEFORE callbacks — hosts read settled state to decide
        // whether to schedule further work (e.g., post-fill timers).
        this._isSettled = true;

        // Notify host that tiles have been rendered (mesh position reset, etc.); its mesh may show again
        this._planeStale = false;
        if (this.onTilesRendered) this.onTilesRendered(this);
        if (this.onRenderComplete) this.onRenderComplete(this);

        return true;
    }

    /**
     * Bake the mesh's heights (bakeHeights): one GPU pass writes each mesh
     * point's height and its four neighbours one mosaic pixel away (its
     * normal) into a mesh-sized texture from the atlas just committed; the
     * atlas vertex shader then reads two neighbouring texels a point instead
     * of five scattered atlas lookups every frame. On a plane wider than the
     * mesh (8192 at the world's level 5: one height in four a point) those
     * scattered reads missed the GPU's texture cache, 17 ms a frame (Kaveh
     * 2026-11-13, "Bake the heights"). Same values, read once per commit.
     * Needs float render targets (EXT_color_buffer_float) and a GPU that
     * takes this one (checked once: _bakeRefused); else the shader keeps
     * looking them up.
     * @private
     */
    _bakeMeshHeights() {
        const webgl = this._webgl;
        const atlasMaterial = this._atlasMaterial;
        const grid = this._meshGrid;
        if (!this._bakeHeights || !webgl || !grid || !atlasMaterial || this.planeMaterial !== atlasMaterial) return;
        if (this._bakeRefused || !webgl.extensions?.has?.('EXT_color_buffer_float')) return;
        const size = grid + 1;
        let bake = this._bake;
        if (!bake || bake.size !== size || bake.atlasMaterial !== atlasMaterial) {
            this._disposeBake();
            // Centre, left, right, up; down in the second (red) target
            const target = new THREE.WebGLRenderTarget(size, size, {
                count: 2,
                type: THREE.FloatType,
                format: THREE.RGBAFormat,
                minFilter: THREE.NearestFilter,
                magFilter: THREE.NearestFilter,
                generateMipmaps: false,
                depthBuffer: false,
            });
            target.textures[1].format = THREE.RedFormat;
            // The atlas material's own uniform objects: its commits reach the bake
            const shared = {};
            for (const name of BAKE_SHARED_UNIFORMS) shared[name] = atlasMaterial.uniforms[name];
            const material = new THREE.RawShaderMaterial({
                glslVersion: THREE.GLSL3,
                uniforms: { ...shared, meshGrid: { value: grid } },
                vertexShader: BAKE_VERTEX_GLSL,
                fragmentShader: BAKE_FRAGMENT_GLSL,
                depthTest: false,
                depthWrite: false,
            });
            const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
            quad.frustumCulled = false;
            const scene = new THREE.Scene();
            scene.add(quad);
            const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
            bake = this._bake = { size, target, material, quad, scene, camera, atlasMaterial };
            // Two float outputs in one target are a GPU's choice in WebGL 2: one
            // refusing them would draw nothing into it, the terrain flat without
            // a word. Checked once; refused, the heights stay looked up
            const gl = webgl.getContext();
            const prior = webgl.getRenderTarget();
            webgl.setRenderTarget(target);
            const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
            webgl.setRenderTarget(prior);
            if (status !== gl.FRAMEBUFFER_COMPLETE) {
                this._disposeBake();
                this._bakeRefused = status;
                log.warn(
                    `Height bake refused by this GPU (framebuffer status 0x${status.toString(16)}): heights read per frame`
                );
                return;
            }
        }
        bake.material.uniforms.meshGrid.value = grid;
        const before = webgl.getRenderTarget();
        webgl.setRenderTarget(bake.target);
        webgl.render(bake.scene, bake.camera);
        webgl.setRenderTarget(before);
        const u = atlasMaterial.uniforms;
        u.bakedHeights.value = bake.target.textures[0];
        u.bakedDown.value = bake.target.textures[1];
        u.bakeGrid.value = grid;
        u.useBake.value = 1.0;
    }

    /** The height bake's target, pass and quad freed; the atlas shader looks heights up again. @private */
    _disposeBake() {
        const bake = this._bake;
        this._bake = null;
        const u = this._atlasMaterial?.uniforms;
        if (u?.useBake) {
            u.useBake.value = 0.0;
            u.bakedHeights.value = null;
            u.bakedDown.value = null;
        }
        if (!bake) return;
        bake.target.dispose();
        bake.material.dispose();
        bake.quad.geometry.dispose();
    }

    /**
     * Synchronous cache-only CPU publication.  Re-assembles the snapshot
     * texture from already-cached tiles at the CURRENT offset, without
     * scheduling async fetches.  Bumps _renderVersion to invalidate
     * in-flight async renders (their fetched tiles remain cached; dirty
     * flag is set by the stale-bail path so the cadence loop converges).
     *
     * Used by the flight-opt-in origin-change and zoom-change path when
     * the atlas is not initialised (CPU-only material) and the old
     * snapshot domain would uncover the fixed support circle.
     *
     * Preserves: normal async render cadence and debounce timers,
     * Y-wrap canonical addressing, parent fallback, snapshot sampling
     * and texture commit semantics.  Fires onTilesRendered and
     * onRenderComplete callbacks for host WMS/overlay registration.
     *
     * @returns {boolean} true if publication occurred
     */
    /**
     * Ensure the CPU snapshot buffer exists at the current planeSize.
     *
     * Needed because the atlas path may have released it (see
     * _releaseSnapshotOnAtlas).  Every CPU-assembly entry point calls this
     * first, so a fallback after a release rebuilds transparently.
     * @returns {boolean} false if allocation failed
     * @private
     */
    _ensureSnapshotBuffer() {
        const want = this.planeSize * this.planeSize;
        if (this.snapshotRawData && this.snapshotRawData.length === want) return true;
        try {
            this.snapshotRawData = new Float32Array(want);
            return true;
        } catch {
            log.warn(`Snapshot buffer allocation failed (${this.planeSize}²)`);
            this.snapshotRawData = null;
            return false;
        }
    }

    publishCachedCPUView() {
        if (!this.metadata || !this._ensureSnapshotBuffer()) return false;

        // Invalidate any in-flight async _renderTilesInternal that holds a
        // stale myVersion — prevents it from overwriting this commit with
        // assembly data computed for the old domain.  Fetched tiles remain
        // cached; the normal 500ms cadence will fire a fresh render that
        // picks them up.  Does NOT reset debounce timers.
        this._renderVersion++;

        const renderOffset = { x: this.offset.x, y: this.offset.y };
        const renderZoom = this.zoom;

        const { startX, endX, startY, endY, numTiles } = calculateVisibleTileRange(
            renderZoom, renderOffset, this.planeSize, this.tileSize);

        const { validTxMin, validTxMax, validTyMin, validTyMax, dataExists } = calculateValidTileBounds(
            this.metadata, renderZoom, this.maxZoom, this.tileSize);

        const assembledSize = (endX - startX + 1) * this.tileSize;

        // Resize assembly buffer if needed (same as _renderTilesInternal)
        if (!this.currentAssembledData || this.currentAssembledSize !== assembledSize) {
            try {
                this.currentAssembledData = new Float32Array(assembledSize * assembledSize);
                this.currentAssembledSize = assembledSize;
            } catch { return false; }
        }
        this.assemblyOriginX = startX * this.tileSize;
        this.assemblyOriginY = startY * this.tileSize;

        const dataTilesY = dataExists ? (validTyMax - validTyMin + 1) : 0;
        const wrapY = this._wrapLatitude && dataExists && dataTilesY > 0;
        let yWrapDataOffY = 0, yWrapDataH = 0;
        if (wrapY) {
            const mosaicSize = this.tileSize * (1 << renderZoom);
            const yScale = mosaicSize / this.metadata.width;
            yWrapDataH = this.metadata.height * yScale;
            yWrapDataOffY = (mosaicSize - yWrapDataH) / 2;
        }

        // ── Assembly reuse ───────────────────────────────────────────
        // The assembly depends only on the tile RANGE, the zoom, the
        // buffer size, the wrap mode and which tiles are cached — never on
        // renderOffset, which moves the sampling window further down.  So
        // panning within one tile range re-derives byte-identical content:
        // skip it and go straight to sampling.  This is the difference
        // between O(mosaic²) fill + per-tile copy every call and none.
        //
        // The key covers every input; _tileEpoch covers late tile arrivals;
        // the buffer identity check covers any other path swapping the
        // array out from under us.
        const assemblyKey = `${renderZoom}|${startX}|${startY}|${endX}|${endY}` +
                            `|${assembledSize}|${wrapY ? 1 : 0}|${this._tileEpoch}`;
        const assemblyValid = this._assemblyKey === assemblyKey &&
                              this._assemblyBuf === this.currentAssembledData;

        if (!assemblyValid) {
            this.currentAssembledData.fill(NaN);

            // Cache-only assembly — no fetch, parent fallback for missing tiles
            const folder = this.options.folder || 'dem';
            for (let i = startX; i <= endX; i++) {
                const tileX = this._mod(i, numTiles);
                const localX = (i - startX) * this.tileSize;
                for (let j = startY; j <= endY; j++) {
                    const rawTileY = this._mod(j, numTiles);
                    let tileY = rawTileY;
                    const localY = (j - startY) * this.tileSize;
                    if (wrapY) {
                        tileY = validTyMin + this._mod(rawTileY - validTyMin, dataTilesY);
                    }
                    const tileShouldExist = dataExists &&
                        tileX >= validTxMin && tileX <= validTxMax &&
                        tileY >= validTyMin && tileY <= validTyMax;
                    if (!tileShouldExist) continue;

                    const cacheKey = `${folder}/${renderZoom}/${tileX}/${tileY}`;
                    const cached = this.tileCache.get(cacheKey);
                    if (cached?.floatData) {
                        if (wrapY) {
                            this._copyTileYWrap(tileX, rawTileY, localX, localY,
                                yWrapDataOffY, yWrapDataH);
                        } else {
                            this._copyTileToAssembled(cached.floatData, localX, localY);
                        }
                    } else if (wrapY) {
                        this._copyTileYWrap(tileX, rawTileY, localX, localY,
                            yWrapDataOffY, yWrapDataH);
                    } else {
                        const parentInfo = this._getParentTileData(tileX, tileY, renderZoom);
                        if (parentInfo) {
                            this._copyTileToAssembled(
                                this._upsampleParentTile(parentInfo), localX, localY);
                        }
                    }
                }
            }

            this._assemblyKey = assemblyKey;
            this._assemblyBuf = this.currentAssembledData;
        }   // end assembly rebuild

        // Sample and commit texture
        this._sampleToSnapshot(renderOffset);
        this._updateDisplacementTexture();

        // Record the rounded sampling origin so getOffsetDelta() returns
        // only the sub-pixel residual (same rounding as _sampleToSnapshot).
        this._renderedOffset = {
            x: -Math.round(-renderOffset.x),
            y: -Math.round(-renderOffset.y),
        };
        this._renderedZoom = renderZoom;
        // The plane as drawn (the snapshot just sampled at this size)
        this._renderedPlaneSize = this.planeSize;
        if (this._currentViewportRange) {
            this._renderedViewportRange = { ...this._currentViewportRange };
        }

        // The draped overlay follows the ground just committed: the CPU
        // snapshot's corner is mosaic pixel -_renderedOffset (commitMeshGeo)
        commitMeshGeo(this, this.planeMaterial, -this._renderedOffset.x, -this._renderedOffset.y, renderZoom);

        // Sync shared uniforms (mean, stdDev, rescaleY, etc.)
        if (this._updateMaterialUniforms) this._updateMaterialUniforms();

        this.planeMaterial.uniformsNeedUpdate = true;

        // Consume dirty — cache-only assembly is complete.
        this._atlasCommitDirty = false;

        this._isSettled = true;
        this.needsUpdate = true;

        // Its mesh may show again (hidden after the quadtree drew: _setQuadtree)
        this._planeStale = false;
        if (this.onTilesRendered) this.onTilesRendered(this);
        if (this.onRenderComplete) this.onRenderComplete(this);

        return true;
    }

    /**
     * Sample elevation at mosaic pixel coords directly from tile cache
     * (sampleEntry: tiles remembered by number until the cache changes).
     * O(1) lookup — no assembled buffer needed. Falls back to parent tiles.
     * @param {number} mosaicX — mosaic pixel X at the zoom read
     * @param {number} mosaicY — mosaic pixel Y at the zoom read
     * @param {{level: number, source?: Object|null}|null} [out] — receives the zoom level of the tile read, and under a
     *     mosaic the source drawn there (MosaicSource; null: its own pyramid)
     * @param {number} [zoom] — the level read: the current zoom, or the level the globe's quadtree draws at a point
     *     (DemSample.demValueAt)
     * @returns {number} elevation in metres, or NaN if unavailable
     */
    sampleAtMosaic(mosaicX, mosaicY, out = null, zoom = this.zoom) {
        const ts = this.tileSize;

        // Canonicalize mosaic coordinates into data range (mirrors shader).
        if (this._wrapLatitude) {
            const mosaicSize = ts * (1 << zoom);
            const scale = mosaicSize / this.metadata.width;
            // X wraps at mosaicSize (full longitude period)
            mosaicX = this._mod(mosaicX, mosaicSize);
            // Y wraps within the data band
            const dataH = this.metadata.height * scale;
            const offY = (mosaicSize - dataH) / 2;
            mosaicY = offY + this._mod(mosaicY - offY, dataH);
        }

        // The tile of the zoom read
        const tileX = Math.floor(mosaicX / ts);
        const tileY = Math.floor(mosaicY / ts);
        const cached = sampleEntry(this, zoom, tileX, tileY);
        if (cached?.floatData) {
            const lx = Math.floor(mosaicX) - tileX * ts;
            const ly = Math.floor(mosaicY) - tileY * ts;
            if (lx >= 0 && lx < ts && ly >= 0 && ly < ts) {
                if (out) {
                    out.level = zoom;
                    out.source = drawnSource(cached, ly * ts + lx);
                }
                return cached.floatData[ly * ts + lx];
            }
        }

        // Walk up parent zoom levels
        for (let z = zoom - 1; z >= 0; z--) {
            const scale = Math.pow(2, zoom - z);
            const pmx = mosaicX / scale;
            const pmy = mosaicY / scale;
            const ptx = Math.floor(pmx / ts);
            const pty = Math.floor(pmy / ts);
            const pc = sampleEntry(this, z, ptx, pty);
            if (pc?.floatData) {
                const lx = Math.floor(pmx) - ptx * ts;
                const ly = Math.floor(pmy) - pty * ts;
                if (lx >= 0 && lx < ts && ly >= 0 && ly < ts) {
                    if (out) {
                        out.level = z;
                        out.source = drawnSource(pc, ly * ts + lx);
                    }
                    return pc.floatData[ly * ts + lx];
                }
            }
        }
        return NaN;
    }

    /**
     * Compute optimal snapshot resolution.
     *
     * Planar: fixed 2048. This ensures every tile zoom level (z0-z9) has
     * a unique geographic coverage (halving each step) so none are skipped.
     * Variable planeSize caused z2/z5/z7 to have identical coverage to
     * z3/z6/z8, making them unreachable — zoom jumped 2 levels at each
     * boundary, causing glitches from simultaneous geometry recreation +
     * double mosaicSize jumps. Fixed 2048 also avoids the 64MB GPU upload
     * cost of 4096×4096 that stuttered at z8-z9.
     * @returns {number}
     * @private
     */
    _computeOptimalSnapshotSize() {
        if (this.projection === 'spherical' && !this._patch) {
            return this._computeGlobePlaneSize(this._globeZoom ?? this.getBestGlobeZoom());
        }
        const auto = this._autoPlaneSize();
        // A level above the one the auto plane covers the view at (a level
        // picked in Data Resolution, Auto's floor over a wide view): grow the
        // plane so the tiles cover the view at it, up to the largest plane
        // drawn (getMaxPlaneSize: the tiles the atlas holds). At the auto
        // plane's own level the view needs no more than it: unchanged.
        if (this._currentViewportRange && !this._pinnedSnapshotSize) {
            const lonRange = this._currentViewportRange.lon || 360;
            const needed = Math.ceil((lonRange / 360) * this.tileSize * (1 << this.zoom));
            const po2 = Math.pow(2, Math.ceil(Math.log2(Math.max(256, needed))));
            return Math.max(auto, Math.min(po2, this.getMaxPlaneSize()));
        }
        return auto;
    }

    /**
     * The plane of Auto mode: fixed 2048 — stable, no resizing during
     * zoom/pan — or the size a host pins (`snapshotSize`).
     * @returns {number}
     * @private
     */
    _autoPlaneSize() {
        // A host may pin a different FIXED size via the `snapshotSize`
        // option; _pinnedSnapshotSize is null unless it does, so the
        // fallback below is what every existing caller still gets.
        if (this._pinnedSnapshotSize) {
            // MAX_TEXTURE_SIZE only bounds the CPU path, which materialises
            // the mosaic as a real texture.  On the atlas path planeSize is a
            // VIRTUAL extent used to derive tile coordinates — no texture of
            // that size is ever allocated — so an atlas-first host may exceed
            // it.  Such a host has no CPU fallback above the limit.
            if (this._releaseSnapshotOnAtlas) return this._pinnedSnapshotSize;
            return Math.min(this._pinnedSnapshotSize, this._maxTextureSize || MEMORY_CAPS.demTexturePx);
        }
        return Math.min(DEFAULT_PLANE_SIZE, this._maxTextureSize || MEMORY_CAPS.demTexturePx);
    }

    /**
     * Update snapshot buffer resolution (with 500ms hysteresis)
     * @param {number} newSize
     * @private
     */
    _updateSnapshotResolution(newSize) {
        const now = performance.now();
        // With decoupled planeSize (fixed by _computeOptimalSnapshotSize),
        // this is only called on Planar Detail changes or init — no
        // hysteresis needed since it doesn't fluctuate during zoom.
        this._lastResolutionChangeTime = now;

        const oldSize = this.planeSize;

        // Guard against OOM: allocate the buffer directly; halve on failure.
        // On the atlas with the buffer released there is none to hold: the
        // plane is a virtual extent (a CPU render makes one when it needs it).
        let safeSize = newSize;
        let newBuffer = null;
        const bufferless = this._releaseSnapshotOnAtlas && this.useAtlas;
        while (!bufferless && safeSize > 256) {
            try {
                newBuffer = new Float32Array(safeSize * safeSize);
                break;
            } catch {
                log.warn(`Float32Array(${safeSize}×${safeSize}) OOM — halving to ${safeSize >> 1}`);
                safeSize >>= 1;
            }
        }
        if (!newBuffer && !bufferless) newBuffer = new Float32Array(safeSize * safeSize);
        if (safeSize !== newSize) {
            log.warn(`planeSize clamped ${newSize} → ${safeSize} to avoid OOM`);
        }

        this.planeSize = safeSize;
        this.snapshotRawData = newBuffer;
        if (this._releaseSnapshotOnAtlas) this.snapshotRawData = null;

        // Fast path: when tessellation (segment count) hasn't changed, skip
        // the expensive geometry disposal + recreation (4.2M-vertex rebuild)
        // and just rescale the existing mesh.  Only the texture extent changes.
        // _planarSegments is always set (never null), so this compare is stable.
        // The segments the geometry was built with (a tiled plane's whole count:
        // its first tile's alone never matched, every plane size rebuilt it)
        const segments = this._planarSegments ?? DEFAULT_PLANE_SIZE - 1;
        const oldSegments = this.planeGeometry
            ? (this._builtSegments ?? this.planeGeometry.parameters?.widthSegments ?? DEFAULT_PLANE_SIZE - 1)
            : -1;
        const canRescale = this.planeMesh && segments === oldSegments;

        if (canRescale) {
            const ratio = oldSize / safeSize;
            this.planeMesh.scale.x *= ratio;
            this.planeMesh.scale.y *= ratio;
            log.info(`Snapshot resolution rescaled: ${oldSize} -> ${safeSize} (geometry reused)`);
        } else {
            // Full rebuild — segment count changed or first creation
            const savedTransform = this.planeMesh
                ? {
                      position: this.planeMesh.position.clone(),
                      scale: this.planeMesh.scale.clone(),
                      rotation: this.planeMesh.rotation.clone(),
                      visible: this.planeMesh.visible,
                  }
                : null;

            if (this.planeMesh) {
                this.root.remove(this.planeMesh);
                this._disposePlaneGeometry();
            }

            this._createPlaneGeometry();

            this.planeMesh = this._createPlaneMesh();
            this.planeMesh.name = 'dem-plane';

            if (savedTransform) {
                this.planeMesh.position.copy(savedTransform.position);
                this.planeMesh.rotation.copy(savedTransform.rotation);
                this.planeMesh.visible = this._datasetVisible && this.planeEngine && !this._planeStale;
                const ratio = oldSize / safeSize;
                this.planeMesh.scale.set(savedTransform.scale.x * ratio, savedTransform.scale.y * ratio, 1.0);
            } else {
                this.planeMesh.rotation.x = -Math.PI / 2;
                if (this.coordinateScale !== 1.0) {
                    const scaleFactor = this.coordinateScale * (DEFAULT_PLANE_SIZE / safeSize);
                    this.planeMesh.scale.set(scaleFactor, scaleFactor, 1.0);
                }
                this.planeMesh.visible = this._datasetVisible && this.planeEngine && !this._planeStale;
            }

            this.planeMesh.frustumCulled = false;
            this.addToScene(this.planeMesh);
            log.info(`Snapshot resolution changed: ${oldSize} -> ${safeSize} (geometry rebuilt)`);
        }

        // Keep the old displacement texture alive on the material so the mesh
        // shows stale-but-visible terrain while new tiles load asynchronously.
        // _updateDisplacementTexture() will atomically swap texture + uniforms
        // once the new data is ready — no black flash.

        log.info(`Snapshot resolution changed: ${oldSize} -> ${newSize}`);
    }

    /**
     * Create plane geometry
     * @private
     */
    _createPlaneGeometry() {
        const totalSegments = this._planarSegments ?? DEFAULT_PLANE_SIZE - 1;
        this._geoPhysSize = this.planeSize;
        this._builtSegments = totalSegments;
        // A new mesh: no baked heights for it until the next commit
        if (this._atlasMaterial?.uniforms?.useBake) this._atlasMaterial.uniforms.useBake.value = 0.0;

        if (totalSegments <= MAX_SEGMENTS_PER_TILE) {
            // Single plane — fits within Firefox's index limit
            this.planeGeometry = new THREE.PlaneGeometry(this.planeSize, this.planeSize, totalSegments, totalSegments);
            this.trackDisposable(this.planeGeometry);
            this._planeGeometries = null;
            // Its points' uv steps (the height bake's grid)
            this._meshGrid = totalSegments;
        } else {
            // Tile into a grid of sub-planes for Firefox compatibility.
            // Each sub-plane has MAX_SEGMENTS_PER_TILE segments, and its UVs/positions
            // are remapped to cover its portion of the full plane.
            const tilesPerSide = Math.ceil(totalSegments / MAX_SEGMENTS_PER_TILE);
            const segsPerTile = Math.ceil(totalSegments / tilesPerSide);
            this._planeGeometries = [];
            // Its points' uv steps (the height bake's grid): the tiles' segments end to end
            this._meshGrid = tilesPerSide * segsPerTile;

            // We'll use a merged BufferGeometry or a Group of meshes.
            // Store sub-geometries; _createPlaneMesh() will build the Group.
            for (let row = 0; row < tilesPerSide; row++) {
                for (let col = 0; col < tilesPerSide; col++) {
                    const tileWidth = this.planeSize / tilesPerSide;
                    const tileHeight = this.planeSize / tilesPerSide;
                    const subGeo = new THREE.PlaneGeometry(tileWidth, tileHeight, segsPerTile, segsPerTile);

                    // Remap UVs from local [0,1] to the tile's portion of the full plane
                    const uvAttr = subGeo.attributes.uv;
                    const u0 = col / tilesPerSide,
                        u1 = (col + 1) / tilesPerSide;
                    const v0 = row / tilesPerSide,
                        v1 = (row + 1) / tilesPerSide;
                    for (let i = 0; i < uvAttr.count; i++) {
                        uvAttr.setX(i, u0 + uvAttr.getX(i) * (u1 - u0));
                        uvAttr.setY(i, v0 + uvAttr.getY(i) * (v1 - v0));
                    }
                    uvAttr.needsUpdate = true;

                    // Offset positions so sub-planes tile seamlessly
                    const posAttr = subGeo.attributes.position;
                    const offsetX = (col + 0.5) * tileWidth - this.planeSize / 2;
                    const offsetY = (row + 0.5) * tileHeight - this.planeSize / 2;
                    for (let i = 0; i < posAttr.count; i++) {
                        posAttr.setX(i, posAttr.getX(i) + offsetX);
                        posAttr.setY(i, posAttr.getY(i) + offsetY);
                    }
                    posAttr.needsUpdate = true;

                    this.trackDisposable(subGeo);
                    this._planeGeometries.push(subGeo);
                }
            }
            // Set planeGeometry to the first sub-geometry for compatibility with
            // code that checks this.planeGeometry exists (but planeMesh is a Group)
            this.planeGeometry = this._planeGeometries[0];
            log.info(`Tiled plane geometry: ${tilesPerSide}x${tilesPerSide} tiles, ${segsPerTile} segments each`);
        }
    }

    /**
     * Build planeMesh from the current geometry (single or tiled).
     * Returns a Mesh or Group that supports .visible, .scale, .rotation.
     * @private
     */
    _createPlaneMesh() {
        if (this._planeGeometries) {
            // Tiled: wrap sub-meshes in a Group.
            // Group renderOrder stays at 0 so children inherit groupOrder=0
            // (same tier as volumes/vectors). Child renderOrder=1 ensures
            // DEM tiles render before the depth-clear sentinel (renderOrder=2)
            // and all other layers (renderOrder=100+).
            const group = new THREE.Group();
            group.name = 'dem-plane';
            for (const subGeo of this._planeGeometries) {
                const m = new THREE.Mesh(subGeo, this.planeMaterial);
                m.frustumCulled = false;
                m.renderOrder = 1;
                group.add(m);
            }
            return group;
        }
        // Single plane
        const m = new THREE.Mesh(this.planeGeometry, this.planeMaterial);
        m.renderOrder = 1;
        return m;
    }

    /**
     * Dispose all sub-geometries from a tiled planeMesh Group
     * @private
     */
    _disposePlaneGeometry() {
        if (this._planeGeometries) {
            for (const g of this._planeGeometries) g.dispose();
            this._planeGeometries = null;
        }
        if (this.planeGeometry) {
            this.planeGeometry.dispose();
            this.planeGeometry = null;
        }
    }

    /**
     * Create shader material for displacement rendering
     * @private
     */
    _createMaterial() {
        this.planeMaterial = new THREE.ShaderMaterial({
            uniforms: {
                displacementMap: { value: null },
                displacementMapSize: { value: new THREE.Vector2(this.planeSize, this.planeSize) },
                rampTexture: { value: null },
                mean: { value: 0 },
                stdDev: { value: 1 },
                stdDev_mult: { value: this.settings.stdDevMult },
                normMin: { value: 0.0 },
                normMax: { value: 0.0 },
                planeSize: { value: this.planeSize },
                sampleOffset: { value: new THREE.Vector2(0, 0) },
                rescaleY: { value: this.settings.rescaleY }, // legacy (normals compat)
                rescaleYSurface: { value: this.settings.rescaleY },
                rescaleYDepth: { value: this.settings.rescaleY },
                opacity: { value: this.settings.opacity },
                debugLandWater: { value: 0 }, // 1 = show land in red, water in blue
                // Viewport clipping bounds (in world coordinates)
                viewportClipEnabled: { value: 0 }, // 0 = disabled, 1 = enabled
                viewportClipMin: { value: new THREE.Vector2(-1, -1) }, // min X, min Z
                viewportClipMax: { value: new THREE.Vector2(1, 1) }, // max X, max Z
                // Circular viewport clipping (fixed support circle)
                circularClipEnabled: { value: 0 },
                circularClipCenter: { value: new THREE.Vector2(0, 0) },
                circularClipRadius: { value: 1.0 },
                // Contour line uniforms
                contourEnabled: { value: 0 },
                contourInterval: { value: 100.0 },
                contourMajorInterval: { value: 500.0 },
                contourColor: { value: new THREE.Vector3(0, 0, 0) },
                contourOpacity: { value: 0.6 },
                contourWidth: { value: 1.5 },
                contourMajorWidth: { value: 2.5 },
                // Geographic clipping (shared with volume renderer)
                clippingValues: { value: [0.0, 0.0, 0.0, 1.0, 1.0, 1.0] },
                // Shading / lighting
                shadingModel: { value: this.settings.shadingModel },
                uAmbient: { value: this.settings.ambient },
                uDiffuseIntensity: { value: this.settings.diffuseIntensity },
                uSpecularIntensity: { value: this.settings.specularIntensity },
                uSpecularColor: { value: new THREE.Vector3(...this.settings.specularColor) },
                uShininess: { value: this.settings.shininess },
                uGlossiness: { value: this.settings.glossiness },
                uFresnelBoost: { value: this.settings.fresnelBoost },
                uRoughness: { value: this.settings.roughness },
                uAnisotropy: { value: this.settings.anisotropy },
                uAnisoRotation: { value: this.settings.anisoRotation },
                uAoIntensity: { value: this.settings.aoIntensity },
                uLightAzimuth: { value: this.settings.lightAzimuth },
                uLightElevation: { value: this.settings.lightElevation },
                uLightFromCamera: { value: this.settings.lightingMode === 'camera' ? 1 : 0 },
                samplingMode: { value: this.settings.samplingMode },
                debugRampStops: { value: 0.0 }, // 0=normal, N=N-stop debug ramp with texel-center UV remap
                // WMS overlay drape (set by setOverlayTexture / setMeshGeoBounds)
                overlayTexture: { value: null },
                overlayOpacity: { value: 0.0 },
                overlayBounds: { value: new THREE.Vector4(-180, -90, 180, 90) },
                meshGeoBounds: { value: new THREE.Vector4(-180, -90, 180, 90) },
                overlayPanOffset: { value: new THREE.Vector2(0, 0) },
                // 1: the terrain keeps its colours under the overlay's clear pixels (a picture)
                overlayKeepsGround: { value: 0.0 },
                // The picture recoloured on another ramp (setOverlayRecolour; pictureScale.js)
                overlayRecolour: { value: new THREE.Vector2(...this._overlayRecolour) },
                ...pictureScaleUniforms(),
            },
            vertexShader: this._getVertexShader(),
            fragmentShader: this._getFragmentShader(),
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true, // tiles must depth-test against each other at oblique angles
        });

        this.trackDisposable(this.planeMaterial);
    }

    /**
     * Create GLSL3 ShaderMaterial for GPU tile atlas rendering.
     * Includes all planeMaterial uniforms (for external code compatibility)
     * plus atlas-specific ones (tileAtlas, tileLayerMap, etc.).
     * @private
     */
    _createAtlasMaterial() {
        this._atlasMaterial = new THREE.ShaderMaterial({
            glslVersion: THREE.GLSL3,
            uniforms: {
                // ---- Atlas-specific uniforms ----
                tileAtlas0: { value: null },
                tileAtlas1: { value: null },
                tileAtlas2: { value: null },
                tileAtlas3: { value: null },
                tileAtlas4: { value: null },
                tileAtlas5: { value: null },
                atlasLayersPerTex: { value: 1.0 },
                visibleTileCount: { value: new THREE.Vector2(1, 1) },
                tileOrigin: { value: new THREE.Vector2(0, 0) },
                // Tile indirection as a lookup texture — see _tileMapTex.
                // Replaces the former tileLayerMap/parentLayerMap/
                // parentZoomDiff uniform int[256] arrays, whose fixed size
                // capped the atlas at 256 visible tiles.
                tileMap: { value: null },
                // Tiles per atlas layer side (see TileAtlas packing).
                atlasPackSide: { value: 1.0 },
                mosaicOrigin: { value: new THREE.Vector2(0, 0) },
                tileSize: { value: this.tileSize },
                wrapY: { value: 0.0 },
                dataOffsetY: { value: 0.0 },
                dataHeight: { value: 256.0 },
                wrapDataTilesY: { value: 1.0 },
                // The mesh's heights baked at the last commit (_bakeMeshHeights)
                bakedHeights: { value: null },
                bakedDown: { value: null },
                bakeGrid: { value: 1.0 },
                useBake: { value: 0.0 },
                // ---- Same as planeMaterial (external code sets these) ----
                displacementMap: { value: null },
                displacementMapSize: { value: new THREE.Vector2(this.planeSize, this.planeSize) },
                rampTexture: { value: this.gradientTexture || null },
                mean: { value: 0 },
                stdDev: { value: 1 },
                stdDev_mult: { value: this.settings.stdDevMult },
                normMin: { value: 0.0 },
                normMax: { value: 0.0 },
                planeSize: { value: this.planeSize },
                sampleOffset: { value: new THREE.Vector2(0, 0) },
                rescaleY: { value: this.settings.rescaleY }, // legacy
                rescaleYSurface: { value: this.settings.rescaleY },
                rescaleYDepth: { value: this.settings.rescaleY },
                opacity: { value: this.settings.opacity },
                debugLandWater: { value: 0 },
                viewportClipEnabled: { value: 0 },
                viewportClipMin: { value: new THREE.Vector2(-1, -1) },
                viewportClipMax: { value: new THREE.Vector2(1, 1) },
                circularClipEnabled: { value: 0 },
                circularClipCenter: { value: new THREE.Vector2(0, 0) },
                circularClipRadius: { value: 1.0 },
                contourEnabled: { value: 0 },
                contourInterval: { value: 100.0 },
                contourMajorInterval: { value: 500.0 },
                contourColor: { value: new THREE.Vector3(0, 0, 0) },
                contourOpacity: { value: 0.6 },
                contourWidth: { value: 1.5 },
                contourMajorWidth: { value: 2.5 },
                clippingValues: { value: [0.0, 0.0, 0.0, 1.0, 1.0, 1.0] },
                // Shading / lighting
                shadingModel: { value: this.settings.shadingModel },
                uAmbient: { value: this.settings.ambient },
                uDiffuseIntensity: { value: this.settings.diffuseIntensity },
                uSpecularIntensity: { value: this.settings.specularIntensity },
                uSpecularColor: { value: new THREE.Vector3(...this.settings.specularColor) },
                uShininess: { value: this.settings.shininess },
                uGlossiness: { value: this.settings.glossiness },
                uFresnelBoost: { value: this.settings.fresnelBoost },
                uRoughness: { value: this.settings.roughness },
                uAnisotropy: { value: this.settings.anisotropy },
                uAnisoRotation: { value: this.settings.anisoRotation },
                uAoIntensity: { value: this.settings.aoIntensity },
                uLightAzimuth: { value: this.settings.lightAzimuth },
                uLightElevation: { value: this.settings.lightElevation },
                uLightFromCamera: { value: this.settings.lightingMode === 'camera' ? 1 : 0 },
                samplingMode: { value: this.settings.samplingMode },
                debugRampStops: { value: 0.0 },
                // WMS overlay drape (set by setOverlayTexture / setMeshGeoBounds)
                overlayTexture: { value: null },
                overlayOpacity: { value: 0.0 },
                overlayBounds: { value: new THREE.Vector4(-180, -90, 180, 90) },
                meshGeoBounds: { value: new THREE.Vector4(-180, -90, 180, 90) },
                overlayPanOffset: { value: new THREE.Vector2(0, 0) },
                // 1: the terrain keeps its colours under the overlay's clear pixels (a picture)
                overlayKeepsGround: { value: 0.0 },
                // Draped layers read tile by tile (setDrapeTiles; src/layers/DrapeTiles.js)
                ...drapeUniforms(),
                // The globe's patch (globePatch): 1 while the mesh is placed on the sphere, a mosaic pixel's
                // longitude (x + m.x y) and latitude (z + m.y w) at the commit's zoom, the sea level and relief
                // as the globe's grown (applySphereRelief), the Sun in the globe's frame (setSunFrame)
                uGlobe: { value: 0.0 },
                geoAffine: { value: new THREE.Vector4(0, 1, 0, -1) },
                globeRadius: { value: grownSphereRadius(this) },
                globeRescaleSurface: { value: this.settings.sphericalRescaleY },
                globeRescaleDepth: { value: this.settings.sphericalRescaleY },
                uSunDirection: { value: this._sunDirection() },
            },
            vertexShader: this._getAtlasVertexShader(),
            fragmentShader: this._getAtlasFragmentShader(),
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true, // tiles must depth-test against each other at oblique angles
        });
        // Its picture recoloured as the others (setOverlayRecolour before it was made)
        this._atlasMaterial.uniforms.overlayRecolour.value.set(...this._overlayRecolour);
        this.trackDisposable(this._atlasMaterial);
    }

    /**
     * Tessellation level definitions: [widthSegments, heightSegments]
     */
    static TESSELLATION_LEVELS = {
        1: [64, 32],
        2: [128, 64],
        3: [256, 128],
        4: [512, 256],
        5: [1024, 512],
        6: [2048, 1024],
        7: [4096, 2048],
        8: [8192, 4096],
        9: [16384, 8192],
        10: [32768, 16384],
    };

    // WebGL drawElements commonly caps indexCount around 30M on consumer GPUs.
    // Exceeding it raises "max indexCount" errors and triggers context loss.
    // We apply a 25M safety budget — level 6 (12.5M) is the highest safe level.
    static MAX_SAFE_INDEX_COUNT = 25_000_000;

    // The globe's level the first time it shows, unless one was set (Kaveh 2026-10-24:
    // level 3 looks poor to first-time testers); planar keeps the light level 3.
    static GLOBE_TESSELLATION = 6;

    /** Projected drawElements index count for a tessellation level. */
    static getTessellationIndexCount(level) {
        const seg = DEMTileRenderer.TESSELLATION_LEVELS[level];
        if (!seg) return 0;
        return seg[0] * seg[1] * 6;
    }

    /** Highest tessellation level whose index count stays under MAX_SAFE_INDEX_COUNT. */
    static getMaxSafeTessellationLevel() {
        let safe = 1;
        for (const k of Object.keys(DEMTileRenderer.TESSELLATION_LEVELS)) {
            const lvl = parseInt(k);
            if (DEMTileRenderer.getTessellationIndexCount(lvl) <= DEMTileRenderer.MAX_SAFE_INDEX_COUNT) {
                if (lvl > safe) safe = lvl;
            }
        }
        return safe;
    }

    /**
     * Create spherical geometry at the current tessellation level
     * @private
     */
    _createSphericalGeometry() {
        const [w, h] = DEMTileRenderer.TESSELLATION_LEVELS[this._sphereTessellation] || [256, 128];
        this.sphereGeometry = this._allocSphereGeometry(w, h);
        this.trackDisposable(this.sphereGeometry);
    }

    /**
     * Build a SphereGeometry at the given segment counts.
     * Extracted so tests can override to exercise the alloc-failure path
     * without the full instance-level singleton dance for the THREE module
     * namespace (which is frozen and cannot be monkey-patched). Production
     * code goes straight through.
     *
     * @param {number} w - widthSegments
     * @param {number} h - heightSegments
     * @returns {THREE.SphereGeometry}
     */
    _allocSphereGeometry(w, h) {
        return new THREE.SphereGeometry(this.sphereRadius, w, h);
    }

    /**
     * Set sphere tessellation level and rebuild geometry.
     *
     * Allocate-then-commit: the new SphereGeometry is built BEFORE state mutates,
     * so a JS-side OOM (Firefox throws RangeError when the index buffer alloc
     * exceeds heap headroom — see R19) leaves the renderer in its previous valid
     * state instead of a half-applied one where `_sphereTessellation` no longer
     * matches the actual `sphereGeometry`.
     *
     * A level set here stays: the globe no longer goes to GLOBE_TESSELLATION
     * when it first shows.
     *
     * @param {number} level - Tessellation level (1-10)
     * @returns {boolean} true if the new geometry committed, false on allocation failure
     */
    setSphereTessellation(level) {
        level = Math.max(1, Math.min(10, level));
        this._sphereDetailChosen = true;
        if (level === this._sphereTessellation) return true;

        const [w, h] = DEMTileRenderer.TESSELLATION_LEVELS[level];

        let newGeometry;
        try {
            newGeometry = this._allocSphereGeometry(w, h);
        } catch (err) {
            log.error(
                `Tessellation level ${level} (${w}×${h}) allocation failed — ` +
                    `state preserved at level ${this._sphereTessellation}: ${err?.message ?? err}`
            );
            return false;
        }

        const oldGeometry = this.sphereGeometry;
        this.sphereGeometry = newGeometry;
        this._sphereTessellation = level;
        if (this.sphereMesh) {
            this.sphereMesh.geometry = newGeometry;
        }
        if (oldGeometry) oldGeometry.dispose();

        log.info(`Sphere tessellation set to level ${level} (${w}×${h} segments)`);
        return true;
    }

    /** Available planar tessellation presets (segments = verts - 1) */
    static PLANAR_TESS_PRESETS = [
        { segs: 63, label: '64×64 (4K verts)' },
        { segs: 127, label: '128×128 (16K verts)' },
        { segs: 255, label: '256×256 (65K verts)' },
        { segs: 511, label: '512×512 (262K verts)' },
        { segs: 1023, label: '1024×1024 (1M verts)' },
        { segs: 2047, label: '2048×2048 (4.2M verts)' },
        { segs: 4095, label: '4096×4096 (16.8M verts)' },
    ];

    /**
     * Get the current planar segment count.
     */
    get planarSegments() {
        return this._planarSegments ?? DEFAULT_PLANE_SIZE - 1;
    }

    /**
     * Set planar tessellation and rebuild geometry.
     * @param {number} segments - total segments per axis
     */
    setPlanarTessellation(segments) {
        // Upper bound: 8192 segments (8193² = 67M verts). The tiled geometry
        // system splits into sub-planes of MAX_SEGMENTS_PER_TILE each, so the
        // WebGL index limit is respected per draw call. No planeSize clamp —
        // the atlas shader samples at UV coords independent of vertex density.
        segments = Math.max(8, Math.min(8192, segments));
        if (segments === this.planarSegments) return;
        this._planarSegments = segments;

        // Rebuild plane geometry + mesh, preserving transform
        const savedTransform = this.planeMesh
            ? {
                  position: this.planeMesh.position.clone(),
                  scale: this.planeMesh.scale.clone(),
                  rotation: this.planeMesh.rotation.clone(),
                  visible: this.planeMesh.visible,
              }
            : null;

        if (this.planeMesh) {
            this.root.remove(this.planeMesh);
            this._disposePlaneGeometry();
        }
        this._createPlaneGeometry();
        this.planeMesh = this._createPlaneMesh();
        this.planeMesh.name = 'dem-plane';
        if (savedTransform) {
            this.planeMesh.position.copy(savedTransform.position);
            this.planeMesh.scale.copy(savedTransform.scale);
            this.planeMesh.rotation.copy(savedTransform.rotation);
            this.planeMesh.visible = savedTransform.visible;
        }
        this.planeMesh.frustumCulled = false;
        this.addToScene(this.planeMesh);

        log.info(`Planar tessellation: ${segments}×${segments} segments`);
        this.renderTiles();
    }

    /**
     * Set geographic clipping bounds.
     * Converts geographic degrees to normalized UV for each material.
     * @param {Object} geo - { west, east, south, north } in degrees
     */
    setGeoClippingEnabled(enabled) {
        this._geoClippingEnabled = enabled;
        if (!enabled) {
            // Reset to no clipping
            const noClip = [0, 0, 0, 1, 1, 1];
            if (this.planeMaterial) this.planeMaterial.uniforms.clippingValues.value = noClip.slice();
            if (this.sphereMaterial) this.sphereMaterial.uniforms.clippingValues.value = noClip.slice();
        }
    }

    setGeoClipping(geo) {
        if (!this._geoClippingEnabled) return;

        // --- Planar clipping ---
        // Planar UV: x=0 west edge, x=1 east edge, y=0 SOUTH, y=1 NORTH (Y-flipped texture)
        if (this.planeMaterial && this.metadata) {
            const mosaicSize = this.tileSize * Math.pow(2, this.zoom);
            const scale = mosaicSize / this.metadata.width;
            const scaledH = this.metadata.height * scale;
            const offsetY = (mosaicSize - scaledH) / 2;

            const mosaicLeft = Math.round(-this.offset.x);
            const mosaicTop = Math.round(-this.offset.y);

            // Convert geo bounds to mosaic pixel coordinates
            const geoToMosaicX = (lon) => ((lon - this.metadata.minX) / this.metadata.resX) * scale;
            const geoToMosaicY = (lat) => ((lat - this.metadata.maxY) / this.metadata.resY) * scale + offsetY;

            // Normalize within the visible plane (mosaicLeft..mosaicLeft+planeSize)
            const normX = (mx) => (mx - mosaicLeft) / this.planeSize;
            // Y is flipped: UV.y=0 is south (mosaicBottom), UV.y=1 is north (mosaicTop)
            const normY = (my) => 1.0 - (my - mosaicTop) / this.planeSize;

            const vals = this.planeMaterial.uniforms.clippingValues.value;
            // Clamp to 0-1: geo bounds outside the visible DEM area mean "no clipping" on that edge
            vals[0] = Math.max(0, normX(geoToMosaicX(geo.west)));
            vals[3] = Math.min(1, normX(geoToMosaicX(geo.east)));
            vals[1] = Math.max(0, normY(geoToMosaicY(geo.south)));
            vals[4] = Math.min(1, normY(geoToMosaicY(geo.north)));
        }

        // --- Spherical clipping ---
        // Three.js SphereGeometry: uv.y=1 at north pole, uv.y=0 at south pole
        // clipY = sphereUV.y = uv.y → (lat+90)/180 maps lat=-90→0, lat=90→1
        if (this.sphereMaterial) {
            const vals = this.sphereMaterial.uniforms.clippingValues.value;
            vals[0] = Math.max(0, (geo.west + 180) / 360);
            vals[3] = Math.min(1, (geo.east + 180) / 360);
            vals[1] = Math.max(0, (geo.south + 90) / 180);
            vals[4] = Math.min(1, (geo.north + 90) / 180);
        }
    }

    /**
     * Create spherical shader material
     * @private
     */
    _createSphericalMaterial() {
        this.sphereMaterial = new THREE.ShaderMaterial({
            // GLSL 3 (in / out, texture()), as the plane's atlas material: it reads the draped tiles' array texture
            glslVersion: THREE.GLSL3,
            uniforms: {
                displacementMap: { value: null },
                displacementMapSize: { value: new THREE.Vector2(256, 128) },
                rampTexture: { value: null },
                mean: { value: 0 },
                stdDev: { value: 1 },
                stdDev_mult: { value: this.settings.stdDevMult },
                normMin: { value: 0.0 },
                normMax: { value: 0.0 },
                rescaleY: { value: this.settings.sphericalRescaleY }, // legacy
                rescaleYSurface: { value: this.settings.sphericalRescaleY },
                rescaleYDepth: { value: this.settings.sphericalRescaleY },
                opacity: { value: this.settings.opacity },
                // cameraPosition is provided by Three.js automatically
                // Its sea level lifted as the globe's grown (setSphereGrowth)
                sphereRadius: { value: grownSphereRadius(this) },
                // Data Y range in texture (for equirectangular data that doesn't fill full texture)
                dataYMin: { value: 0.0 },
                dataYMax: { value: 1.0 },
                // Latitudes that band holds (the pyramid's own extent, degrees)
                dataLatMin: { value: -90.0 },
                dataLatMax: { value: 90.0 },
                // Contour line uniforms
                contourEnabled: { value: 0 },
                contourInterval: { value: 100.0 },
                contourMajorInterval: { value: 500.0 },
                contourColor: { value: new THREE.Vector3(0, 0, 0) },
                contourOpacity: { value: 0.6 },
                contourWidth: { value: 1.5 },
                contourMajorWidth: { value: 2.5 },
                // Geographic clipping (shared with volume renderer)
                clippingValues: { value: [0.0, 0.0, 0.0, 1.0, 1.0, 1.0] },
                // As the coarse globe under the patch: no ground where the patch draws (setUnderlay)
                holeOn: { value: 0.0 },
                holeBox: { value: new THREE.Vector4() },
                // Shading / lighting
                shadingModel: { value: this.settings.shadingModel },
                uAmbient: { value: this.settings.ambient },
                uDiffuseIntensity: { value: this.settings.diffuseIntensity },
                uSpecularIntensity: { value: this.settings.specularIntensity },
                uSpecularColor: { value: new THREE.Vector3(...this.settings.specularColor) },
                uShininess: { value: this.settings.shininess },
                uGlossiness: { value: this.settings.glossiness },
                uFresnelBoost: { value: this.settings.fresnelBoost },
                uRoughness: { value: this.settings.roughness },
                uAnisotropy: { value: this.settings.anisotropy },
                uAnisoRotation: { value: this.settings.anisoRotation },
                uAoIntensity: { value: this.settings.aoIntensity },
                uLightAzimuth: { value: this.settings.lightAzimuth },
                uLightElevation: { value: this.settings.lightElevation },
                uLightFromCamera: { value: this.settings.lightingMode === 'camera' ? 1 : 0 },
                // The Sun (world frame = the sphere's): the light's azimuth and elevation over the data viewport
                // centre's horizon (setSunFrame)
                uSunDirection: { value: this._sunDirection() },
                // Draped overlay (set by setGlobeOverlay): its image over a lon/lat box (west, south, east, north)
                overlayTexture: { value: null },
                overlayOpacity: { value: 0.0 },
                overlayBounds: { value: new THREE.Vector4(-180, -90, 180, 90) },
                // 1: the terrain keeps its colours under the overlay's clear pixels (a picture)
                overlayKeepsGround: { value: 0.0 },
                // Draped layers read tile by tile, as on the plane (setDrapeTiles; src/layers/DrapeTiles.js)
                ...drapeUniforms(),
            },
            vertexShader: this._getSphericalVertexShader(),
            fragmentShader: this._getSphericalFragmentShader(),
            side: THREE.DoubleSide,
            transparent: true,
            depthWrite: true, // tiles must depth-test against each other at oblique angles
            // The Render Mode on the globe too (Kaveh 2026-11-16: "I need it to check the tessellation")
            wireframe: !!this.settings.wireframe,
        });
        // Its picture recoloured as the others (setOverlayRecolour before it was made)
        this.sphereMaterial.uniforms.overlayRecolour.value.set(...this._overlayRecolour);
        this.trackDisposable(this.sphereMaterial);
    }

    /**
     * Spherical vertex shader - displaces along sphere normal
     * @private
     */
    _getSphericalVertexShader() {
        return `
            uniform sampler2D displacementMap;
            uniform vec2 displacementMapSize;
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float normMin;
            uniform float normMax;
            uniform float rescaleY;
            uniform float rescaleYSurface;
            uniform float rescaleYDepth;
            uniform float sphereRadius;
            uniform float dataYMin;
            uniform float dataYMax;
            uniform float dataLatMin;
            uniform float dataLatMax;

            out vec2 vUv;
            out float vElevation;
            out float vRawElevation;
            out float vElevGrad;
            out vec3 vNormal;
            out vec3 vWorldPosition;
            out vec3 vViewPosition;
            out float vAO;
            out float vSlopeFactor;

            float splitDisp(float e) {
                return e * (e >= 0.0 ? rescaleYSurface : rescaleYDepth);
            }

            // Convert UV (with Y already flipped) to sphere direction
            // tc.x: 0..1 → longitude 0..2π
            // tc.y: 0..1 → colatitude 0..π (north pole to south pole)
            vec3 uvToSphereDir(vec2 tc) {
                float theta = tc.x * 2.0 * 3.14159265;  // longitude
                float phi = tc.y * 3.14159265;            // colatitude
                return vec3(
                    sin(phi) * sin(theta),
                    cos(phi),
                    sin(phi) * cos(theta)
                );
            }

            void main() {
                // Sphere UV (THREE.SphereGeometry): uv.y=1 at north pole, uv.y=0 at south pole
                // Clamp away from exact 0/1 to avoid degenerate pole triangles (tiny holes)
                float clampedY = clamp(uv.y, 0.002, 0.998);
                // Shift longitude by 0.25 (90° east) to align GEBCO with coastlines/volume.
                // Do NOT use fract() — it creates a discontinuity at uv.x=0.75 where
                // GPU interpolation sweeps vUv across the whole texture. Instead, let
                // the texture's RepeatWrapping handle values > 1.0 seamlessly per-fragment.
                vec2 sphereUV = vec2(uv.x + 0.25, clampedY);
                // The data band (dataYMin..dataYMax in the texture) holds the pyramid's own
                // latitudes: place this vertex's latitude (uv.y = 1 at the north pole) in it.
                // Beyond them (VGG stops at ±80°) there is no data and no displacement.
                float lat = -90.0 + 180.0 * sphereUV.y;
                float bandV = (lat - dataLatMin) / (dataLatMax - dataLatMin);
                bool inBand = bandV >= 0.0 && bandV <= 1.0;
                vec2 texCoord = vec2(sphereUV.x, dataYMin + bandV * (dataYMax - dataYMin));
                vUv = texCoord;

                // Sample elevation from displacement map
                float elevation = inBand ? texture(displacementMap, texCoord).r : 0.0;
                vRawElevation = elevation;

                // Texel size in texture space and corresponding sphere-UV step
                vec2 texelSize = 1.0 / displacementMapSize;
                // For neighbor sphere directions, we need the step in sphere-UV space
                float sphereTexelY = texelSize.y * (dataLatMax - dataLatMin) / (180.0 * (dataYMax - dataYMin));

                // Sample neighbors for elevation gradient and normal calculation
                float left  = inBand ? texture(displacementMap, texCoord - vec2(texelSize.x, 0.0)).r : 0.0;
                float right = inBand ? texture(displacementMap, texCoord + vec2(texelSize.x, 0.0)).r : 0.0;
                float up    = inBand ? texture(displacementMap, texCoord - vec2(0.0, texelSize.y)).r : 0.0;
                float down  = inBand ? texture(displacementMap, texCoord + vec2(0.0, texelSize.y)).r : 0.0;
                vElevGrad = abs(right - left) + abs(down - up);

                // Clamp to statistical range
                float minZ = (normMin != 0.0 || normMax != 0.0) ? normMin : mean - (stdDev_mult * stdDev);
                float maxZ = (normMin != 0.0 || normMax != 0.0) ? normMax : mean + (stdDev_mult * stdDev);
                float clampedElevation = clamp(elevation, minZ, maxZ);

                // Normalize for color mapping
                vElevation = (clampedElevation - minZ) / (maxZ - minZ);

                // Displace along sphere normal (radial direction), from the sphere's radius as the globe's grown
                float displacement = splitDisp(clampedElevation);
                vec3 dir = normalize(position);
                vec3 displacedPosition = dir * (sphereRadius + displacement);

                // Recalculate normal from displaced neighbor positions
                // Use original sphere UV (not remapped texture coords) for sphere directions
                vec2 sphL = sphereUV - vec2(texelSize.x, 0.0);
                vec2 sphR = sphereUV + vec2(texelSize.x, 0.0);
                vec2 sphU = sphereUV - vec2(0.0, sphereTexelY);
                vec2 sphD = sphereUV + vec2(0.0, sphereTexelY);

                vec3 dirL = uvToSphereDir(sphL);
                vec3 dirR = uvToSphereDir(sphR);
                vec3 dirU = uvToSphereDir(sphU);
                vec3 dirD = uvToSphereDir(sphD);

                vec3 posL = dirL * (sphereRadius + splitDisp(clamp(left, minZ, maxZ)));
                vec3 posR = dirR * (sphereRadius + splitDisp(clamp(right, minZ, maxZ)));
                vec3 posU = dirU * (sphereRadius + splitDisp(clamp(up, minZ, maxZ)));
                vec3 posD = dirD * (sphereRadius + splitDisp(clamp(down, minZ, maxZ)));

                vec3 tangent = posR - posL;
                vec3 bitangent = posD - posU;
                vec3 displacedNormal = normalize(cross(tangent, bitangent));
                vNormal = normalMatrix * displacedNormal;
                // Slope: how aligned is the displaced normal with the undisplaced radial direction
                vSlopeFactor = max(dot(displacedNormal, dir), 0.0);

                vec4 worldPos = modelMatrix * vec4(displacedPosition, 1.0);
                vWorldPosition = worldPos.xyz;

                // Heightmap AO: Laplacian curvature (positive in valleys)
                float neighborAvg = (left + right + up + down) * 0.25;
                float curvature = neighborAvg - elevation;
                vAO = clamp(curvature / (stdDev * 0.1 + 1.0), 0.0, 1.0);

                vec4 viewPos = modelViewMatrix * vec4(displacedPosition, 1.0);
                vViewPosition = viewPos.xyz;
                gl_Position = projectionMatrix * viewPos;
            }
        `;
    }

    /**
     * Spherical fragment shader - colormap + view-dependent opacity + contours
     * @private
     */
    _getSphericalFragmentShader() {
        // Per-fragment texture sampling for pixel-resolution color mapping.
        // Displacement is still per-vertex (geometry limited by tessellation),
        // but COLOR uses full texture resolution for sharp visual detail.
        return `
            uniform mat4 modelViewMatrix;
            uniform sampler2D displacementMap;
            uniform vec2 displacementMapSize;
            uniform sampler2D rampTexture;
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float normMin;
            uniform float normMax;
            uniform float opacity;

            // Contour line uniforms
            uniform float contourEnabled;
            uniform float contourInterval;
            uniform float contourMajorInterval;
            uniform vec3 contourColor;
            uniform float contourOpacity;
            uniform float contourWidth;
            uniform float contourMajorWidth;
            uniform float clippingValues[6];
            uniform float holeOn;
            uniform vec4 holeBox;
            uniform float dataYMin;
            uniform float dataYMax;
            uniform float dataLatMin;
            uniform float dataLatMax;

            // Shading — 0=unlit 1=lambert 2=phong 3=blinn-phong 4=anisotropic
            uniform int shadingModel;
            uniform float uAmbient;
            uniform float uDiffuseIntensity;
            uniform float uSpecularIntensity;
            uniform vec3 uSpecularColor;
            uniform float uShininess;
            uniform float uGlossiness;
            uniform float uFresnelBoost;
            uniform float uRoughness;
            uniform float uAnisotropy;
            uniform float uAnisoRotation;
            uniform float uAoIntensity;
            // The Sun, in the sphere's frame (the world's): the light's azimuth and elevation over the data viewport
            // centre's horizon (Kaveh 2026-11-14, "Everything lit follows it")
            uniform vec3 uSunDirection;
            // Lighting Mode "From Camera" (1): the light in the camera's frame, from Azimuth (on screen) and Elevation
            uniform float uLightFromCamera;
            uniform float uLightAzimuth;
            uniform float uLightElevation;
            // Draped overlay: its image over a lon/lat box (west, south, east, north)
            uniform sampler2D overlayTexture;
            uniform float overlayOpacity;
            uniform vec4 overlayBounds;
            uniform float overlayKeepsGround;
            uniform vec2 overlayRecolour; // recoloured on another ramp (pictureScale.js: its scale, its slot)

            // Draped layers read tile by tile (DrapeTiles.js), as on the plane
${DRAPE_UNIFORMS_GLSL}
            in vec2 vUv;
            in float vElevation;
            in float vRawElevation;
            in float vElevGrad;
            in vec3 vNormal;
            in vec3 vWorldPosition;
            in vec3 vViewPosition;
            in float vAO;
            in float vSlopeFactor;

            layout(location = 0) out vec4 fragColor;
${DRAPE_TILES_GLSL}
            void main() {
                // Beyond the pyramid's own latitudes: no data, no surface
                float bandV = (vUv.y - dataYMin) / (dataYMax - dataYMin);

                // The draped tiles' grid coordinate from this fragment's longitude and latitude (placed as the
                // picture below), its gradients from the longitude as it runs (the wrapped one jumps a whole
                // world where vUv.x passes 1, at 180 deg: the coarsest mipmap along that line), taken before
                // any branch
                float drapeLat = dataLatMin + bandV * (dataLatMax - dataLatMin);
                vec2 drapeRun = vec2(drapeAffine.x + (vUv.x * 360.0 - 180.0) * drapeAffine.y, drapeAffine.z + drapeLat * drapeAffine.w);
                vec2 drapeGdx = dFdx(drapeRun);
                vec2 drapeGdy = dFdy(drapeRun);
                vec2 drapeG = vec2(drapeAffine.x + (fract(vUv.x) * 360.0 - 180.0) * drapeAffine.y, drapeRun.y);

                if (bandV < 0.0 || bandV > 1.0) discard;
                float clipX = fract(vUv.x);
                // Clipping box in latitude over the whole sphere ((lat + 90) / 180)
                float clipY = (dataLatMin + bandV * (dataLatMax - dataLatMin) + 90.0) / 180.0;
                if (clippingValues[0] <= clippingValues[3]) {
                    if (clipX < clippingValues[0] || clipX > clippingValues[3]) discard;
                } else {
                    if (clipX > clippingValues[3] && clipX < clippingValues[0]) discard;
                }
                if (clipY < clippingValues[1] || clipY > clippingValues[4]) discard;
                // Where the globe's patch draws, the coarse globe under it leaves the ground to it (Kaveh 2026-11-18,
                // "Hold it in the centre"; holeBox west, south, east, north as clipX / clipY, west past east across 180)
                if (holeOn > 0.5 && clipY >= holeBox.y && clipY <= holeBox.w &&
                    (holeBox.x <= holeBox.z ? (clipX >= holeBox.x && clipX <= holeBox.z)
                                            : (clipX >= holeBox.x || clipX <= holeBox.z))) discard;

                float fragElevation = texture(displacementMap, vUv).r;
                float minZ = (normMin != 0.0 || normMax != 0.0) ? normMin : mean - (stdDev_mult * stdDev);
                float maxZ = (normMin != 0.0 || normMax != 0.0) ? normMax : mean + (stdDev_mult * stdDev);

                bool hasData = (fragElevation == fragElevation);
                float safeElev = hasData ? fragElevation : 0.0;
                float fragClamped = clamp(safeElev, minZ, maxZ);
                float fragNorm = (fragClamped - minZ) / (maxZ - minZ);

                vec4 color = texture(rampTexture, vec2(fragNorm, 0.5));

                // Draped overlay, as on the plane: placed by this fragment's longitude
                // (clipX, from 180°W) and latitude (clipY, from the south pole).
                vec4 overlayColor = vec4(0.0);
                if (overlayOpacity > 0.0) {
                    float lon = clipX * 360.0 - 180.0;
                    if (lon < overlayBounds.x) lon += 360.0; // a box past 180°E
                    vec2 olUv = (vec2(lon, clipY * 180.0 - 90.0) - overlayBounds.xy) / (overlayBounds.zw - overlayBounds.xy);
                    if (olUv.x >= 0.0 && olUv.x <= 1.0 && olUv.y >= 0.0 && olUv.y <= 1.0) {
                        overlayColor = texture(overlayTexture, olUv);
                    }
                }
                float drapeCover = 0.0;
                if (drapeCount > 0) {
                    // Draped tiles, as on the plane: black under an opaque bottom layer (as its picture's
                    // ground), the gradient under a transparent one
                    if (drapeKeepsGround < 0.5) color.rgb = vec3(0.0);
                    drapeLand = hasData && safeElev >= 0.0 ? 1.0 : 0.0;
                    color.rgb = drapeTiles(color.rgb, drapeG, drapeGdx, drapeGdy, drapeCover);
                    if (drapeCover > 0.01) color.a = 1.0;
                } else {
                    // Under an overlay the gradient goes black; a picture keeps the
                    // terrain's colours around it and under its clear pixels.
                    if (overlayOpacity > 0.0 && overlayKeepsGround < 0.5) {
                        color.rgb = vec3(0.0);
                    }
                    // Its colours, or recoloured on another ramp
                    if (overlayColor.a > 0.01) {
                        float oa = overlayColor.a * overlayOpacity;
                        color = vec4(mix(color.rgb, pictureRecolour(overlayColor.rgb, overlayRecolour), oa), 1.0);
                    }
                }

                // Lighting — 0=unlit skips entirely
                if (shadingModel > 0) {
                    vec3 N = normalize(vNormal);
                    // From the camera: Azimuth on screen (0 up, 90 right), Elevation from the screen towards it
                    float la = radians(uLightAzimuth);
                    float le = radians(uLightElevation);
                    vec3 L = uLightFromCamera > 0.5
                        ? normalize(vec3(sin(la) * cos(le), cos(la) * cos(le), sin(le)))
                        : normalize(mat3(modelViewMatrix) * uSunDirection);
                    vec3 V = normalize(-vViewPosition);
                    float NdL = max(dot(N, L), 0.0);
                    float diff = NdL;
                    vec3 specTerm = vec3(0.0);

                    if (shadingModel == 1) {
                        diff = NdL;
                    } else if (shadingModel == 2) {
                        // Phong: reflection vector specular
                        vec3 R = reflect(-L, N);
                        float RdV = max(dot(R, V), 0.0);
                        float spec = pow(RdV, uShininess);
                        float specNorm = (uShininess + 2.0) / (2.0 * 3.14159);
                        specTerm = uSpecularColor * uSpecularIntensity * spec * specNorm * NdL;
                    } else if (shadingModel == 3) {
                        // Blinn-Phong: half-vector with Schlick Fresnel
                        vec3 H = normalize(L + V);
                        float NdH = max(dot(N, H), 0.0);
                        float exponent = exp2(uGlossiness * 10.0 + 1.0);
                        float spec = pow(NdH, exponent);
                        float specNorm = (exponent + 2.0) / 8.0;
                        float LdH = max(dot(L, H), 0.0);
                        float F0 = uFresnelBoost;
                        float fresnel = F0 + (1.0 - F0) * pow(1.0 - LdH, 5.0);
                        specTerm = uSpecularColor * uSpecularIntensity * spec * specNorm * fresnel * NdL;
                    } else if (shadingModel == 4) {
                        // Anisotropic: Ward model (Y-up tangent)
                        vec3 H = normalize(L + V);
                        float NdH = max(dot(N, H), 0.0);
                        float rotRad = radians(uAnisoRotation);
                        vec3 T = normalize(mat3(modelViewMatrix) * vec3(cos(rotRad), 0.0, sin(rotRad)));
                        vec3 B = cross(N, T);
                        float TdH = dot(T, H);
                        float BdH = dot(B, H);
                        float alphaT = uRoughness * (1.0 - uAnisotropy * 0.9);
                        float alphaB = uRoughness;
                        float exponent = -((TdH * TdH) / (alphaT * alphaT) + (BdH * BdH) / (alphaB * alphaB)) / max(NdH * NdH, 0.001);
                        float ward = exp(exponent) / (4.0 * 3.14159 * alphaT * alphaB * sqrt(max(NdL * max(dot(N, V), 0.0), 0.001)));
                        specTerm = uSpecularColor * uSpecularIntensity * ward * NdL;
                    }

                    float ao = 1.0 - vAO * uAoIntensity;
                    float diffLight = (uAmbient + diff * uDiffuseIntensity) * ao;
                    color.rgb = color.rgb * clamp(diffLight, 0.0, 1.5) + specTerm * ao;
                }

                // Contour lines using per-fragment elevation — skipped under an overlay (a picture or draped
                // tiles), as on the plane
                if (contourEnabled > 0.5 && overlayColor.a <= 0.01 && drapeCover <= 0.01) {
                    float elev = fragElevation;
                    vec2 texelSize = 1.0 / displacementMapSize;
                    float elevL = texture(displacementMap, vUv - vec2(texelSize.x, 0.0)).r;
                    float elevR = texture(displacementMap, vUv + vec2(texelSize.x, 0.0)).r;
                    float elevU = texture(displacementMap, vUv - vec2(0.0, texelSize.y)).r;
                    float elevD = texture(displacementMap, vUv + vec2(0.0, texelSize.y)).r;
                    float dElev = abs(elevR - elevL) + abs(elevD - elevU);

                    float minorDist = abs(mod(elev + contourInterval * 0.5, contourInterval) - contourInterval * 0.5);
                    float minorLine = 1.0 - smoothstep(0.0, dElev * contourWidth, minorDist);
                    float majorDist = abs(mod(elev + contourMajorInterval * 0.5, contourMajorInterval) - contourMajorInterval * 0.5);
                    float majorLine = 1.0 - smoothstep(0.0, dElev * contourMajorWidth, majorDist);
                    float contourMask = max(minorLine * 0.5, majorLine);
                    color.rgb = mix(color.rgb, contourColor, contourMask * contourOpacity);
                }

                fragColor = vec4(color.rgb, color.a * opacity);
            }
        `;
    }

    /**
     * Get vertex shader source
     * @private
     */
    _getVertexShader() {
        return `
            uniform sampler2D displacementMap;
            uniform vec2 displacementMapSize;
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float normMin;
            uniform float normMax;
            uniform float planeSize;
            uniform vec2 sampleOffset;
            uniform float rescaleY;
            uniform float rescaleYSurface;
            uniform float rescaleYDepth;

            varying vec2 vUv;
            varying float vElevation;
            varying float vRawElevation;
            varying float vElevGrad;
            varying vec3 vNormal;
            varying vec3 vWorldPosition;
            varying vec3 vViewPosition;
            varying float vAO;
            varying float vSlopeFactor;

            float splitDisp(float e) {
                return e * (e >= 0.0 ? rescaleYSurface : rescaleYDepth);
            }

            void main() {
                vUv = uv;

                vec2 texCoord = uv;
                float elevation = texture2D(displacementMap, texCoord).r;
                vRawElevation = elevation;

                float minZ = (normMin != 0.0 || normMax != 0.0) ? normMin : mean - (stdDev_mult * stdDev);
                float maxZ = (normMin != 0.0 || normMax != 0.0) ? normMax : mean + (stdDev_mult * stdDev);
                float clampedElevation = clamp(elevation, minZ, maxZ);
                float displacement = splitDisp(clampedElevation);
                vElevation = (clampedElevation - minZ) / (maxZ - minZ);

                vec3 displacedPosition = position;
                displacedPosition.z = displacement;

                vec4 worldPos = modelMatrix * vec4(displacedPosition, 1.0);
                vWorldPosition = worldPos.xyz;
                vViewPosition = (modelViewMatrix * vec4(displacedPosition, 1.0)).xyz;

                float texelSize = 1.0 / planeSize;
                float left  = texture2D(displacementMap, texCoord - vec2(texelSize, 0.0)).r;
                float right = texture2D(displacementMap, texCoord + vec2(texelSize, 0.0)).r;
                float up    = texture2D(displacementMap, texCoord - vec2(0.0, texelSize)).r;
                float down  = texture2D(displacementMap, texCoord + vec2(0.0, texelSize)).r;

                vElevGrad = abs(right - left) + abs(down - up);

                // Z-up: plane lies in XY, displacement in Z
                vec3 localNormal = normalize(vec3(
                    splitDisp(left) - splitDisp(right),
                    splitDisp(up) - splitDisp(down),
                    2.0
                ));
                vNormal = normalMatrix * localNormal;

                // Slope factor: how flat the surface is in local space (1.0=flat, <1=slope)
                // Camera-independent — used by headlamp mode
                vSlopeFactor = localNormal.z;

                float neighborAvg = (left + right + up + down) * 0.25;
                float curvature = neighborAvg - elevation;
                vAO = clamp(curvature / (stdDev * 0.1 + 1.0), 0.0, 1.0);

                gl_Position = projectionMatrix * modelViewMatrix * vec4(displacedPosition, 1.0);
            }
        `;
    }

    /**
     * Get fragment shader source
     * @private
     */
    _getFragmentShader() {
        return `
            uniform mat4 modelViewMatrix;
            uniform float planeSize;
            uniform sampler2D rampTexture;
            uniform float opacity;
            uniform float debugLandWater;
            uniform float viewportClipEnabled;
            uniform vec2 viewportClipMin;
            uniform vec2 viewportClipMax;
            uniform float circularClipEnabled;
            uniform vec2 circularClipCenter;
            uniform float circularClipRadius;
            uniform float contourEnabled;
            uniform float contourInterval;
            uniform float contourMajorInterval;
            uniform vec3 contourColor;
            uniform float contourOpacity;
            uniform float contourWidth;
            uniform float contourMajorWidth;
            uniform float clippingValues[6];

            // WMS overlay texture (drape-on-terrain mode)
            uniform sampler2D overlayTexture;
            uniform float overlayOpacity;
            uniform vec4 overlayBounds;  // vec4(west, south, east, north) of composite canvas
            uniform vec4 meshGeoBounds;  // vec4(west, south, east, north) of DEM mesh coverage
            uniform vec2 overlayPanOffset; // mosaic drift since last composite
            uniform float overlayKeepsGround; // 1: the gradient stays under the overlay (a picture)
            uniform vec2 overlayRecolour; // recoloured on another ramp (pictureScale.js: its scale, its slot)
${PICTURE_SCALE_GLSL}
            // Per-fragment sampling uniforms (shared with vertex shader)
            uniform sampler2D displacementMap;
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float normMin;
            uniform float normMax;
            uniform int samplingMode; // 0=per-vertex 1=per-fragment
            uniform float debugRampStops; // 0=normal, N=N-stop debug ramp (texel-center UV remap)

            // Shading — 0=unlit 1=lambert 2=phong 3=blinn-phong 4=anisotropic
            uniform int shadingModel;
            uniform float uAmbient;
            uniform float uDiffuseIntensity;
            uniform float uSpecularIntensity;
            uniform vec3 uSpecularColor;
            uniform float uShininess;
            uniform float uGlossiness;
            uniform float uFresnelBoost;
            uniform float uRoughness;
            uniform float uAnisotropy;
            uniform float uAnisoRotation;
            uniform float uAoIntensity;
            uniform float uLightAzimuth;
            uniform float uLightElevation;
            // 1: Azimuth and Elevation in the camera's frame (Lighting Mode "From Camera")
            uniform float uLightFromCamera;

            varying vec2 vUv;
            varying float vElevation;
            varying float vRawElevation;
            varying float vElevGrad;
            varying vec3 vNormal;
            varying vec3 vWorldPosition;
            varying vec3 vViewPosition;
            varying float vAO;
            varying float vSlopeFactor;
${PLANE_LIGHT_GLSL}
            void main() {
                if (vUv.x < clippingValues[0] || vUv.x > clippingValues[3] ||
                    vUv.y < clippingValues[1] || vUv.y > clippingValues[4]) discard;

                if (viewportClipEnabled > 0.5) {
                    if (vWorldPosition.x < viewportClipMin.x || vWorldPosition.x > viewportClipMax.x) discard;
                    if (vWorldPosition.z < viewportClipMin.y || vWorldPosition.z > viewportClipMax.y) discard;
                }

                if (circularClipEnabled > 0.5) {
                    float cdx = vWorldPosition.x - circularClipCenter.x;
                    float cdz = vWorldPosition.z - circularClipCenter.y;
                    if (cdx * cdx + cdz * cdz > circularClipRadius * circularClipRadius) discard;
                }

                // Elevation: per-vertex (interpolated) or per-fragment (texture lookup)
                float fragElev = vElevation;
                float fragRawElev = vRawElevation;
                float fragElevGrad = vElevGrad;
                if (samplingMode == 1) {
                    float rawE = texture2D(displacementMap, vUv).r;
                    fragRawElev = rawE;
                    float minZ = (normMin != 0.0 || normMax != 0.0) ? normMin : mean - (stdDev_mult * stdDev);
                    float maxZ = (normMin != 0.0 || normMax != 0.0) ? normMax : mean + (stdDev_mult * stdDev);
                    float clamped = clamp(rawE, minZ, maxZ);
                    fragElev = (clamped - minZ) / (maxZ - minZ);
                    float texel = 1.0 / planeSize;
                    float eR = texture2D(displacementMap, vUv + vec2(texel, 0.0)).r;
                    float eL = texture2D(displacementMap, vUv - vec2(texel, 0.0)).r;
                    float eU = texture2D(displacementMap, vUv - vec2(0.0, texel)).r;
                    float eD = texture2D(displacementMap, vUv + vec2(0.0, texel)).r;
                    fragElevGrad = abs(eR - eL) + abs(eD - eU);
                }

                // WMS overlay: dual-mode sampling with pan-offset tracking.
                // Pan: vUv + overlayPanOffset (tracks atlas mosaic drift).
                // Zoom transition: geographic remapping (meshSize ≠ olSize).
                // UV clipped to [0,1] — out-of-bounds shows gradient, not
                // stretched edge pixels from stale overlay coverage.
                vec4 overlayColor = vec4(0.0);
                if (overlayOpacity > 0.0) {
                    vec2 meshSize = meshGeoBounds.zw - meshGeoBounds.xy;
                    vec2 olSize = overlayBounds.zw - overlayBounds.xy;
                    vec2 olUv;
                    if (abs(meshSize.x - olSize.x) < 0.01 && abs(meshSize.y - olSize.y) < 0.01) {
                        olUv = vUv + overlayPanOffset;
                    } else {
                        vec2 geo = meshGeoBounds.xy + vUv * (meshGeoBounds.zw - meshGeoBounds.xy);
                        olUv = (geo - overlayBounds.xy) / (overlayBounds.zw - overlayBounds.xy);
                    }
                    if (olUv.x >= 0.0 && olUv.x <= 1.0 && olUv.y >= 0.0 && olUv.y <= 1.0) {
                        overlayColor = texture2D(overlayTexture, olUv);
                    }
                }

                // Base DEM color: gradient ramp or debug land/water
                vec4 color;
                if (debugLandWater > 0.5) {
                    if (fragRawElev > 0.0) {
                        float landIntensity = clamp(fragRawElev / 3000.0, 0.0, 1.0);
                        color = vec4(1.0, landIntensity * 0.7, 0.0, 1.0);
                    } else {
                        float waterDepth = clamp(-fragRawElev / 5000.0, 0.0, 1.0);
                        color = vec4(0.0, 0.3 + (1.0 - waterDepth) * 0.4, 0.7 + (1.0 - waterDepth) * 0.3, 1.0);
                    }
                } else {
                    float rampU = fragElev;
                    if (debugRampStops > 0.5) {
                        rampU = (0.5 + fragElev * (debugRampStops - 1.0)) / debugRampStops;
                    }
                    color = texture2D(rampTexture, vec2(rampU, 0.5));
                }
                // When overlay is active, suppress gradient to black so the
                // DEM surface keeps specularity but shows only the overlay color.
                // A picture keeps the terrain's colours around it and under its clear pixels.
                if (overlayOpacity > 0.0 && overlayKeepsGround < 0.5) {
                    color.rgb = vec3(0.0);
                }
                // Blend WMS overlay on top using overlayOpacity (its colours, or recoloured on another ramp)
                if (overlayColor.a > 0.01) {
                    float oa = overlayColor.a * overlayOpacity;
                    color = vec4(mix(color.rgb, pictureRecolour(overlayColor.rgb, overlayRecolour), oa), 1.0);
                }

                // Lighting — user-controlled. When WMS overlay is active with
                // default Unlit shading (shadingModel=0), this block is
                // skipped entirely — no gradient coloring AND no lighting.
                if (shadingModel > 0) {
                    vec3 N = normalize(vNormal);
                    vec3 localLight = dirFromAzEl(uLightAzimuth, uLightElevation);
                    // From the camera: the same direction in the camera's frame (Azimuth on screen, Elevation
                    // from the screen towards it); the Sun: in the plane's (east, north, up), its mesh's axes
                    vec3 L = uLightFromCamera > 0.5 ? localLight : planeToView(localLight);
                    vec3 V = normalize(-vViewPosition);
                    float NdL = max(dot(N, L), 0.0);
                    float diff = NdL;
                    vec3 specTerm = vec3(0.0);

                    if (shadingModel == 1) {
                        // Lambert: diffuse only, no specular
                        diff = NdL;
                    } else if (shadingModel == 2) {
                        // Phong: reflection vector specular
                        vec3 R = reflect(-L, N);
                        float RdV = max(dot(R, V), 0.0);
                        float spec = pow(RdV, uShininess);
                        float specNorm = (uShininess + 2.0) / (2.0 * 3.14159);
                        specTerm = uSpecularColor * uSpecularIntensity * spec * specNorm * NdL;
                    } else if (shadingModel == 3) {
                        // Blinn-Phong: half-vector with Schlick Fresnel
                        vec3 H = normalize(L + V);
                        float NdH = max(dot(N, H), 0.0);
                        float exponent = exp2(uGlossiness * 10.0 + 1.0);
                        float spec = pow(NdH, exponent);
                        float specNorm = (exponent + 2.0) / 8.0;
                        float LdH = max(dot(L, H), 0.0);
                        float F0 = uFresnelBoost;
                        float fresnel = F0 + (1.0 - F0) * pow(1.0 - LdH, 5.0);
                        specTerm = uSpecularColor * uSpecularIntensity * spec * specNorm * fresnel * NdL;
                    } else if (shadingModel == 4) {
                        // Anisotropic: Ward model
                        vec3 H = normalize(L + V);
                        float NdH = max(dot(N, H), 0.0);
                        // Tangent from rotation angle (in XY plane, Z=up)
                        float rotRad = radians(uAnisoRotation);
                        vec3 T = normalize(mat3(modelViewMatrix) * vec3(cos(rotRad), sin(rotRad), 0.0));
                        vec3 B = cross(N, T);
                        float TdH = dot(T, H);
                        float BdH = dot(B, H);
                        float alphaT = uRoughness * (1.0 - uAnisotropy * 0.9);
                        float alphaB = uRoughness;
                        float exponent = -((TdH * TdH) / (alphaT * alphaT) + (BdH * BdH) / (alphaB * alphaB)) / max(NdH * NdH, 0.001);
                        float ward = exp(exponent) / (4.0 * 3.14159 * alphaT * alphaB * sqrt(max(NdL * max(dot(N, V), 0.0), 0.001)));
                        specTerm = uSpecularColor * uSpecularIntensity * ward * NdL;
                    }

                    float ao = 1.0 - vAO * uAoIntensity;
                    float diffLight = (uAmbient + diff * uDiffuseIntensity) * ao;
                    // Energy conservation: clamp diffuse+specular
                    color.rgb = color.rgb * clamp(diffLight, 0.0, 1.5) + specTerm * ao;
                }

                // Contour lines — skipped when overlay active.
                if (contourEnabled > 0.5 && overlayColor.a <= 0.01) {
                    float elev = fragRawElev;
                    float dElev = fragElevGrad;
                    float minorDist = abs(mod(elev + contourInterval * 0.5, contourInterval) - contourInterval * 0.5);
                    float minorLine = 1.0 - smoothstep(0.0, dElev * contourWidth, minorDist);
                    float majorDist = abs(mod(elev + contourMajorInterval * 0.5, contourMajorInterval) - contourMajorInterval * 0.5);
                    float majorLine = 1.0 - smoothstep(0.0, dElev * contourMajorWidth, majorDist);
                    float contourMask = max(minorLine * 0.5, majorLine);
                    color.rgb = mix(color.rgb, contourColor, contourMask * contourOpacity);
                }

                gl_FragColor = vec4(color.rgb, color.a * opacity);
            }
        `;
    }

    // ================================================================
    //  GPU Tile Atlas shaders (GLSL 300 es — sampler2DArray)
    // ================================================================

    /**
     * Atlas vertex shader — samples elevation from TEXTURE_2D_ARRAY via
     * tile indirection (UV → mosaic coords → tile → atlas layer).
     * Cross-tile normal sampling for seamless lighting at boundaries.
     * @private
     */
    _getAtlasVertexShader() {
        return `
${ATLAS_UNIFORMS_GLSL}

            // The mesh's heights baked at the last commit (bakeHeights): its point
            // (i, j) at texel (i, j); centre, left, right, up, then down. Read
            // while useBake > 0.5 (two neighbouring texels instead of five
            // scattered atlas lookups a point, every frame)
            uniform highp sampler2D bakedHeights;
            uniform highp sampler2D bakedDown;
            uniform float bakeGrid;
            uniform float useBake;

            // Shared with CPU path
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float normMin;
            uniform float normMax;
            uniform float planeSize;
            uniform float rescaleY;
            uniform float rescaleYSurface;
            uniform float rescaleYDepth;

            float splitDisp(float e) {
                return e * (e >= 0.0 ? rescaleYSurface : rescaleYDepth);
            }

            // The globe's patch (globePatch; Kaveh 2026-11-15, "A: patch over the box"): each point on the
            // sphere at its mosaic pixel's longitude and latitude, in the globe's frame (0°E towards +Z, 90°E
            // towards +X, north +Y, as lonLatToSphere), its sea level and relief as the globe's grown; the
            // mesh's model matrix (the plane's place) unused
            uniform float uGlobe;
            uniform vec4 geoAffine;
            uniform float globeRadius;
            uniform float globeRescaleSurface;
            uniform float globeRescaleDepth;

            float globeLift(float e) {
                return e * (e >= 0.0 ? globeRescaleSurface : globeRescaleDepth);
            }

            out vec2 vUv;
            out float vElevation;
            out float vRawElevation;
            out float vElevGrad;
            out vec3 vNormal;
            out vec3 vWorldPosition;
            out vec3 vViewPosition;
            out float vAO;
            out float vSlopeFactor;

${ATLAS_SAMPLE_GLSL}

            /**
             * On the sphere: the point at mosaic pixel m with its height (clamped, metres), and its normal from
             * its neighbours one mosaic pixel away, east-west and north-south in its own horizon (east, north,
             * up: no difference of two nearly equal radii)
             */
            vec3 globePlace(vec2 m, float h, float l, float r, float u, float d, out vec3 normal) {
                float latDeg = geoAffine.z + m.y * geoAffine.w;
                float lon = radians(geoAffine.x + m.x * geoAffine.y);
                float lat = radians(clamp(latDeg, -90.0, 90.0));
                vec3 up = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
                vec3 east = vec3(cos(lon), 0.0, -sin(lon));
                vec3 north = cross(up, east);
                float radius = globeRadius + globeLift(h);
                // A mosaic pixel's arc east (shorter towards the poles, never under a fiftieth of its arc north:
                // the rows by a pole are a few pixels around) and north
                float stepNorth = radians(abs(geoAffine.w)) * radius;
                float stepEast = max(radians(abs(geoAffine.y)) * radius * cos(lat), 0.02 * stepNorth);
                // A neighbour past a pole is no data (the square mosaic's rows beyond): the slope from this side
                float north1 = latDeg + abs(geoAffine.w);
                float south1 = latDeg - abs(geoAffine.w);
                float hu = north1 > 90.0 ? h : u;
                float hd = south1 < -90.0 ? h : d;
                float spanNorth = (north1 > 90.0 || south1 < -90.0) ? 1.0 : 2.0;
                float slopeEast = (globeLift(r) - globeLift(l)) / (2.0 * stepEast);
                float slopeNorth = (globeLift(hu) - globeLift(hd)) / (spanNorth * stepNorth);
                normal = normalize(up - slopeEast * east - slopeNorth * north);
                return up * radius;
            }

            void main() {
                vUv = uv;

                // UV → mosaic coordinates (Y-flip: UV.y=1 is north = low mosaic Y)
                vec2 mosaic = vec2(
                    mosaicOrigin.x + uv.x * planeSize,
                    mosaicOrigin.y + (1.0 - uv.y) * planeSize
                );

                // Its height and its neighbours' one mosaic pixel away (normals):
                // baked once per commit, else looked up in the atlas
                float elevation, left, right, up, down;
                if (useBake > 0.5) {
                    ivec2 t = ivec2(floor(uv * bakeGrid + 0.5));
                    vec4 b = texelFetch(bakedHeights, t, 0);
                    elevation = b.r;
                    left = b.g;
                    right = b.b;
                    up = b.a;
                    down = texelFetch(bakedDown, t, 0).r;
                } else {
                    elevation = sampleAtlas(mosaic);
                    left  = sampleAtlas(mosaic + vec2(-1.0, 0.0));
                    right = sampleAtlas(mosaic + vec2( 1.0, 0.0));
                    up    = sampleAtlas(mosaic + vec2(0.0, -1.0));
                    down  = sampleAtlas(mosaic + vec2(0.0,  1.0));
                }
                vRawElevation = elevation;

                // Normalize elevation (same as CPU path)
                float minZ = (normMin != 0.0 || normMax != 0.0) ? normMin : mean - (stdDev_mult * stdDev);
                float maxZ = (normMin != 0.0 || normMax != 0.0) ? normMax : mean + (stdDev_mult * stdDev);
                float clampedElevation = clamp(elevation, minZ, maxZ);
                float displacement = splitDisp(clampedElevation);
                vElevation = (clampedElevation - minZ) / (maxZ - minZ);

                vElevGrad = abs(right - left) + abs(down - up);

                // Heightmap AO: Laplacian curvature (positive in valleys)
                float neighborAvg = (left + right + up + down) * 0.25;
                float curvature = neighborAvg - elevation;
                vAO = clamp(curvature / (stdDev * 0.1 + 1.0), 0.0, 1.0);

                if (uGlobe > 0.5) {
                    // On the globe: placed on the sphere (its frame is the world's)
                    vec3 globeNormal;
                    vec3 p = globePlace(mosaic, clampedElevation, clamp(left, minZ, maxZ), clamp(right, minZ, maxZ),
                        clamp(up, minZ, maxZ), clamp(down, minZ, maxZ), globeNormal);
                    vWorldPosition = p;
                    vec4 viewPos = viewMatrix * vec4(p, 1.0);
                    vViewPosition = viewPos.xyz;
                    vNormal = mat3(viewMatrix) * globeNormal;
                    vSlopeFactor = max(dot(globeNormal, normalize(p)), 0.0);
                    gl_Position = projectionMatrix * viewPos;
                } else {
                    vec3 displacedPosition = position;
                    displacedPosition.z = displacement;

                    vec4 worldPos = modelMatrix * vec4(displacedPosition, 1.0);
                    vWorldPosition = worldPos.xyz;
                    vViewPosition = (modelViewMatrix * vec4(displacedPosition, 1.0)).xyz;

                    // Z-up: plane lies in XY (x east, y north), displacement in Z. Up is the mosaic
                    // row above (north), down the one below: a rise to the north tilts the normal
                    // south (the CPU path's texture runs the other way, its up is south; this one
                    // had the CPU's sign and lit the relief mirrored north-south: Kaveh 2026-11-16)
                    vec3 localNormal = normalize(vec3(
                        splitDisp(left) - splitDisp(right),
                        splitDisp(down) - splitDisp(up),
                        2.0
                    ));
                    vNormal = normalMatrix * localNormal;
                    vSlopeFactor = localNormal.z;

                    gl_Position = projectionMatrix * modelViewMatrix * vec4(displacedPosition, 1.0);
                }
            }
        `;
    }

    /**
     * Atlas fragment shader — GLSL 300 es with full shading model support.
     * (in/out, texture(), explicit output variable).
     * @private
     */
    _getAtlasFragmentShader() {
        return `${TERRAIN_FRAGMENT_HEAD_GLSL}            void main() {
                // The draped tiles' grid coordinate, from the same mosaic pixel as the heights, and its
                // gradients (their mipmap level), taken before any branch
                vec2 drapeMosaic = vec2(mosaicOrigin.x + vUv.x * planeSize, mosaicOrigin.y + (1.0 - vUv.y) * planeSize);
                vec2 drapeG = vec2(drapeAffine.x + drapeMosaic.x * drapeAffine.y, drapeAffine.z + drapeMosaic.y * drapeAffine.w);
                vec2 drapeGdx = dFdx(drapeG);
                vec2 drapeGdy = dFdy(drapeG);

                if (vUv.x < clippingValues[0] || vUv.x > clippingValues[3] ||
                    vUv.y < clippingValues[1] || vUv.y > clippingValues[4]) discard;

                if (viewportClipEnabled > 0.5) {
                    if (vWorldPosition.x < viewportClipMin.x || vWorldPosition.x > viewportClipMax.x) discard;
                    if (vWorldPosition.z < viewportClipMin.y || vWorldPosition.z > viewportClipMax.y) discard;
                }

                if (circularClipEnabled > 0.5) {
                    float cdx = vWorldPosition.x - circularClipCenter.x;
                    float cdz = vWorldPosition.z - circularClipCenter.y;
                    if (cdx * cdx + cdz * cdz > circularClipRadius * circularClipRadius) discard;
                }

                // Elevation: per-vertex (interpolated) or per-fragment (atlas lookup)
                float fragElev = vElevation;
                float fragRawElev = vRawElevation;
                float fragElevGrad = vElevGrad;
                if (samplingMode == 1) {
                    vec2 mosaic = drapeMosaic;
                    float rawE = sampleAtlasFrag(mosaic);
                    fragRawElev = rawE;
                    float minZ = (normMin != 0.0 || normMax != 0.0) ? normMin : mean - (stdDev_mult * stdDev);
                    float maxZ = (normMin != 0.0 || normMax != 0.0) ? normMax : mean + (stdDev_mult * stdDev);
                    float clamped = clamp(rawE, minZ, maxZ);
                    fragElev = (clamped - minZ) / (maxZ - minZ);
                    float eR = sampleAtlasFrag(mosaic + vec2(1.0, 0.0));
                    float eL = sampleAtlasFrag(mosaic + vec2(-1.0, 0.0));
                    float eU = sampleAtlasFrag(mosaic + vec2(0.0, -1.0));
                    float eD = sampleAtlasFrag(mosaic + vec2(0.0, 1.0));
                    fragElevGrad = abs(eR - eL) + abs(eD - eU);
                }

                // WMS overlay: dual-mode sampling with pan-offset tracking.
                vec4 overlayColor = vec4(0.0);
                if (overlayOpacity > 0.0) {
                    vec2 meshSize = meshGeoBounds.zw - meshGeoBounds.xy;
                    vec2 olSize = overlayBounds.zw - overlayBounds.xy;
                    vec2 olUv;
                    // On the globe's patch its picture is placed by longitude and latitude, never by the
                    // plane's pan offset (its composite is the plane's)
                    if (uGlobe < 0.5 && abs(meshSize.x - olSize.x) < 0.01 && abs(meshSize.y - olSize.y) < 0.01) {
                        olUv = vUv + overlayPanOffset;
                    } else {
                        vec2 geo = meshGeoBounds.xy + vUv * (meshGeoBounds.zw - meshGeoBounds.xy);
                        olUv = (geo - overlayBounds.xy) / (overlayBounds.zw - overlayBounds.xy);
                    }
                    if (olUv.x >= 0.0 && olUv.x <= 1.0 && olUv.y >= 0.0 && olUv.y <= 1.0) {
                        overlayColor = texture(overlayTexture, olUv);
                    }
                }

${TERRAIN_COLOUR_GLSL}
            }
        `;
    }

    /**
     * Load metadata for a tiled DEM dataset
     * @param {string} metadataUrl - URL to metadata JSON
     * @returns {Promise<Object>}
     */
    async loadMetadata(metadataUrl) {
        try {
            const response = await fetch(metadataUrl);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            this.metadata = await response.json();

            // Update settings from metadata
            if (this.metadata.Mean !== undefined) {
                this.settings.mean = this.metadata.Mean;
            }
            if (this.metadata.StdDev !== undefined) {
                this.settings.stdDev = this.metadata.StdDev;
            }
            if (this.metadata.normMin !== undefined) {
                this.settings.normMin = this.metadata.normMin;
            }
            if (this.metadata.normMax !== undefined) {
                this.settings.normMax = this.metadata.normMax;
            }
            if (this.metadata.stopColors) {
                this.gradientStops = this.metadata.stopColors.map((s) => ({
                    position: s.position / 100, // Normalize 0-100 → 0-1
                    color: s.color,
                }));
                this._updateGradientTexture();
            }

            // Update material uniforms
            this._updateMaterialUniforms();

            log.info(`Metadata loaded: ${this.metadata.width}x${this.metadata.height}`);
            return this.metadata;
        } catch (error) {
            log.error('Failed to load metadata:', error);
            throw error;
        }
    }

    /**
     * Update material uniforms from settings
     * @private
     */
    _updateMaterialUniforms() {
        if (!this.planeMaterial) return;

        const uniforms = this.planeMaterial.uniforms;
        uniforms.mean.value = this.settings.mean || 0;
        uniforms.stdDev.value = this.settings.stdDev || 1;
        uniforms.stdDev_mult.value = this.settings.stdDevMult;
        uniforms.normMin.value = this.settings.normMin || 0;
        uniforms.normMax.value = this.settings.normMax || 0;
        uniforms.rescaleY.value = this.settings.rescaleY;
        uniforms.opacity.value = this.settings.opacity;

        // The globe's quadtree: the same normalisation and opacity
        const qu = this._globeQuadtree?.material?.uniforms;
        if (qu) {
            qu.mean.value = this.settings.mean || 0;
            qu.stdDev.value = this.settings.stdDev || 1;
            qu.stdDev_mult.value = this.settings.stdDevMult;
            qu.normMin.value = this.settings.normMin || 0;
            qu.normMax.value = this.settings.normMax || 0;
            qu.opacity.value = this.settings.opacity;
        }

        // Sync shared uniforms to spherical material
        if (this.sphereMaterial) {
            const su = this.sphereMaterial.uniforms;
            su.mean.value = this.settings.mean || 0;
            su.stdDev.value = this.settings.stdDev || 1;
            su.stdDev_mult.value = this.settings.stdDevMult;
            su.normMin.value = this.settings.normMin || 0;
            su.normMax.value = this.settings.normMax || 0;
            su.rescaleY.value = this.settings.sphericalRescaleY;
            su.opacity.value = this.settings.opacity;
            // Sync displacement map size for correct texel calculations
            if (this.displacementTexture && this.displacementTexture.image) {
                su.displacementMapSize.value.set(
                    this.displacementTexture.image.width,
                    this.displacementTexture.image.height
                );
            }
        }
    }

    /**
     * Anchor the per-renderer metres→world-Y conversion. Planar baseY should
     * equal `APP.WORLD_Y_PER_METER` (matches the volumetric-slot scaling in
     * `ViewportManager.updateMeshScale`) so DEM vertex displacement glues to
     * the volume's depth axis at every exag multiplier.
     */
    setBaseRescales(baseY, baseSphericalY) {
        this.settings.rescaleY = baseY;
        this.settings.sphericalRescaleY = baseSphericalY;
        if (this.planeMaterial) {
            this.planeMaterial.uniforms.rescaleYSurface.value = baseY;
            this.planeMaterial.uniforms.rescaleYDepth.value = baseY;
        }
        this._baseRescaleY = baseY;
        this._baseSphericalRescaleY = baseSphericalY;
    }

    /**
     * Set elevation exaggeration multiplier.
     * @param {number} surfMult - Surface multiplier (1.0 = default, 0 = flat)
     * @param {number} [depthMult] - Depth multiplier (defaults to surfMult)
     */
    setElevationExaggeration(surfMult, depthMult) {
        // Accept (surfMult, depthMult) or single (mult) for backward compat
        if (depthMult === undefined) depthMult = surfMult;
        this._elevationExaggeration = surfMult; // legacy compat
        this._surfaceExaggeration = surfMult;
        this._depthExaggeration = depthMult;
        if (this._baseRescaleY !== null) {
            this.settings.rescaleY = this._baseRescaleY * surfMult; // legacy
            const rySurf = this._baseRescaleY * surfMult;
            const ryDepth = this._baseRescaleY * depthMult;
            if (this.planeMaterial) {
                this.planeMaterial.uniforms.rescaleYSurface.value = rySurf;
                this.planeMaterial.uniforms.rescaleYDepth.value = ryDepth;
            }
            if (this._atlasMaterial) {
                this._atlasMaterial.uniforms.rescaleYSurface.value = rySurf;
                this._atlasMaterial.uniforms.rescaleYDepth.value = ryDepth;
            }
            // Keep inactive CPU material synchronized so atlas→CPU fallback
            // preserves current factors without re-applying.
            if (this._cpuMaterial && this._cpuMaterial !== this.planeMaterial) {
                this._cpuMaterial.uniforms.rescaleYSurface.value = rySurf;
                this._cpuMaterial.uniforms.rescaleYDepth.value = ryDepth;
            }
            // The quadtree laid flat on the plane: the same vertical rule (the Depth-Glue invariant)
            const qu = this._globeQuadtree?.material?.uniforms;
            if (qu?.rescaleYSurface) {
                qu.rescaleYSurface.value = rySurf;
                qu.rescaleYDepth.value = ryDepth;
            }
        }
        // (the quadtree's culling reads the relief's bounds: applySphereRelief tells it)
        applySphereRelief(this);
    }

    /**
     * The globe grown k times under the camera (Kaveh 2026-11-15, "Globe grows, camera stays": GlobeCamera.js draws
     * it): its relief and its lift above sea level divided by k, so that grown they keep the plane's scale ("Like the
     * plane": the slider still shows its exaggeration).
     * @param {number} k - At least 1
     */
    setSphereGrowth(k) {
        this._sphereGrowth = k > 1 ? k : 1;
        applySphereRelief(this);
    }

    /**
     * Set opacity for both planar and spherical materials
     * @param {number} value - Opacity 0-1
     */
    setOpacity(value) {
        this.settings.opacity = value;
        if (this.planeMaterial) {
            this.planeMaterial.uniforms.opacity.value = value;
        }
        if (this.sphereMaterial) {
            this.sphereMaterial.uniforms.opacity.value = value;
        }
        const qu = this._globeQuadtree?.material?.uniforms;
        if (qu) qu.opacity.value = value;
    }

    /**
     * Set a WMS overlay texture that drapes on the DEM surface. The shader
     * remaps the overlay from its own geographic bounds to the mesh's
     * current bounds, so a stale overlay composited for old zoom stays
     * geographically correct on the new mesh.
     * @param {THREE.Texture|null} texture
     * @param {number} [opacity=1.0]
     * @param {{ west, south, east, north }|null} [bounds] — geographic
     *     extent of the composite canvas. When set, updates overlayBounds
     *     so the shader can remap UV across zoom transitions.
     * @param {boolean} [keepGround] — the terrain keeps its colours around
     *     the overlay and under its clear pixels (a picture), rather than
     *     black; unchanged when not given, off without a texture.
     */
    setOverlayTexture(texture, opacity = 1.0, bounds = null, keepGround = undefined) {
        // The plane's picture, kept for the plane: on the globe's patch its materials show the globe's
        const prev = this._planeOverlay;
        this._planeOverlay = texture
            ? { texture, opacity, bounds: bounds ?? prev?.bounds ?? null, keepGround: keepGround ?? prev?.keepGround }
            : null;
        // The quadtree laid flat on the plane shows it by longitude and latitude (phase 5)
        if (this._globeQuadtree?.frame === 'plane') this._quadtreeOverlayOn();
        if (this._patch) return;
        // The image's geographic centre, from which commits place it on the
        // ground shown (applyMeshGeo): its box's, as composited (the view's
        // box, ahead of the mosaic while panning, never assumed to match it).
        // Without bounds (an opacity change) the image and its box stay.
        if (bounds) {
            this._overlayCompositeGeoCenter = {
                lon: (bounds.west + bounds.east) / 2,
                lat: (bounds.south + bounds.north) / 2,
            };
        } else if (!this._overlayCompositeGeoCenter && this.metadata) {
            // No box ever given: centred on the mosaic committed, at its zoom
            const mo = this.planeMaterial?.uniforms?.mosaicOrigin?.value;
            if (mo) {
                const zc = this._renderedZoom ?? this.zoom;
                const msc = (this.tileSize * (1 << zc)) / this.metadata.width;
                const axc = Math.round((this.alignmentOffset?.x || 0) * msc);
                const ayc = Math.round((this.alignmentOffset?.y || 0) * msc);
                const oYc = (this.tileSize * (1 << zc) - this.metadata.height * msc) / 2;
                const cpxc = (mo.x - axc) + this.planeSize / 2;
                const cpyc = (mo.y - ayc) + this.planeSize / 2;
                this._overlayCompositeGeoCenter = {
                    lon: this.metadata.minX + (cpxc / msc) * this.metadata.resX,
                    lat: this.metadata.maxY + ((cpyc - oYc) / msc) * this.metadata.resY,
                };
            }
        }
        const mats = [this.planeMaterial, this._cpuMaterial, this._atlasMaterial];
        for (const mat of mats) {
            if (!mat?.uniforms) continue;
            if (mat.uniforms.overlayTexture) mat.uniforms.overlayTexture.value = texture;
            if (mat.uniforms.overlayOpacity) mat.uniforms.overlayOpacity.value = texture ? opacity : 0.0;
            if (mat.uniforms.overlayKeepsGround && (keepGround !== undefined || !texture)) {
                mat.uniforms.overlayKeepsGround.value = texture && keepGround ? 1.0 : 0.0;
            }
            if (bounds && mat.uniforms.overlayBounds) {
                mat.uniforms.overlayBounds.value.set(bounds.west, bounds.south, bounds.east, bounds.north);
            }
            // Placed on the ground this material shows now (pan offset and meshGeoBounds)
            applyMeshGeo(this, mat);
        }
    }

    /**
     * A draped overlay on the globe: its image over a longitude / latitude
     * box, drawn on the displaced globe as the plane draws its composite.
     * @param {THREE.Texture|null} texture - North up
     * @param {number} [opacity=1.0]
     * @param {{ west, south, east, north }|null} [bounds] - The image's box (degrees)
     * @param {boolean} [keepGround] - The terrain keeps its colours around the
     *     image and under its clear pixels (a picture); unchanged when not
     *     given, off without a texture.
     */
    setGlobeOverlay(texture, opacity = 1.0, bounds = null, keepGround = undefined) {
        const prev = this._globeOverlay;
        this._globeOverlay = texture
            ? { texture, opacity, bounds: bounds ?? prev?.bounds ?? null, keepGround: keepGround ?? prev?.keepGround }
            : null;
        // On the globe's patch the atlas material shows it, placed by longitude and latitude; the quadtree's on the globe
        if (this._patch) this._globeOverlayOn(this._atlasMaterial);
        this._quadtreeOverlayOn();
        const u = this.sphereMaterial?.uniforms;
        if (!u) return;
        u.overlayTexture.value = texture;
        u.overlayOpacity.value = texture ? opacity : 0.0;
        if (keepGround !== undefined || !texture) u.overlayKeepsGround.value = texture && keepGround ? 1.0 : 0.0;
        if (bounds) u.overlayBounds.value.set(bounds.west, bounds.south, bounds.east, bounds.north);
    }

    /**
     * The atlas material's picture: on the globe's patch the globe's (its image over its box, north up, as the
     * sphere takes it), on the plane the plane's composite.
     * @private
     */
    _applyOverlays() {
        // The quadtree's material shows its frame's (Kaveh 2026-11-21, "Globe Quadtree" phase 3; the plane's, phase 5)
        this._quadtreeOverlayOn();
        if (!this._patch) {
            const o = this._planeOverlay;
            this.setOverlayTexture(o?.texture ?? null, o?.opacity ?? 1.0, o?.bounds ?? null, o?.keepGround);
            return;
        }
        this._globeOverlayOn(this._atlasMaterial);
    }

    /**
     * A material's picture: the globe's (its image over its box, north up, placed by longitude and latitude)
     * @param {THREE.ShaderMaterial|null|undefined} material - The patch's atlas material, or the quadtree's
     * @private
     */
    _globeOverlayOn(material) {
        pictureOn(material, this._globeOverlay);
    }

    /**
     * The quadtree's picture: its frame's, placed by longitude and latitude (the globe's image on the globe; laid flat
     * on the plane, the plane's composite over its box: Kaveh 2026-11-20, phase 5)
     * @param {THREE.ShaderMaterial|null|undefined} [material] - The quadtree's (default its renderer's)
     * @private
     */
    _quadtreeOverlayOn(material = this._globeQuadtree?.material) {
        pictureOn(material, this._globeQuadtree?.frame === 'plane' ? this._planeOverlay : this._globeOverlay);
    }

    /** The draped overlay's opacity, on the plane and the globe, its images kept. */
    setOverlayOpacity(opacity) {
        this.setOverlayTexture(this._planeOverlay?.texture ?? null, opacity);
        this.setGlobeOverlay(this._globeOverlay?.texture ?? null, opacity);
    }

    /**
     * The plane as last committed, for draped tiles (src/layers/DrapeTiles.js): its zoom and its mosaic
     * origin and size as the atlas shader holds them. Null before its first commit or off the atlas path.
     * @returns {{zoom: number, x: number, y: number, size: number}|null}
     */
    drapeFrame() {
        const mat = this._atlasMaterial;
        if (!mat || this.planeMaterial !== mat || this._renderedZoom == null || !this.metadata) return null;
        const u = mat.uniforms;
        return { zoom: this._renderedZoom, x: u.mosaicOrigin.value.x, y: u.mosaicOrigin.value.y, size: u.planeSize.value };
    }

    /**
     * Draped layers read tile by tile (src/layers/DrapeTiles.js, Kaveh 2026-11-14 "per-tile drape"), bottom to
     * top, in the plane's atlas shader, the whole globe's or the globe's quadtree's (Kaveh 2026-11-21, its own per
     * point levels: GlobeQuadtree.setDrape); the others read none (their maps are not these). Null: none on any (a
     * draped picture, if any, paints them as before).
     * @param {{globe?: boolean, quadtree?: boolean, atlas: THREE.Texture, map: THREE.Texture, affine: number[],
     *   keepsGround: boolean, layers: {x0: number, y0: number, cols: number, rows: number, row: number, scale: number,
     *   opacity: number, landOnly?: boolean, recolour?: number[]}[]}|null} state - For the globe or the plane; the
     *   tiles' array texture, the layers' maps (one texture, a band of rows each), the overlay grid at the finest
     *   layer's level as an affine (cx, sx, cy, sy) of the plane's mosaic pixel or of the globe's longitude and
     *   latitude, and per layer its window, its first map row, its scale from the finest level, its opacity, whether
     *   it shows on land only and its recolouring (pictureScale.js rc). For the quadtree: GlobeQuadtree.setDrape's
     */
    setDrapeTiles(state) {
        const globe = !!state?.globe;
        const quadtree = !!state?.quadtree;
        const target = quadtree ? null : globe ? this.sphereMaterial : this._atlasMaterial;
        for (const m of [this._atlasMaterial, this.sphereMaterial]) {
            if (m !== target && m?.uniforms?.drapeCount) m.uniforms.drapeCount.value = 0;
        }
        this._globeQuadtree?.setDrape(quadtree ? state : null);
        if (quadtree) return;
        const u = target?.uniforms;
        if (!u?.drapeCount) return;
        const layers = state?.layers ?? [];
        const count = Math.min(layers.length, u.drapeBox.value.length);
        u.drapeCount.value = count;
        if (!count) return;
        u.drapeAtlas.value = state.atlas;
        u.drapeMap.value = state.map;
        u.drapeAffine.value.set(...state.affine);
        for (let i = 0; i < count; i++) {
            const l = layers[i];
            u.drapeBox.value[i].set(l.x0, l.y0, l.cols, l.rows);
            u.drapeLayer.value[i].set(l.row, l.scale, l.opacity, l.landOnly ? 1 : 0);
            u.drapeRecolour.value[i].set(l.recolour?.[0] ?? 0, l.recolour?.[1] ?? 0);
        }
        u.drapeKeepsGround.value = state.keepsGround ? 1.0 : 0.0;
    }

    /**
     * The draped picture (a layer alone painting the terrain, plane and globe) recoloured on its layer's ramp
     * (Kaveh 2026-11-28, "Server Bitmap": pictureScale.js); null: as drawn (a stack's image comes recoloured)
     * @param {number[]|null} rc - [its scale: 0 as drawn, 1 its legend's, 2 its brightness; its slot]
     */
    setOverlayRecolour(rc) {
        this._overlayRecolour = [rc?.[0] ?? 0, rc?.[1] ?? 0];
        const mats = [this.planeMaterial, this._cpuMaterial, this._atlasMaterial, this.sphereMaterial];
        for (const mat of [...mats, this._globeQuadtree?.material]) {
            mat?.uniforms?.overlayRecolour?.value.set(...this._overlayRecolour);
        }
    }

    /**
     * Update the mesh's geographic bounds uniform: the ground the mosaic on
     * the plane shows, never the view's. Each commit sets it already
     * (commitMeshGeo); the flight's DemSync sets the same box each frame.
     * @param {{ west, south, east, north }} bounds
     */
    setMeshGeoBounds(bounds) {
        const mats = [this.planeMaterial, this._cpuMaterial, this._atlasMaterial];
        for (const mat of mats) {
            if (!mat?.uniforms?.meshGeoBounds) continue;
            let w = bounds.west, s = bounds.south, e = bounds.east, n = bounds.north;
            // Normalize to the overlay composite frame so the unequal-span
            // shader branch produces bounded UV even after phase rebases.
            if (this._wrapLatitude && mat.uniforms.overlayBounds) {
                const ob = mat.uniforms.overlayBounds.value;
                const obCx = (ob.x + ob.z) / 2;
                const obCy = (ob.y + ob.w) / 2;
                const mCx = (w + e) / 2, mCy = (s + n) / 2;
                let dx = mCx - obCx;
                while (dx > 180) dx -= 360;
                while (dx < -180) dx += 360;
                const sx = dx - (mCx - obCx);
                w += sx; e += sx;
                let dy = mCy - obCy;
                while (dy > 90) dy -= 180;
                while (dy < -90) dy += 180;
                const sy = dy - (mCy - obCy);
                s += sy; n += sy;
            }
            mat.uniforms.meshGeoBounds.value.set(w, s, e, n);
        }
    }

    /**
     * Set a shading uniform across all materials (planar CPU, atlas, spherical, the globe's quadtree).
     * @param {string} name - Uniform name (e.g. 'shadingModel')
     * @param {*} value
     */
    _setShadingUniform(name, value) {
        const mats = [
            this.planeMaterial,
            this._cpuMaterial,
            this._atlasMaterial,
            this.sphereMaterial,
            this._globeQuadtree?.material,
        ];
        for (const m of mats) {
            if (m && m.uniforms[name]) m.uniforms[name].value = value;
        }
    }

    setShadingModel(mode) {
        const map = { unlit: 0, lambert: 1, phong: 2, 'blinn-phong': 3, anisotropic: 4 };
        const v = typeof mode === 'string' ? (map[mode] ?? 3) : mode;
        this.settings.shadingModel = v;
        this._setShadingUniform('shadingModel', v);
    }

    setAmbient(v) {
        this.settings.ambient = v;
        this._setShadingUniform('uAmbient', v);
    }
    setDiffuseIntensity(v) {
        this.settings.diffuseIntensity = v;
        this._setShadingUniform('uDiffuseIntensity', v);
    }
    setSpecularIntensity(v) {
        this.settings.specularIntensity = v;
        this._setShadingUniform('uSpecularIntensity', v);
    }
    setSpecularColor(v) {
        // v is a numeric hex (0xffffff) or already an array
        if (typeof v === 'number') {
            this.settings.specularColor = [((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255];
        } else {
            this.settings.specularColor = v;
        }
        const mats = [
            this.planeMaterial,
            this._cpuMaterial,
            this._atlasMaterial,
            this.sphereMaterial,
            this._globeQuadtree?.material,
        ];
        for (const m of mats) {
            if (m && m.uniforms.uSpecularColor) {
                m.uniforms.uSpecularColor.value.set(...this.settings.specularColor);
            }
        }
    }
    setShininess(v) {
        this.settings.shininess = v;
        this._setShadingUniform('uShininess', v);
    }
    setGlossiness(v) {
        this.settings.glossiness = v;
        this._setShadingUniform('uGlossiness', v);
    }
    setFresnelBoost(v) {
        this.settings.fresnelBoost = v;
        this._setShadingUniform('uFresnelBoost', v);
    }
    setRoughness(v) {
        this.settings.roughness = v;
        this._setShadingUniform('uRoughness', v);
    }
    setAnisotropy(v) {
        this.settings.anisotropy = v;
        this._setShadingUniform('uAnisotropy', v);
    }
    setAnisoRotation(v) {
        this.settings.anisoRotation = v;
        this._setShadingUniform('uAnisoRotation', v);
    }
    setAoIntensity(v) {
        this.settings.aoIntensity = v;
        this._setShadingUniform('uAoIntensity', v);
    }
    setLightAzimuth(v) {
        this.settings.lightAzimuth = v;
        this._setShadingUniform('uLightAzimuth', v);
        this._applySun();
    }
    setLightElevation(v) {
        this.settings.lightElevation = v;
        this._setShadingUniform('uLightElevation', v);
        this._applySun();
    }

    /**
     * The Lighting Mode (Kaveh 2026-11-16, both projections): 'camera' ("From Camera", the app's default): the light rides
     * with the camera, Light Azimuth on screen (0 up, 90 right, 315 upper left) and Light Elevation from the screen
     * towards the camera (90: straight from it); 'sun' ("Sun"): from Light Azimuth and Elevation above the horizon,
     * the plane's, or on the globe the data viewport centre's (setSunFrame).
     * @param {'camera'|'sun'} mode
     */
    setLightingMode(mode) {
        this.settings.lightingMode = mode === 'sun' ? 'sun' : 'camera';
        this._setShadingUniform('uLightFromCamera', this.settings.lightingMode === 'camera' ? 1 : 0);
    }

    /**
     * The globe's data viewport centre's frame (Kaveh 2026-11-14, "Everything lit follows it"): on the globe the
     * light's azimuth (from north towards east) and elevation are measured from that centre's horizon, its east and
     * north as the arrows turn them, so the centre is lit as the plane is.
     * @param {THREE.Quaternion} frame - The centre (local +Z), its east (+X) and north (+Y) (GlobeViewport.frame)
     */
    setSunFrame(frame) {
        this._sunFrame.copy(frame);
        this._applySun();
    }

    /** @returns {THREE.Vector3} The Sun's direction in the world's (and the sphere's) frame */
    _sunDirection(out = new THREE.Vector3()) {
        const a = THREE.MathUtils.degToRad(this.settings.lightAzimuth);
        const e = THREE.MathUtils.degToRad(this.settings.lightElevation);
        return out.set(Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)).applyQuaternion(this._sunFrame);
    }

    _applySun() {
        for (const mat of [this.sphereMaterial, this._atlasMaterial, this._globeQuadtree?.material]) {
            const u = mat?.uniforms?.uSunDirection;
            if (u) this._sunDirection(u.value);
        }
    }
    setSamplingMode(v) {
        this.settings.samplingMode = v;
        this._setShadingUniform('samplingMode', v);
    }

    /**
     * Set dataset visibility (from outliner eye toggle)
     * @param {boolean} visible
     */
    setVisible(visible) {
        this._datasetVisible = visible;
        if (this.planeMesh) {
            this.planeMesh.visible = visible && this.planeEngine && !this._planeStale;
        }
        this._showSphere();
        // The quadtree: drawn and fed while shown
        this._globeQuadtree?.setShown(visible && this._quadtree);
        // The whole sphere (no patch, no quadtree): its mesh and its globe texture
        const sphere = visible && this.projection === 'spherical' && !this._patch && !this._quadtree;
        if (sphere) {
            this._globeDetail();
            this._globeAtLevel();
        }
        // If becoming visible in spherical mode, ensure globe texture is loaded
        if (sphere && !this._globeDisplacementTexture) {
            this._loadGlobeTiles();
        }
    }

    /** The globe shown: GLOBE_TESSELLATION the first time, unless a level was set (planar boots stay light) */
    _globeDetail() {
        if (!this._sphereDetailChosen) this.setSphereTessellation(DEMTileRenderer.GLOBE_TESSELLATION);
    }

    /**
     * The globe's level: the Data Resolution level (one picked in planar too),
     * at most the best whole-world level; Auto: that one (Level 4 for GEBCO).
     * @returns {number}
     */
    globeLevel() {
        const best = this.getBestGlobeZoom();
        return this._userZoom != null ? Math.min(this._userZoom, best) : best;
    }

    /** The globe shown at its level: a cached globe texture of another level goes (a load follows). */
    _globeAtLevel() {
        const level = this.globeLevel();
        if (this._globeDisplacementTexture && (this._globeZoom ?? this.getBestGlobeZoom()) !== level) {
            this._globeDisplacementTexture.dispose();
            this._globeDisplacementTexture = null;
        }
        this._globeZoom = level;
    }

    /**
     * Whether the plane's engine draws (its tiles, atlas, mesh): on the plane, and on the globe as its patch over
     * the data viewport's box (globePatch; Kaveh 2026-11-15, "A: patch over the box").
     * @returns {boolean}
     */
    get planeEngine() {
        // Not under the plane's quadtree (Kaveh 2026-11-20, phase 5): its nodes draw the plane
        return (this.projection === 'planar' && !this._quadtree) || this._patch;
    }

    /**
     * The tiles the globe's patch reads (Kaveh 2026-11-18, the seam at 180°): its window's mosaic pixels from its
     * origin, its last column (UV 1) and the pixel past each side its points' normals read. A window of every
     * longitude closes on itself: its east edge reads the tiles its west edge starts with, wrapped, where the
     * plane's range (its last pixel, CoordinateTransforms.calculateVisibleTileRange) left a wall at the antimeridian.
     * @param {number} moX - The window's mosaic origin (snapped, aligned)
     * @param {number} moY
     * @returns {{sX: number, eX: number, sY: number, eY: number}} Tile columns and rows, unwrapped
     */
    _patchTileRange(moX, moY) {
        const ts = this.tileSize;
        const ps = this.planeSize;
        return {
            sX: Math.floor((moX - 1) / ts),
            eX: Math.floor((moX + ps + 1) / ts),
            sY: Math.floor((moY - 1) / ts),
            eY: Math.floor((moY + ps + 1) / ts),
        };
    }

    /**
     * The tiles of the globe patch's box inside its window (Kaveh 2026-11-19, "Cut the cost now"): its box (what the
     * camera sees with its margin, _patchView) and a tile around it, its columns on the copy nearest the window's
     * (both unwrapped). The window's square holds more (a wide box's rows above and below it): those are out of view,
     * neither fetched nor needed (their parents in the map).
     * @param {number} zoom
     * @param {number} sX - The window's tile columns and rows (unwrapped)
     * @param {number} eX
     * @param {number} sY
     * @param {number} eY
     * @returns {{startX: number, endX: number, startY: number, endY: number}|null} null: no box
     */
    _patchTileBox(zoom, sX, eX, sY, eY) {
        const v = this._patchView;
        const m = this.metadata;
        if (!v || !m) return null;
        const ts = this.tileSize;
        const n = 1 << zoom;
        const mosaic = ts * n;
        const ms = mosaic / m.width;
        const offY = (mosaic - m.height * ms) / 2;
        // As latLonToMosaicPixel, unwrapped: a box east past 180° or down to the south pole must not fold
        const col = (lon) => Math.floor((((lon - m.minX) / m.resX) * ms) / ts);
        const row = (lat) => Math.floor((((lat - m.maxY) / m.resY) * ms + offY) / ts);
        let x0 = col(v.lonMin) - 1;
        let x1 = col(v.lonMax) + 1;
        // The box's columns on the copy nearest the window's
        const shift = Math.round((sX + eX - x0 - x1) / 2 / n) * n;
        x0 = Math.max(sX, x0 + shift);
        x1 = Math.min(eX, x1 + shift);
        const y0 = Math.max(sY, row(v.latMax) - 1);
        const y1 = Math.min(eY, row(v.latMin) + 1);
        if (x1 < x0 || y1 < y0) return null;
        return { startX: x0, endX: x1, startY: y0, endY: y1 };
    }

    /**
     * Whether the globe would be drawn as the patch in a projection: asked for (globePatch), on the atlas path
     * (the patch is its shader) with the atlas there.
     * @param {string} [mode] - 'planar' | 'spherical' (default: the one shown)
     * @returns {boolean}
     */
    drawsPatch(mode = this.projection) {
        return (
            mode === 'spherical' &&
            this._globePatch &&
            this._globeStructure !== 'quadtree' &&
            !!(this._atlasWanted ?? this.useAtlas) &&
            !!this._tileAtlas &&
            !!this._atlasMaterial
        );
    }

    /**
     * Whether a projection would be drawn as the quadtree (Kaveh 2026-11-20, Acceleration Structure "Quadtree"; the
     * plane too from phase 5): its structure asked for, on the atlas path (its shader reads the atlas) with the atlas
     * there, 256-pixel tiles.
     * @param {string} [mode] - 'planar' | 'spherical' (default: the one shown)
     * @returns {boolean}
     */
    drawsQuadtree(mode = this.projection) {
        const structure = mode === 'spherical' ? this._globeStructure : mode === 'planar' ? this._planeStructure : null;
        return (
            structure === 'quadtree' &&
            this.tileSize === 256 &&
            !!(this._atlasWanted ?? this.useAtlas) &&
            !!this._tileAtlas &&
            !!this._atlasMaterial
        );
    }

    /**
     * The level drawn at a point (Kaveh 2026-11-20, "Globe Quadtree": hover, the probe and the CPU readers "read the
     * level drawn there"): under the quadtree (the globe's, or the plane's from phase 5) each point its node's
     * (GlobeQuadtree.levelAt, with its pixels' place); elsewhere null, the readers reading the zoom as before
     * @param {number} lon - Degrees
     * @param {number} lat
     * @param {Object} [out] - Receives {level, data, z, affine, top, bottom, width}
     * @returns {Object|null}
     */
    levelAt(lon, lat, out = {}) {
        if (!this._quadtree) return null;
        return this._globeQuadtree?.levelAt(lon, lat, out) ?? null;
    }

    /**
     * Whether its quadtree shows its terrain now (drawn, its roots in), either projection
     * @returns {boolean}
     */
    quadtreeShown() {
        return this._quadtree && !!this._globeQuadtree?.group.visible;
    }

    /**
     * The plane's frame its quadtree draws in (Kaveh 2026-11-20, phase 5): the data viewport's centre, world units per
     * degree, sea level's Y (GlobeQuadtree.planePlace); null when the quadtree does not draw the plane
     * @returns {{lon: number, lat: number, s: number, y0: number}|null}
     */
    quadtreePlace() {
        return this._quadtree && this.projection === 'planar' ? (this._globeQuadtree?.place ?? null) : null;
    }

    /** @returns {boolean} Whether its globe shows: its quadtree, its patch (the plane's mesh on the sphere) or the sphere */
    globeShown() {
        if (this._quadtree) return !!this._globeQuadtree?.group.visible;
        return this._patch ? !!this.planeMesh?.visible : !!this.sphereMesh?.visible;
    }

    /**
     * Degrees between a globe point and the neighbours its normal is read from (hover's disc, the probe): a pixel of
     * the level drawn there (the quadtree's at that point, the patch's level), else of the whole sphere's texture
     * @param {number} lon
     * @param {number} lat
     * @returns {number}
     */
    globeStepAt(lon, lat) {
        if (this._quadtree) {
            const level = this.levelAt(lon, lat)?.level ?? this._globeQuadtree?.stats.middle?.data ?? this.zoom;
            return 360 / (this.tileSize * 2 ** level);
        }
        // The globe's patch, the plane's one-level window: a pixel of the level committed
        if (this._patch || (this.projection === 'planar' && this.planeEngine)) {
            return 360 / (this.tileSize * 2 ** (this._renderedZoom ?? this.zoom));
        }
        return 360 / (this.sphereMaterial?.uniforms?.displacementMapSize?.value?.x || 4096);
    }

    /**
     * The globe's Acceleration Structure (Kaveh 2026-11-20): 'patch' (Visible Patch) or 'quadtree'. On the globe it
     * takes over at once (its host places it: onPatchChanged).
     * @param {'patch'|'quadtree'} structure
     */
    setGlobeStructure(structure) {
        const next = structure === 'quadtree' ? 'quadtree' : 'patch';
        if (next === this._globeStructure) return;
        this._globeStructure = next;
        const changed = this._patch !== this.drawsPatch() || this._quadtree !== this.drawsQuadtree();
        if (this.projection === 'spherical' && changed) {
            this.setProjection('spherical');
            this.onPatchChanged?.(this._patch);
        }
    }

    /**
     * The plane's Acceleration Structure (Kaveh 2026-11-20, phase 5): 'patch' (its one-level window, the plane's
     * engine) or 'quadtree' (the same nodes laid flat). On the plane it takes over at once (its host places it:
     * onPatchChanged).
     * @param {'patch'|'quadtree'} structure
     */
    setPlaneStructure(structure) {
        const next = structure === 'quadtree' ? 'quadtree' : 'patch';
        if (next === this._planeStructure) return;
        this._planeStructure = next;
        if (this.projection === 'planar' && this._quadtree !== this.drawsQuadtree()) {
            this.setProjection('planar');
            this.onPatchChanged?.(this._patch);
        }
    }

    /**
     * The quadtree on or off (GlobeQuadtree.js): made the first time, its group under this renderer's; on, the plane's
     * engine stops (its renders superseded, its tiles unpinned: the atlas is the quadtree's); off, its tiles unpinned.
     * It draws in the projection shown: on the sphere, or laid flat on the plane (phase 5).
     * @param {boolean} on
     * @private
     */
    _setQuadtree(on) {
        const was = this._quadtree;
        this._quadtree = !!on;
        // The plane's engine back (the plane, the globe's patch): its mesh hidden until its next tiles land, its tile
        // map naming atlas slots the quadtree may have filled since
        if (was && !this._quadtree && this.planeMesh) {
            this._planeStale = true;
            this.planeMesh.visible = false;
        }
        if (this._quadtree && !this._globeQuadtree) {
            this._globeQuadtree = new GlobeQuadtree(this);
            this._globeQuadtree.onCommit = (q, heights) => this.onQuadtreeCommit?.(this, heights);
            this.addToScene(this._globeQuadtree.group);
            // The clipping box handed over before it was made (DemLayer._applyClip)
            this.onQuadtreeMade?.(this._globeQuadtree);
        }
        // Its frame: the projection shown (a switch of projection under it starts it afresh there)
        if (this._quadtree) this._globeQuadtree.setFrame(this.projection === 'planar' ? 'plane' : 'globe');
        if (this._quadtree) {
            this._renderVersion++;
            this._fetchAbort?.abort();
            clearTimeout(this._renderTimer);
            clearTimeout(this._settleTimer);
            clearTimeout(this._postRenderFillTimer);
            clearTimeout(this._ghostRefetchTimer);
            this._ghostRefetchTimer = null;
            this._tileAtlas?.unpin(this);
        }
        const q = this._globeQuadtree;
        if (!q) return;
        q.setActive(this._quadtree);
        q.setShown(this._datasetVisible && this._quadtree);
    }

    /**
     * The patch on or off: its shader places the mesh on the sphere; the atlas material shows the picture of the
     * projection drawn (the globe's on the patch, the plane's on the plane).
     * @param {boolean} on
     * @private
     */
    _setPatch(on) {
        const was = this._patch;
        this._patch = !!on;
        const u = this._atlasMaterial?.uniforms;
        if (u?.uGlobe) u.uGlobe.value = this._patch ? 1.0 : 0.0;
        if (was !== this._patch) {
            this._applyOverlays();
            // Its first render climbs the whole ladder again (cached mostly)
            this._patchShown = false;
        }
        // The whole sphere drawn for itself again: no coarse globe under a patch
        if (!this._patch) this.setUnderlay(null);
    }

    /**
     * The sphere mesh shown: the whole sphere (no patch, no quadtree), or the coarse globe under the patch
     * (setUnderlay)
     */
    _showSphere() {
        if (!this.sphereMesh) return;
        const globe = this._datasetVisible && this.projection === 'spherical' && !this._quadtree;
        this.sphereMesh.visible = globe && (!this._patch || (this._underlay && !!this._underlayTexture));
    }

    /**
     * The coarse whole globe under the patch (Kaveh 2026-11-18, "Hold it in the centre": a Data Resolution level
     * picked past what one window holds is drawn over the window it fills, the globe at UNDERLAY_LEVEL around it),
     * with a hole where the patch draws. Its own world texture (_loadUnderlay), never the plane's state.
     * @param {{west: number, east: number, south: number, north: number}|null} hole - Degrees, west past east across
     *   180°: the patch's drawn window; null: no coarse globe
     */
    setUnderlay(hole) {
        this._underlay = !!hole;
        const u = this.sphereMaterial?.uniforms;
        if (u?.holeOn) {
            u.holeOn.value = hole ? 1.0 : 0.0;
            if (hole) {
                const west = (hole.west + 180) / 360;
                const east = (hole.east + 180) / 360;
                u.holeBox.value.set(west, (hole.south + 90) / 180, east >= 1 ? 1 : east, (hole.north + 90) / 180);
            }
        }
        if (hole) {
            this._globeDetail();
            if (this._underlayTexture) this._applyUnderlayTexture();
            else this._loadUnderlay();
        }
        this._showSphere();
    }

    /**
     * The coarse globe's texture: the pyramid's whole world at UNDERLAY_LEVEL from its tiles (cached or fetched), laid
     * out as the whole sphere's (_loadGlobeTiles: south row first, the world in the square mosaic's middle rows)
     * @private
     */
    async _loadUnderlay() {
        if (this._underlayLoading || !this.metadata) return;
        this._underlayLoading = true;
        try {
            const z = Math.max(this.minZoom, Math.min(UNDERLAY_LEVEL, this.maxZoom));
            const ts = this.tileSize;
            const size = ts * (1 << z);
            const folder = this.options.folder || 'dem';
            const b = calculateValidTileBounds(this.metadata, z, this.maxZoom, ts);
            const keyOf = (x, y) => `${folder}/${z}/${x}/${y}`;
            const missing = [];
            for (let x = b.validTxMin; x <= b.validTxMax; x++) {
                for (let y = b.validTyMin; y <= b.validTyMax; y++) {
                    const cached = this.tileCache.get(keyOf(x, y));
                    if (cached?.floatData) continue;
                    // Its CPU copy given back once on the GPU: fetched again
                    if (cached) this.tileCache.delete(keyOf(x, y));
                    missing.push({ key: keyOf(x, y), url: this._tileUrl(z, x, y) });
                }
            }
            // At once, before the window's next tiles (urgent): the globe around a held pick
            if (missing.length) await this._fetchIntoCache(missing, z, undefined, { urgent: true });
            if (this._disposed) return;
            const data = new Float32Array(size * size).fill(NaN);
            for (let x = b.validTxMin; x <= b.validTxMax; x++) {
                for (let y = b.validTyMin; y <= b.validTyMax; y++) {
                    const tile = this.tileCache.get(keyOf(x, y))?.floatData;
                    if (!tile) continue;
                    for (let row = 0; row < ts; row++) {
                        const at = (size - 1 - (y * ts + row)) * size + x * ts;
                        data.set(tile.subarray(row * ts, row * ts + ts), at);
                    }
                }
            }
            const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.FloatType);
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.needsUpdate = true;
            this.trackDisposable(tex);
            this._underlayTexture = tex;
            this._underlayZoom = z;
            if (this._underlay) this._applyUnderlayTexture();
            this._showSphere();
        } finally {
            this._underlayLoading = false;
        }
    }

    /** The coarse globe's texture on the sphere's material (its data rows as _loadGlobeTiles places them) */
    _applyUnderlayTexture() {
        const u = this.sphereMaterial?.uniforms;
        const tex = this._underlayTexture;
        if (!u || !tex || !this.metadata) return;
        const size = tex.image.width;
        const mosaicSize = this.tileSize * (1 << this._underlayZoom);
        const scaledH = this.metadata.height * (mosaicSize / this.metadata.width);
        const offsetY = (mosaicSize - scaledH) / 2;
        u.dataYMin.value = (size - offsetY - scaledH) / size;
        u.dataYMax.value = (size - offsetY) / size;
        u.dataLatMin.value = this.metadata.minY ?? -90;
        u.dataLatMax.value = this.metadata.maxY ?? 90;
        u.displacementMap.value = tex;
        u.displacementMapSize.value.set(size, size);
        if (this.gradientTexture) u.rampTexture.value = this.gradientTexture;
    }

    setProjection(mode) {
        this.projection = mode;

        // Cancel any in-flight globe load
        this._loadingGlobe = false;

        // The globe drawn by the plane's engine over the data viewport's box, where the atlas draws it, or as the
        // quadtree (the Acceleration Structure)
        this._setPatch(this.drawsPatch(mode));
        this._setQuadtree(this.drawsQuadtree(mode));

        if (this.planeMesh) {
            this.planeMesh.visible = this._datasetVisible && this.planeEngine && !this._planeStale;
        }
        this._showSphere();

        if (mode === 'spherical' && this._datasetVisible && !this._patch && !this._quadtree) {
            this._globeDetail();
            this._globeAtLevel();
            // Use cached globe texture if available, otherwise load
            if (this._globeDisplacementTexture && this.sphereMaterial) {
                const gps = this._globePlaneSize || DEFAULT_PLANE_SIZE;
                this.sphereMaterial.uniforms.displacementMap.value = this._globeDisplacementTexture;
                this.sphereMaterial.uniforms.displacementMapSize.value.set(gps, gps);
                log.info('Using cached globe displacement texture, size=' + gps);
            } else {
                // Sync gradient texture to sphere material
                if (this.sphereMaterial && this.gradientTexture) {
                    this.sphereMaterial.uniforms.rampTexture.value = this.gradientTexture;
                }
                this._loadGlobeTiles();
            }
        } else if (mode === 'planar' && this._datasetVisible) {
            // If planar tiles were never loaded (e.g. GEBCO revealed in spherical only), load now
            if (!this.displacementTexture) {
                this._lastResolutionChangeTime = 0;
                this.renderTiles();
            }
        }

        log.info(`DEM projection set to: ${mode}`);
    }

    /**
     * Load tiles covering the full globe for spherical mode
     * @private
     */
    async _loadGlobeTiles() {
        if (!this.metadata || !this.workerPool) return;
        if (this._loadingGlobe) {
            // A globe load is already in progress — queue a reload for when it finishes
            this._pendingGlobeReload = true;
            return;
        }
        this._loadingGlobe = true;
        this._pendingGlobeReload = false;

        // ---- Save ALL shared state that _renderTilesInternal modifies ----
        const saved = {
            zoom: this.zoom,
            offset: { ...this.offset },
            planeSize: this.planeSize,
            snapshotRawData: this.snapshotRawData,
            displacementTexture: this.displacementTexture,
            currentAssembledData: this.currentAssembledData,
            currentAssembledSize: this.currentAssembledSize,
            assemblyOriginX: this.assemblyOriginX,
            assemblyOriginY: this.assemblyOriginY,
            lastResolutionChangeTime: this._lastResolutionChangeTime,
            // Save mesh/geometry in case _updateSnapshotResolution recreates them
            planeMesh: this.planeMesh,
            planeGeometry: this.planeGeometry,
            _planeGeometries: this._planeGeometries,
        };

        // ---- Set globe-specific parameters ----
        // Try the best zoom first; halve on OOM (iPadOS Firefox OOMs at 16384²)
        let globeZoom = this._globeZoom ?? this.getBestGlobeZoom();
        let globePlaneSize = this._computeGlobePlaneSize(globeZoom);
        let rawData = null;
        while (globeZoom >= 0) {
            try {
                rawData = new Float32Array(globePlaneSize * globePlaneSize);
                break;
            } catch (_oom) {
                log.warn(
                    `Globe OOM at zoom ${globeZoom} (${globePlaneSize}² = ${Math.round((globePlaneSize * globePlaneSize * 4) / 1e6)} MB), reducing`
                );
                globeZoom--;
                globePlaneSize = this._computeGlobePlaneSize(globeZoom);
            }
        }
        if (!rawData) {
            log.error('Globe allocation failed at all zoom levels');
            this._loadingGlobe = false;
            return;
        }
        log.info(`Globe loading: zoom=${globeZoom}, planeSize=${globePlaneSize}, maxTexSize=${this._maxTextureSize}`);
        this.zoom = globeZoom;
        this.offset = { x: 0, y: 0 };
        this.planeSize = globePlaneSize;
        this.snapshotRawData = rawData;
        this.displacementTexture = null; // force new texture creation
        this.currentAssembledData = null;
        this.currentAssembledSize = 0;
        this._lastResolutionChangeTime = 0; // allow resolution change

        try {
            await this._renderTilesInternal();
        } catch (err) {
            log.warn('Globe tile load error:', err);
        }

        // Bail out if projection changed while tiles were loading
        if (!this._loadingGlobe || this.projection !== 'spherical') {
            // Dispose the globe texture we just created (if any)
            if (this.displacementTexture && this.displacementTexture !== saved.displacementTexture) {
                this.displacementTexture.dispose();
            }
            // Restore all planar state
            this.zoom = saved.zoom;
            this.offset = saved.offset;
            this.planeSize = saved.planeSize;
            this.snapshotRawData = saved.snapshotRawData;
            this.displacementTexture = saved.displacementTexture;
            this.currentAssembledData = saved.currentAssembledData;
            this.currentAssembledSize = saved.currentAssembledSize;
            this.assemblyOriginX = saved.assemblyOriginX;
            this.assemblyOriginY = saved.assemblyOriginY;
            this._lastResolutionChangeTime = saved.lastResolutionChangeTime;
            this._restorePlanarMesh(saved);
            this._loadingGlobe = false;
            log.info('Globe tile load aborted: projection changed');
            return;
        }

        // ---- Capture globe displacement texture ----
        this._globeDisplacementTexture = this.displacementTexture;
        this._globePlaneSize = globePlaneSize;

        // Calculate valid data Y range for equirectangular mapping
        const mosaicSize = this.tileSize * Math.pow(2, globeZoom);
        const scale = mosaicSize / this.metadata.width;
        const scaledH = this.metadata.height * scale;
        const offsetY = (mosaicSize - scaledH) / 2;
        const dataYMin = (globePlaneSize - offsetY - scaledH) / globePlaneSize;
        const dataYMax = (globePlaneSize - offsetY) / globePlaneSize;

        if (this.sphereMaterial) {
            this.sphereMaterial.uniforms.dataYMin.value = dataYMin;
            this.sphereMaterial.uniforms.dataYMax.value = dataYMax;
            // The latitudes that band holds: the pyramid's own (VGG ±80°), not pole to pole
            this.sphereMaterial.uniforms.dataLatMin.value = this.metadata.minY ?? -90;
            this.sphereMaterial.uniforms.dataLatMax.value = this.metadata.maxY ?? 90;
            this.sphereMaterial.uniforms.displacementMap.value = this._globeDisplacementTexture;
            this.sphereMaterial.uniforms.displacementMapSize.value.set(globePlaneSize, globePlaneSize);
            if (this.gradientTexture) {
                this.sphereMaterial.uniforms.rampTexture.value = this.gradientTexture;
            }
            log.info(
                `Globe data Y range: ${dataYMin.toFixed(4)} - ${dataYMax.toFixed(4)} (planeSize=${globePlaneSize})`
            );
        }

        // ---- Restore ALL planar state ----
        this.zoom = saved.zoom;
        this.offset = saved.offset;
        this.planeSize = saved.planeSize;
        this.snapshotRawData = saved.snapshotRawData;
        this.displacementTexture = saved.displacementTexture;
        this.currentAssembledData = saved.currentAssembledData;
        this.currentAssembledSize = saved.currentAssembledSize;
        this.assemblyOriginX = saved.assemblyOriginX;
        this.assemblyOriginY = saved.assemblyOriginY;
        this._lastResolutionChangeTime = saved.lastResolutionChangeTime;
        this._restorePlanarMesh(saved);

        // Restore planar material uniforms (they were overwritten by _renderTilesInternal)
        if (this.planeMaterial && saved.displacementTexture) {
            this.planeMaterial.uniforms.displacementMap.value = saved.displacementTexture;
            this.planeMaterial.uniforms.displacementMapSize.value.set(saved.planeSize, saved.planeSize);
            this.planeMaterial.uniforms.planeSize.value = saved.planeSize;
        }

        this._loadingGlobe = false;
        log.info('Globe tiles loaded, planar state fully restored');

        // If a reload was requested while we were loading, start it now
        if (this._pendingGlobeReload) {
            this._pendingGlobeReload = false;
            // Dispose the outdated globe texture we just created
            if (this._globeDisplacementTexture) {
                this._globeDisplacementTexture.dispose();
                this._globeDisplacementTexture = null;
            }
            log.info('Starting queued globe reload');
            this._loadGlobeTiles();
        }
    }

    /**
     * Restore planar mesh/geometry if _renderTilesInternal recreated them during globe loading
     * @param {Object} saved - Saved state from _loadGlobeTiles
     * @private
     */
    _restorePlanarMesh(saved) {
        if (saved.planeMesh && this.planeMesh !== saved.planeMesh) {
            // _updateSnapshotResolution created a new mesh during globe loading — discard it
            if (this.planeMesh) {
                this.root.remove(this.planeMesh);
            }
            // Dispose globe-created geometry (not the saved planar geometry)
            if (this.planeGeometry && this.planeGeometry !== saved.planeGeometry) {
                this.planeGeometry.dispose();
            }
            if (this._planeGeometries && this._planeGeometries !== saved._planeGeometries) {
                this._planeGeometries.forEach((g) => g.dispose());
            }
            // Restore saved mesh and geometry
            this.planeMesh = saved.planeMesh;
            this.planeGeometry = saved.planeGeometry;
            this._planeGeometries = saved._planeGeometries;
            // Respect current projection — planar mesh must stay hidden in spherical mode (and under the plane's quadtree)
            this.planeMesh.visible = this._datasetVisible && this.projection === 'planar' && !this._quadtree;
            this.addToScene(this.planeMesh);
            log.info('Restored planar mesh after globe loading');
        }
    }

    /**
     * Compute globe plane size based on globe zoom level
     * @param {number} globeZoom
     * @returns {number}
     * @private
     */
    _computeGlobePlaneSize(globeZoom) {
        // Globe texture covers the full world. Cap at 4096 to stay within
        // memory on constrained devices (iPadOS Firefox OOMs above this —
        // the snapshot + assembled buffer + geometry together exceed budget).
        const mosaicSize = this.tileSize * Math.pow(2, globeZoom);
        return Math.min(mosaicSize, this._maxTextureSize, MEMORY_CAPS.demTexturePx);
    }

    /**
     * Get the best globe zoom level for maximum quality.
     * Capped at zoom 4 (4096px) — higher zooms cause cascading OOM on
     * mobile/tablet even when the GPU reports large MAX_TEXTURE_SIZE.
     * @returns {number}
     */
    getBestGlobeZoom() {
        const gpuMax = Math.floor(Math.log2(this._maxTextureSize / this.tileSize));
        const memSafe = Math.floor(Math.log2(MEMORY_CAPS.demTexturePx / this.tileSize)); // zoom 4
        return Math.min(gpuMax, memSafe, this.maxZoom);
    }

    /**
     * Get the current geographic center from zoom + offset state
     * @returns {{lat: number, lon: number}|null}
     * @private
     */
    _getCurrentCenter() {
        if (!this.metadata) return null;

        const mosaicSize = this.tileSize * Math.pow(2, this.zoom);
        const scale = mosaicSize / this.metadata.width;
        const scaledH = this.metadata.height * scale;
        const offsetY = (mosaicSize - scaledH) / 2;

        // No rounding — preserve exact floating-point center to avoid
        // accumulated drift across multiple zoom level changes
        const centerPx = -this.offset.x + this.planeSize / 2;
        const centerPy = -this.offset.y + this.planeSize / 2;

        const col = centerPx / scale;
        const row = (centerPy - offsetY) / scale;
        const lon = this.metadata.minX + col * this.metadata.resX;
        const lat = this.metadata.maxY + row * this.metadata.resY;

        return { lat, lon };
    }

    /**
     * Compute the max zoom level where DEM plane covers the given geographic range.
     * @param {number} lonRange - Viewport longitude range in degrees
     * @returns {number} max zoom level (minZoom to maxZoom)
     */
    getMaxZoomForCoverage(lonRange) {
        if (!this.metadata) return this.zoom;
        // The auto plane (fixed: not the one a higher level grew) — every
        // zoom level has unique coverage (halves each step)
        const ps = this._autoPlaneSize();
        for (let z = this.maxZoom; z >= this.minZoom; z--) {
            const mosaicSize = this.tileSize * Math.pow(2, z);
            const coverage = (ps / mosaicSize) * 360;
            if (coverage >= lonRange) return z;
        }
        return this.minZoom;
    }

    /**
     * Highest zoom ≤ ceiling whose plane over the view fits the largest one
     * drawn: a level past it (Data Resolution picked over a wide view)
     * shows the finest the view allows rather than stalling (Kaveh 2026-11-13).
     * @param {number} lonRange - viewport longitude range in degrees
     * @param {number} [ceiling] - maximum zoom to consider (default: maxZoom)
     * @param {number} [maxPlane] - the largest plane (default: getMaxPlaneSize)
     * @returns {number}
     */
    getMaxZoomForPlane(lonRange, ceiling = this.maxZoom, maxPlane = this.getMaxPlaneSize()) {
        for (let z = ceiling; z >= this.minZoom; z--) {
            const mosaicSize = this.tileSize * (1 << z);
            const needed = Math.ceil((lonRange / 360) * mosaicSize);
            const po2 = Math.pow(2, Math.ceil(Math.log2(Math.max(256, needed))));
            if (po2 <= maxPlane) return z;
        }
        return this.minZoom;
    }

    /**
     * The largest plane (mosaic pixels a side) drawn: on the atlas as many
     * tiles as it holds ((plane / tile + 1)² slots: 8192 with 2048 slots),
     * on the CPU path the memory-safe texture (MEMORY_CAPS.demTexturePx).
     * Never below the auto plane.
     * @returns {number}
     */
    getMaxPlaneSize() {
        const auto = this._autoPlaneSize();
        const slots = this._tileAtlas?.capacity;
        if (!slots || !(this._atlasWanted ?? this.useAtlas)) return Math.max(auto, MEMORY_CAPS.demTexturePx);
        // A window's tiles, its edges (the globe's patch reads a pixel past each: +3 a side) and the coarser ones shown
        // under them while they arrive (WINDOW_ROOM) must fit the atlas: its slots on screen are pinned. The CPU tile
        // cache need not hold it: past what it holds, a tile the atlas holds is not fetched again (_renderTilesAtlas),
        // the CPU reading a dropped tile's parent (sampleAtMosaic)
        const room = slots / WINDOW_ROOM;
        let plane = auto;
        while (plane < MAX_PLANE_SIZE && ((2 * plane) / this.tileSize + 3) ** 2 <= room) plane *= 2;
        return plane;
    }

    /**
     * Set zoom level for the current projection mode.
     * In planar mode, pre-applies the correct planeSize, then re-centers
     * on the same geographic location at the new zoom.
     * In spherical mode, reloads globe tiles at the new zoom.
     * @param {number} level - Zoom level (minZoom to maxZoom)
     */
    setZoomForProjection(level) {
        // The quadtree chooses its levels node by node (GlobeQuadtree.js)
        if (this._quadtree) return;
        level = Math.max(this.minZoom, Math.min(this.maxZoom, level));
        // The whole sphere's own texture; the globe's patch is the plane's engine (below)
        if (this.projection === 'spherical' && !this._patch) {
            // Cap at max zoom that gives full-world coverage
            const globeLevel = Math.min(level, this.getBestGlobeZoom());
            if (this._globeDisplacementTexture && this._globeZoom === globeLevel) {
                log.info(`Globe already at zoom ${globeLevel}, no reload needed`);
                return;
            }
            this._globeZoom = globeLevel;
            if (this._globeDisplacementTexture) {
                this._globeDisplacementTexture.dispose();
                this._globeDisplacementTexture = null;
            }
            this._loadGlobeTiles();
            return;
        }

        // Get current geographic center before changing anything
        const center = this._getCurrentCenter();
        if (!center || !this.metadata) {
            this.setZoom(level);
            return;
        }

        // Pre-compute and apply the correct planeSize for the new zoom
        // so that centerOnLatLon uses the right planeSize for offset calculation
        const savedZoom = this.zoom;
        this.zoom = level;
        const optimalSize = this._computeOptimalSnapshotSize();
        this.zoom = savedZoom; // restore temporarily

        if (optimalSize !== this.planeSize) {
            this._lastResolutionChangeTime = 0; // bypass hysteresis for explicit user action
            this._updateSnapshotResolution(optimalSize);
        }

        // Now centerOnLatLon will use the correct (already-updated) planeSize
        this.centerOnLatLon(center.lat, center.lon, level);

        // Sync _renderedOffset to the new coordinate system so getOffsetDelta()
        // returns (0,0) instead of a cross-zoom-level delta that causes a jump.
        // The old texture (still visible via deferred disposal) is correctly
        // positioned by the geometry/scale change — no mesh shift needed.
        this._renderedOffset = { x: this.offset.x, y: this.offset.y };
    }

    /**
     * Set zoom level
     * @param {number} level - Zoom level (minZoom to maxZoom)
     */
    setZoom(level) {
        const newZoom = Math.max(this.minZoom, Math.min(this.maxZoom, level));
        if (newZoom !== this.zoom) { this._failedTiles.clear(); this._tileRetryCount.clear(); }
        this.zoom = newZoom;
        this.renderTiles();
    }

    /**
     * Set pan offset
     * @param {Object} offset - { x, y } offset
     */
    setOffset(offset) {
        this.offset = { ...offset };
        this.renderTiles();
    }

    /**
     * Center the DEM view on specific geographic coordinates
     * @param {number} lat - Latitude in degrees
     * @param {number} lon - Longitude in degrees
     * @param {number} [zoom] - Optional zoom level to set
     */
    centerOnLatLon(lat, lon, zoom = null) {
        if (!this.metadata) {
            log.warn('Cannot center on lat/lon: metadata not loaded');
            return;
        }

        if (zoom !== null) {
            this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, zoom));
        }

        const origW = this.metadata.width;
        const origH = this.metadata.height;
        const mosaicSize = this.tileSize * Math.pow(2, this.zoom);

        const scale = mosaicSize / origW;
        const scaledH = origH * scale;
        const offsetY = (mosaicSize - scaledH) / 2;

        // Convert lat/lon to dataset-space indices
        let col = (lon - this.metadata.minX) / this.metadata.resX;
        let row = (lat - this.metadata.maxY) / this.metadata.resY;

        if (this._wrapLatitude) {
            // Continuous: neither col nor row clamps/wraps — shader
            // canonicalizes source addressing per-pixel.
        } else {
            // Standard: longitude wraps (periodic); latitude clamps to data bounds.
            col = this._mod(col, origW);
            row = Math.max(0, Math.min(origH - 1, row));
        }

        // Convert to mosaic pixel coordinates
        let pixelX = col * scale;
        let pixelY = row * scale + offsetY;

        // Phase-preserving rebase: strip whole L periods so the shader
        // mosaic coordinates stay within float32 precision.
        // L = max(planeSize, mosaicSize) is stride-integral (L*N/planeSize
        // is integer for all supported N) AND a multiple of dataHeight
        // (mosaicSize = 2 * scaledH for GEBCO), so the shader's
        // mod(mosaic.y - dataOffsetY, dataHeight) is unaffected.
        if (this._wrapLatitude) {
            const L = Math.max(this.planeSize, mosaicSize);
            pixelX -= Math.floor(pixelX / L) * L;
            pixelY -= Math.floor(pixelY / L) * L;
        }

        // Calculate offset to center this pixel on the plane
        const halfPlane = this.planeSize / 2;
        this.offset = {
            x: halfPlane - pixelX,
            y: halfPlane - pixelY,
        };

        log.info(`Centered on lat=${lat}, lon=${lon}, zoom=${this.zoom}, offset=`, this.offset);
        if (this._skipNextRender) {
            this._skipNextRender = false;
        } else {
            this.renderTiles();
        }
    }

    /**
     * Get the pixel delta between the current requested offset and the last rendered offset.
     * Used by the host to shift the mesh position for smooth navigation while tiles load async.
     * @returns {{dx: number, dy: number}} delta in mosaic pixels
     */
    getOffsetDelta() {
        if (!this._renderedOffset) {
            return { dx: 0, dy: 0 };
        }
        return {
            dx: this.offset.x - this._renderedOffset.x,
            dy: this.offset.y - this._renderedOffset.y,
        };
    }

    /**
     * Snap a mosaic origin value for atlas commit.
     * Default (_latticeAlignedPan = false): integer round (standard PRISM).
     * Opt-in (_latticeAlignedPan = true): round to nearest vertex stride
     * (planeSize / _planarSegments) so the sampling grid stays phase-locked
     * across origin changes, eliminating relief alternation.
     * @param {number} value - raw mosaic origin coordinate (negated offset + alignment)
     * @returns {number} snapped value
     */
    _snapMosaicOrigin(value) {
        if (!this._latticeAlignedPan) return Math.round(value);
        const stride = this.planeSize / this._planarSegments;
        return Math.round(value / stride) * stride;
    }

    /**
     * Set the current viewport geographic range (called by host before each navigation step).
     * Stored at render time so the host can compute scale compensation during async tile lag.
     * @param {number} lonRange - Viewport longitude range in degrees
     * @param {number} latRange - Viewport latitude range in degrees
     */
    setViewportRange(lonRange, latRange) {
        this._currentViewportRange = { lon: lonRange, lat: latRange };
    }

    /**
     * Get the viewport range at which tiles were last rendered.
     * @returns {{lon: number, lat: number}}
     */
    getRenderedViewportRange() {
        return this._renderedViewportRange;
    }

    /**
     * Set manual alignment offset for fine-tuning position
     * @param {number} x - X offset in source pixels (positive = shift east)
     * @param {number} y - Y offset in source pixels (positive = shift south)
     */
    setAlignmentOffset(x, y) {
        this.alignmentOffset = { x: x || 0, y: y || 0 };
        log.info(`Alignment offset set to: x=${x}, y=${y}`);
        this.renderTiles();
    }

    /**
     * Toggle debug land/water coloring mode
     * @param {boolean} enabled - Whether to show land in red, water in blue
     */
    setDebugLandWater(enabled) {
        if (this.planeMaterial) {
            this.planeMaterial.uniforms.debugLandWater.value = enabled ? 1 : 0;
            log.info(`Debug land/water mode: ${enabled ? 'ON (land=red, water=blue)' : 'OFF'}`);
        }
        const qu = this._globeQuadtree?.material?.uniforms;
        if (qu) qu.debugLandWater.value = enabled ? 1 : 0;
    }

    /**
     * Configure contour line rendering
     * @param {Object} settings - Contour settings
     * @param {boolean} [settings.enabled] - Enable/disable contour lines
     * @param {number} [settings.interval] - Minor contour interval in meters
     * @param {number} [settings.majorInterval] - Major contour interval in meters
     * @param {string|THREE.Color} [settings.color] - Contour line color
     * @param {number} [settings.opacity] - Contour line opacity (0-1)
     * @param {number} [settings.width] - Minor contour line width
     * @param {number} [settings.majorWidth] - Major contour line width
     */
    setContourSettings(settings) {
        const materials = [this.planeMaterial, this.sphereMaterial, this._globeQuadtree?.material].filter(Boolean);

        for (const mat of materials) {
            const u = mat.uniforms;
            if (settings.enabled !== undefined) u.contourEnabled.value = settings.enabled ? 1 : 0;
            if (settings.interval !== undefined) u.contourInterval.value = settings.interval;
            if (settings.majorInterval !== undefined) u.contourMajorInterval.value = settings.majorInterval;
            if (settings.color !== undefined) {
                const c = new THREE.Color(settings.color);
                u.contourColor.value.set(c.r, c.g, c.b);
            }
            if (settings.opacity !== undefined) u.contourOpacity.value = settings.opacity;
            if (settings.width !== undefined) u.contourWidth.value = settings.width;
            if (settings.majorWidth !== undefined) u.contourMajorWidth.value = settings.majorWidth;
        }

        log.info('Contour settings updated:', settings);
    }

    /**
     * Set viewport clipping bounds (in world coordinates)
     * @param {boolean} enabled - Whether viewport clipping is enabled
     * @param {number} minX - Minimum X bound (west)
     * @param {number} maxX - Maximum X bound (east)
     * @param {number} minZ - Minimum Z bound (south)
     * @param {number} maxZ - Maximum Z bound (north)
     */
    setViewportClipping(enabled, minX = -1, maxX = 1, minZ = -1, maxZ = 1) {
        if (this.planeMaterial) {
            this.planeMaterial.uniforms.viewportClipEnabled.value = enabled ? 1 : 0;
            this.planeMaterial.uniforms.viewportClipMin.value.set(minX, minZ);
            this.planeMaterial.uniforms.viewportClipMax.value.set(maxX, maxZ);
            log.info(`Viewport clipping: ${enabled ? 'ON' : 'OFF'}`, { minX, maxX, minZ, maxZ });
        }
    }

    /**
     * Set circular viewport clipping (fixed support circle in world space).
     * Fragments whose xz distance from center exceeds radius are discarded.
     * Default disabled — only bathymetric-flight enables this.
     * @param {boolean} enabled
     * @param {number} cx - center X in world coords
     * @param {number} cz - center Z in world coords
     * @param {number} radius - clip radius in scene units
     */
    setCircularClipping(enabled, cx = 0, cz = 0, radius = 1) {
        const set = (mat) => {
            if (!mat) return;
            mat.uniforms.circularClipEnabled.value = enabled ? 1 : 0;
            mat.uniforms.circularClipCenter.value.set(cx, cz);
            mat.uniforms.circularClipRadius.value = radius;
        };
        set(this._atlasMaterial);
        set(this._cpuMaterial);
        // planeMaterial may differ from both during CPU-only init
        if (this.planeMaterial &&
            this.planeMaterial !== this._atlasMaterial &&
            this.planeMaterial !== this._cpuMaterial) {
            set(this.planeMaterial);
        }
    }

    /**
     * Set gradient stops for colormap
     * @param {Array<{position: number, color: string}>} stops
     */
    setGradientStops(stops) {
        this.gradientStops = stops;
        this._updateGradientTexture();
    }

    /**
     * Update gradient texture from stops
     * @private
     */
    _updateGradientTexture() {
        const width = 256;
        const data = new Uint8Array(width * 4);

        for (let i = 0; i < width; i++) {
            const t = i / (width - 1);
            const color = this._sampleGradient(t);
            data[i * 4] = color.r;
            data[i * 4 + 1] = color.g;
            data[i * 4 + 2] = color.b;
            data[i * 4 + 3] = 255;
        }

        if (this.gradientTexture) {
            this.gradientTexture.dispose();
        }

        this.gradientTexture = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat);
        this.gradientTexture.minFilter = THREE.LinearFilter;
        this.gradientTexture.magFilter = THREE.LinearFilter;
        this.gradientTexture.needsUpdate = true;

        if (this.planeMaterial) {
            this.planeMaterial.uniforms.rampTexture.value = this.gradientTexture;
        }
        if (this.sphereMaterial) {
            this.sphereMaterial.uniforms.rampTexture.value = this.gradientTexture;
        }
        // The atlas material while the CPU's draws the plane (GPU Atlas off), and the globe's quadtree
        for (const mat of [this._atlasMaterial, this._globeQuadtree?.material]) {
            if (mat?.uniforms?.rampTexture) mat.uniforms.rampTexture.value = this.gradientTexture;
        }

        this.trackDisposable(this.gradientTexture);
    }

    /**
     * Sample gradient color at position
     * @param {number} t - Position 0-1
     * @returns {{r: number, g: number, b: number}}
     * @private
     */
    _sampleGradient(t) {
        if (this.gradientStops.length === 0) {
            return { r: 128, g: 128, b: 128 };
        }

        if (this.gradientStops.length === 1) {
            return this._parseColor(this.gradientStops[0].color);
        }

        // Find surrounding stops
        let lower = this.gradientStops[0];
        let upper = this.gradientStops[this.gradientStops.length - 1];

        for (let i = 0; i < this.gradientStops.length - 1; i++) {
            if (t >= this.gradientStops[i].position && t <= this.gradientStops[i + 1].position) {
                lower = this.gradientStops[i];
                upper = this.gradientStops[i + 1];
                break;
            }
        }

        // Interpolate
        const range = upper.position - lower.position;
        const localT = range > 0 ? (t - lower.position) / range : 0;

        const c1 = this._parseColor(lower.color);
        const c2 = this._parseColor(upper.color);

        return {
            r: Math.round(c1.r + (c2.r - c1.r) * localT),
            g: Math.round(c1.g + (c2.g - c1.g) * localT),
            b: Math.round(c1.b + (c2.b - c1.b) * localT),
        };
    }

    /**
     * Parse color string to RGB
     * @param {string} color - Hex or rgb color
     * @returns {{r: number, g: number, b: number}}
     * @private
     */
    _parseColor(color) {
        if (color.startsWith('#')) {
            const hex = color.slice(1);
            return {
                r: parseInt(hex.substr(0, 2), 16),
                g: parseInt(hex.substr(2, 2), 16),
                b: parseInt(hex.substr(4, 2), 16),
            };
        }
        // Default fallback
        return { r: 128, g: 128, b: 128 };
    }

    /**
     * The WebGL context came back after a loss, its atlas made again empty (TileAtlas.restore; Kaveh 2026-11-22,
     * "Fix the four new issues"): before, the terrain drew flat for good. The cached tiles whose heights only the GPU
     * held (dropped from the CPU once drawn) are let go, so they are fetched again; the rest upload from the cache as
     * the plane's engine renders again and the quadtree writes its page table again.
     */
    gpuRestored() {
        if (this._disposed) return;
        const cache = this.tileCache;
        if (cache?.cache) {
            const gone = [];
            for (const [key, tile] of cache.cache) if (!tile?.floatData) gone.push(key);
            for (const key of gone) cache.delete(key);
        }
        this._atlasFilled = 0;
        this._globeQuadtree?.restored();
        if (this.planeEngine) this.renderTiles();
    }

    /**
     * The share of the quadtree's samples a pixel its engine's frames allow changed (DEMEngine.setDetail; Kaveh
     * 2026-11-23, "Adapt to the GPU")
     */
    detailChanged() {
        this._globeQuadtree?.detailChanged();
    }

    /**
     * Its engine's camera landed (DEMEngine.setFlying; Kaveh 2026-11-23, "No tiles while flying"): the quadtree's nodes
     * chosen afresh, the globe's patch its box (its host: onFlightEnded)
     */
    flightEnded() {
        this._globeQuadtree?.flightEnded();
        this.onFlightEnded?.();
    }

    /** @returns {boolean} Whether it draws its quadtree now (on, shown, its roots in) */
    quadtreeShown() {
        return !!(this._quadtree && this._globeQuadtree?.group.visible);
    }

    /**
     * Render tiles — settle debounce.
     * - One-shot (>100ms since last call): fires in 16ms for snappy response.
     * - Burst (held keys): only the settle timer fires 150ms after last call.
     *   During zoom the old texture stays visible at adjusted scale (deferred
     *   disposal + _syncDEM mesh scaling) — blurry-but-complete, no partial
     *   renders, no position oscillation. Tiles refresh once on settle.
     */
    renderTiles() {
        // Spherical mode uses _loadGlobeTiles() → _renderTilesInternal() directly.
        // Letting planar renderTiles() run in spherical mode causes OOM:
        // _computeOptimalSnapshotSize() returns globe size (4096) while planeSize
        // is the planar default (2048), triggering _updateSnapshotResolution →
        // _createPlaneGeometry at 4096² which exhausts memory.
        // The globe's patch is the plane's engine: it renders as the plane does
        if (!this.planeEngine) return;

        const now = performance.now();
        const isBurst = now - this._lastRenderRequest < 100;
        this._lastRenderRequest = now;

        // Advance version BEFORE scheduling timers — immediately invalidates
        // any in-flight async renders from prior requests.  Their post-await
        // version checks will bail (cached tiles preserved, no stale commit).
        this._renderVersion++;

        // Clear ALL pending timers (post-fill, ghost refetch)
        // so stale callbacks cannot fire after this new request.
        clearTimeout(this._postRenderFillTimer);
        clearTimeout(this._ghostRefetchTimer);
        this._ghostRefetchTimer = null;
        this._atlasCommitDirty = false;

        // Route: GPU atlas (planar only) or CPU assembly.
        // Each doRender() execution gets its own render version and abort
        // controller.  This prevents the 16ms quick-fire and 150ms settle
        // from racing on the shared assembled buffer: when the settle fires
        // it bumps the version, so any in-flight quick-fire bails at its
        // version check after the next await.
        // The atlas while it is wanted: a render that fell back to the CPU
        // path (more tiles than the atlas holds) does not keep the next ones
        // there, the next view that fits returns to it (Kaveh 2026-11-13).
        const doRender = () => {
            // Asked while the plane's engine drew: not once it no longer does (a switch to the whole sphere, whose
            // globe load uses the same buffers)
            if (!this.planeEngine) return;
            this._renderVersion++;
            if (this._fetchAbort) this._fetchAbort.abort();
            this._fetchAbort = new AbortController();
            return (this._atlasWanted ?? this.useAtlas) && this._tileAtlas && this.planeEngine
                ? this._renderTilesAtlas()
                : this._renderTilesInternal();
        };

        // Settle timer: fires 150ms after last call (final definitive render)
        clearTimeout(this._settleTimer);
        this._settleTimer = setTimeout(doRender, 150);

        if (!isBurst) {
            // One-shot: fire quickly (also clears any stale periodic timer)
            clearTimeout(this._renderTimer);
            this._renderTimer = setTimeout(() => {
                this._renderTimer = null;
                doRender();
            }, 16);
        }
        // Burst: no periodic render — old texture scales smoothly via mesh
        // transform. The settle timer handles the final tile refresh.
    }

    /**
     * Internal tile rendering implementation
     * @private
     */
    async _renderTilesInternal() {
        if (!this.metadata || !this.workerPool) {
            log.warn('Cannot render tiles: metadata or worker pool not ready');
            return;
        }
        // May have been released while the atlas path was active.
        if (!this._ensureSnapshotBuffer()) return;

        // Capture render version — if a newer render is requested while this one
        // is awaiting tile decompression, this render will bail out to prevent
        // stale tiles from being displayed (fixes Firefox double-draw jump).
        const myVersion = this._renderVersion;

        // Snapshot offset + zoom at the START of this render.  this.offset
        // mutates across the await boundary (_syncDEM calls centerOnLatLon
        // every frame), so every computation in this render must use the
        // frozen values — same pattern as the atlas path.
        const renderOffset = { x: this.offset.x, y: this.offset.y };
        const renderZoom = this.zoom;

        // Dynamic snapshot resolution based on zoom
        const optimalSize = this._computeOptimalSnapshotSize();
        if (optimalSize !== this.planeSize) {
            this._updateSnapshotResolution(optimalSize);
        }

        const { startX, endX, startY, endY, numTiles } = calculateVisibleTileRange(
            renderZoom,
            renderOffset,
            this.planeSize,
            this.tileSize
        );

        const { validTxMin, validTxMax, validTyMin, validTyMax, dataExists } = calculateValidTileBounds(
            this.metadata,
            this.zoom,
            this.maxZoom,
            this.tileSize
        );

        const tilesToFetch = [];
        const assembledSize = (endX - startX + 1) * this.tileSize;

        // Store assembly origin for proper sampling
        this.assemblyOriginX = startX * this.tileSize;
        this.assemblyOriginY = startY * this.tileSize;

        // Prepare assembled data buffer (OOM guard for mobile/tablet)
        if (!this.currentAssembledData || this.currentAssembledSize !== assembledSize) {
            try {
                this.currentAssembledData = new Float32Array(assembledSize * assembledSize);
                this.currentAssembledSize = assembledSize;
            } catch {
                log.warn(`Assembly buffer OOM (${assembledSize}²) — aborting tile render`);
                return;
            }
        }
        this.currentAssembledData.fill(NaN);
        // This path rewrites the shared assembly buffer in place, so any
        // cached identity from publishCachedCPUView no longer describes it.
        this._assemblyKey = null;

        const dataTilesY = dataExists ? (validTyMax - validTyMin + 1) : 0;

        // Y-wrap: pre-compute data band offset and height for row-level
        // canonical addressing (handles sub-tile padding at z0/z1).
        const wrapY = this._wrapLatitude && dataExists && dataTilesY > 0;
        let yWrapDataOffY = 0, yWrapDataH = 0;
        if (wrapY) {
            const mosaicSize = this.tileSize * (1 << this.zoom);
            const yScale = mosaicSize / this.metadata.width;
            yWrapDataH = this.metadata.height * yScale;
            yWrapDataOffY = (mosaicSize - yWrapDataH) / 2;
        }

        for (let i = startX; i <= endX; i++) {
            const tileX = this._mod(i, numTiles);
            const localX = (i - startX) * this.tileSize;

            for (let j = startY; j <= endY; j++) {
                const rawTileY = this._mod(j, numTiles);
                let tileY = rawTileY;
                const localY = (j - startY) * this.tileSize;

                // Y-wrap: canonicalize tileY into valid data range
                // for tile fetching.  Row-level canonical addressing
                // is handled by _copyTileYWrap during assembly.
                if (wrapY) {
                    tileY = validTyMin + this._mod(rawTileY - validTyMin, dataTilesY);
                }

                const cacheKey = `${this.options.folder || 'dem'}/${this.zoom}/${tileX}/${tileY}`;

                const tileShouldExist =
                    dataExists &&
                    tileX >= validTxMin &&
                    tileX <= validTxMax &&
                    tileY >= validTyMin &&
                    tileY <= validTyMax;

                if (!tileShouldExist) {
                    // Fill with NaN for blank tiles
                    continue;
                }

                const cached = this.tileCache.get(cacheKey);
                if (cached?.floatData) {
                    if (wrapY) {
                        this._copyTileYWrap(tileX, rawTileY, localX, localY,
                            yWrapDataOffY, yWrapDataH);
                    } else {
                        this._copyTileToAssembled(cached.floatData, localX, localY);
                    }
                } else {
                    // Queue for fetching (not cached, or floatData freed by atlas budget)
                    tilesToFetch.push({
                        key: cacheKey,
                        url: this._tileUrl(this.zoom, tileX, tileY),
                        localX,
                        localY,
                        ...(wrapY ? { _rawTileY: rawTileY, _tileX: tileX } : {}),
                    });

                    if (wrapY) {
                        // Y-wrap: _copyTileYWrap resolves parent fallback
                        // per canonical tile internally.
                        this._copyTileYWrap(tileX, rawTileY, localX, localY,
                            yWrapDataOffY, yWrapDataH);
                    } else {
                        // LOD fallback: use upsampled parent tile as placeholder
                        const parentInfo = this._getParentTileData(tileX, tileY, this.zoom);
                        if (parentInfo) {
                            const upsampled = this._upsampleParentTile(parentInfo);
                            this._copyTileToAssembled(upsampled, localX, localY);
                        }
                    }
                }
            }
        }

        // Fetch missing tiles — raw .bin (fast, no worker) or .lz4 (worker pool)
        // The abort signal cancels stale fetches when a newer render starts.
        if (tilesToFetch.length > 0) {
            try {
                const signal = this._fetchAbort?.signal;
                const decompressedTiles = hasFormat(this.formats, 'bin', this.zoom)
                    ? await this._fetchTilesRaw(tilesToFetch, signal)
                    : await this._fetchTilesDistributed(tilesToFetch);

                // _fetchTilesRaw caches tiles individually; only cache here
                // for tiles returned by _fetchTilesDistributed (levels without .bin).
                for (const tileInfo of tilesToFetch) {
                    if (this.tileCache.has(tileInfo.key)) continue;
                    const buffer = decompressedTiles[tileInfo.key];
                    if (buffer && buffer.byteLength === this.tileSize * this.tileSize * 4) {
                        const floatData = new Float32Array(buffer);
                        this.tileCache.set(tileInfo.key, { floatData });
                        this._tileEpoch++;
                    }
                }

                // If a newer render was requested during the await, skip
                // assembly into the shared buffer (a newer domain owns it)
                // but fall through to prefetch so border/parent tiles still
                // populate cache for the next scheduled render.
                const staleAfterFetch = myVersion !== this._renderVersion;
                if (staleAfterFetch) {
                    this._atlasCommitDirty = true;
                }

                // Present cached tiles for the current render (skip if stale —
                // a newer domain owns the shared assembly buffer).
                if (!staleAfterFetch) {
                    for (const tileInfo of tilesToFetch) {
                        const cached = this.tileCache.get(tileInfo.key);
                        if (cached?.floatData) {
                            if (wrapY && tileInfo._rawTileY !== undefined) {
                                this._copyTileYWrap(tileInfo._tileX, tileInfo._rawTileY,
                                    tileInfo.localX, tileInfo.localY,
                                    yWrapDataOffY, yWrapDataH);
                            } else {
                                this._copyTileToAssembled(cached.floatData, tileInfo.localX, tileInfo.localY);
                            }
                        }
                    }

                    // Y-wrap: re-assemble ALL output tiles now that newly
                    // fetched tiles may have resolved cross-tile canonical
                    // dependencies (e.g., z1 tile 0 padding rows that
                    // reference tile 1's data band).
                    if (wrapY) {
                        for (let i = startX; i <= endX; i++) {
                            const tx = this._mod(i, numTiles);
                            const lx = (i - startX) * this.tileSize;
                            for (let j = startY; j <= endY; j++) {
                                const rty = this._mod(j, numTiles);
                                const ly = (j - startY) * this.tileSize;
                                this._copyTileYWrap(tx, rty, lx, ly,
                                    yWrapDataOffY, yWrapDataH);
                            }
                        }
                    }
                }
            } catch (error) {
                if (error.name === 'AbortError') return; // cancelled by newer render
                log.error('Tile fetch error:', error);
            }
        }

        // Schedule prefetching of border and parent tiles.
        // Pass renderZoom (frozen at render start) — this.zoom may have
        // changed across the await boundary during a moving zoom transition.
        const visibleRange = { startX, endX, startY, endY, numTiles };
        const prefetchTiles = [
            ...this._prefetchBorderTiles(visibleRange, validTxMin, validTxMax, validTyMin, validTyMax, dataExists, renderZoom),
            ...this._prefetchParentTiles(visibleRange, validTxMin, validTxMax, validTyMin, validTyMax, dataExists, renderZoom),
        ];
        if (prefetchTiles.length > 0) {
            this._schedulePrefetch(prefetchTiles);
        }

        // Final version check before committing to texture
        if (myVersion !== this._renderVersion) {
            this._atlasCommitDirty = true;
            return;
        }

        // Sample assembled data to snapshot buffer (using the frozen offset
        // captured at render start — not the live this.offset which may have
        // drifted during the await).
        this._sampleToSnapshot(renderOffset);

        // Update displacement texture
        this._updateDisplacementTexture();

        // Record the offset at which this render actually sampled.
        // _sampleToSnapshot uses Math.round(-ox), so the committed offset
        // is the negation of that integer — getOffsetDelta() then returns
        // only the sub-pixel fractional residual for mesh compensation.
        this._renderedOffset = {
            x: -Math.round(-renderOffset.x),
            y: -Math.round(-renderOffset.y),
        };
        this._renderedZoom = renderZoom;
        // The plane as drawn (the snapshot just sampled at this size)
        this._renderedPlaneSize = this.planeSize;
        if (this._currentViewportRange) {
            this._renderedViewportRange = { ...this._currentViewportRange };
        }
        // The draped overlay follows the ground just committed (commitMeshGeo); the globe's load
        // (_loadGlobeTiles) borrows this render for its own texture: not the plane's ground
        if (!this._loadingGlobe) {
            commitMeshGeo(this, this.planeMaterial, -this._renderedOffset.x, -this._renderedOffset.y, renderZoom);
        }

        this.needsUpdate = true;

        // Flag: true if no further renders are pending (viewport settled).
        // The host uses this to decide whether a full layer re-sync is safe
        // (avoids oscillation from re-sync during active zoom).
        this._isSettled = myVersion === this._renderVersion;

        // Post-render fill: if tiles were freshly fetched (not all from
        // cache), some areas may still be empty (NaN) if prefetch tiles
        // hadn't arrived yet. Schedule a follow-up render so any tiles
        // that arrive in the next 300ms get assembled into the texture.
        if (tilesToFetch.length > 0 && this._isSettled) {
            clearTimeout(this._postRenderFillTimer);
            this._postRenderFillTimer = setTimeout(() => {
                if (this._renderVersion === myVersion) {
                    this._renderTilesInternal();
                }
            }, 300);
        }

        // Notify host that tiles have been rendered (so mesh position can be reset); its mesh may show again
        this._planeStale = false;
        if (this.onTilesRendered) {
            this.onTilesRendered(this);
        }
        if (this.onRenderComplete) {
            this.onRenderComplete(this);
        }
    }

    // ================================================================
    //  GPU Tile Atlas render path
    // ================================================================

    /**
     * Atlas render: fetch missing tiles into cache, then delegate the
     * uniform commit to updateAtlasView (single coherent map-commit owner).
     * @private
     */
    async _renderTilesAtlas() {
        // Not once the plane's engine stopped drawing (a post-render fill set before a switch to the quadtree)
        if (!this.metadata || !this._tileAtlas || !this.planeEngine) {
            return;
        }
        // workerPool is only required for LZ4 decompression.
        // Raw .bin fetches (levels the pyramid holds as .bin) work without workers.
        if (!hasFormat(this.formats, 'bin', this.zoom) && !this.workerPool) {
            return;
        }

        const myVersion = this._renderVersion;

        // Snapshot offset + zoom at the START of this render. this.offset
        // mutates across the await boundary (_syncDEM runs on other frames),
        // so every computation in this render must use the frozen values.
        const renderOffset = { x: this.offset.x, y: this.offset.y };
        const renderZoom = this.zoom;

        // Dynamic geometry resolution (same as CPU path)
        const optimalSize = this._computeOptimalSnapshotSize();
        if (optimalSize !== this.planeSize) {
            this._updateSnapshotResolution(optimalSize);
        }

        // Snapped mosaicOrigin — computed after resolution update so the
        // stride reflects any planeSize change.  Tile range must cover the
        // committed origin, not the unsnapped renderOffset.
        const mosaicScale = (this.tileSize * Math.pow(2, renderZoom)) / this.metadata.width;
        const alignX = Math.round(this.alignmentOffset.x * mosaicScale);
        const alignY = Math.round(this.alignmentOffset.y * mosaicScale);
        const moX = this._snapMosaicOrigin(-renderOffset.x + alignX);
        const moY = this._snapMosaicOrigin(-renderOffset.y + alignY);

        let startX, endX, startY, endY, numTiles;
        if (this._latticeAlignedPan) {
            // Derive from snapped origin — include UV=1 endpoint
            numTiles = Math.pow(2, renderZoom);
            startX = Math.floor(moX / this.tileSize);
            endX = Math.floor((moX + this.planeSize) / this.tileSize);
            startY = Math.floor(moY / this.tileSize);
            endY = Math.floor((moY + this.planeSize) / this.tileSize);
        } else if (this._patch) {
            // The globe's patch: its window, its last column and the pixel past each side (_patchTileRange)
            numTiles = Math.pow(2, renderZoom);
            ({ sX: startX, eX: endX, sY: startY, eY: endY } = this._patchTileRange(moX, moY));
        } else {
            // Original range from unsnapped offset
            ({ startX, endX, startY, endY, numTiles } = calculateVisibleTileRange(
                renderZoom, renderOffset, this.planeSize, this.tileSize));
        }

        const { validTxMin, validTxMax, validTyMin, validTyMax, dataExists } = calculateValidTileBounds(
            this.metadata,
            this.zoom,
            this.maxZoom,
            this.tileSize
        );

        const tilesX = endX - startX + 1;
        const tilesY = endY - startY + 1;

        // Safety: fall back to CPU only when the atlas physically cannot
        // hold every visible tile.  This used to be a flat 256 — the size
        // of the old uniform indirection arrays — which pushed any mosaic
        // above 4096 (17×17 = 289 tiles) permanently onto the CPU path.
        // The map is a texture now, so the real limit is atlas layers.
        const atlasSlots = this._tileAtlas?.capacity ?? 256;
        if (tilesX * tilesY > atlasSlots) {
            // The globe's patch is drawn by the atlas shader only: it keeps what it shows
            if (this._patch) {
                log.warn(`Globe patch: ${tilesX * tilesY} tiles past the atlas's ${atlasSlots}, not drawn`);
                return;
            }
            this._ensurePlanarMaterial(false);
            return this._renderTilesInternal();
        }

        // Restore atlas material if a previous render fell back to CPU
        this._ensurePlanarMaterial(true);

        // ---- Determine which tiles need fetching ----
        // This scan is local/transient — NO scratch map writes survive the
        // await boundary.  The actual map commit is done by updateAtlasView
        // after fetching completes.
        const tilesToFetch = [];
        const folder = this.options.folder || 'dem';

        // Y-wrap: canonical source tile addressing for fetch
        const wrapLat = this._wrapLatitude && dataExists;
        const dataTilesYFetch = wrapLat ? (validTyMax - validTyMin + 1) : 0;
        const fetchSeen = wrapLat ? new Set() : null;

        // The globe's patch fetches its box's tiles only, one around (Kaveh 2026-11-19, "Cut the cost now": the
        // window's square holds a wide box's out-of-view rows too); the plane its window
        const reach = (this._patch && this._patchTileBox(renderZoom, startX, endX, startY, endY)) || {
            startX,
            endX,
            startY,
            endY,
        };
        // A tile the atlas holds though the cache dropped its entry is fetched again (the CPU's reads: hover, stings,
        // placement) only while the tiles reached and the levels under them fit the cache; past it they would push
        // one another out for ever (Kaveh 2026-11-19: an L7 window, 4,096 tiles where the browser keeps its memory to
        // itself, Firefox): drawn from the atlas, the CPU reading its parent (sampleAtMosaic)
        const reached = (reach.endX - reach.startX + 1) * (reach.endY - reach.startY + 1);
        const refetchHeld = reached * WINDOW_ROOM <= this.tileCache.maxSize;
        const held = this._tileAtlas.tileToLayer;

        for (let i = reach.startX; i <= reach.endX; i++) {
            const tileX = this._mod(i, numTiles);
            for (let j = reach.startY; j <= reach.endY; j++) {
                let tileY;
                if (wrapLat) {
                    const rawTileY = this._mod(j, numTiles);
                    tileY = validTyMin + this._mod(rawTileY - validTyMin, dataTilesYFetch);
                } else {
                    tileY = this._mod(j, numTiles);
                }

                const tileShouldExist =
                    dataExists &&
                    tileX >= validTxMin &&
                    tileX <= validTxMax &&
                    tileY >= validTyMin &&
                    tileY <= validTyMax;
                if (!tileShouldExist) continue;

                const cacheKey = `${folder}/${renderZoom}/${tileX}/${tileY}`;
                // Dedup: wrapLat can map multiple presentation tiles to the
                // same canonical source tile — skip if already queued.
                if (fetchSeen) {
                    if (fetchSeen.has(cacheKey)) continue;
                    fetchSeen.add(cacheKey);
                }
                if (this._failedTiles.has(cacheKey)) continue;

                if (this.tileCache.has(cacheKey)) {
                    const cached = this.tileCache.get(cacheKey);
                    // Ghost: cached key with no floatData and not in atlas.
                    // Delete so this iteration (or updateAtlasView) treats it
                    // as uncached → queued for fetch.
                    if (!cached?.floatData && this._tileAtlas.getLayer(cacheKey) < 0) {
                        this.tileCache.delete(cacheKey);
                        tilesToFetch.push({
                            key: cacheKey,
                            url: this._tileUrl(renderZoom, tileX, tileY),
                        });
                    }
                    // Already cached (floatData or atlas-resident) — updateAtlasView
                    // will upload/commit it.
                } else if (refetchHeld || !held.has(cacheKey)) {
                    tilesToFetch.push({
                        key: cacheKey,
                        url: this._tileUrl(renderZoom, tileX, tileY),
                    });
                }
            }
        }

        // ---- Fetch missing tiles ----
        if (tilesToFetch.length > 0) {
            try {
                const signal = this._fetchAbort?.signal;
                // Coarse first (coarseFirst): many tiles to fetch (Auto's
                // floor over a wide view: 512 at the world's level 5) — the
                // coarser levels under them first, a level up at a time: the
                // first shown whole, the tiles of the finer ones as they
                // arrive, over the coarser through the atlas's parent
                // fallback; from the view's centre out (Kaveh 2026-11-13:
                // level 3 at once, then 4, then 5). The globe's patch once it
                // has shown a level: the coarsest step alone (every tile under
                // something; cached mostly), then its own tiles over what it
                // shows, no level between (Kaveh 2026-11-19, "Cut the cost now")
                if (this._coarseFirst && !wrapLat && tilesToFetch.length > COARSE_FIRST_TILES) {
                    const centre = { x: (reach.startX + reach.endX + 1) / 2, y: (reach.startY + reach.endY + 1) / 2 };
                    const steps = this._coarseLadder(tilesToFetch, renderZoom, centre);
                    const ladder = this._patch && this._patchShown ? steps.slice(0, 1) : steps;
                    for (let i = 0; i < ladder.length; i++) {
                        const { zoom, list } = ladder[i];
                        // The first level whole (a tile missing under nothing
                        // would show flat at the mean), the finer ones as they
                        // arrive over it
                        if (list.length && i === 0) await this._fetchIntoCache(list, zoom, signal);
                        else if (list.length) await this._fetchShown(list, zoom, signal, myVersion);
                        if (myVersion !== this._renderVersion) return;
                        // The first level shows at once, even when cached already
                        if (i === 0 || list.length) this.updateAtlasView({ withParents: true });
                    }
                    const ordered = centreFirst(tilesToFetch, centre.x, centre.y, numTiles);
                    await this._fetchShown(ordered, renderZoom, signal, myVersion);
                } else {
                    await this._fetchIntoCache(tilesToFetch, renderZoom, signal);
                }
            } catch (error) {
                if (error.name === 'AbortError') return;
                log.error('Atlas tile fetch error:', error);
            }
        }

        // ---- Version check: bail if a newer request superseded us ----
        // Cached tiles are preserved; only publication is gated.
        if (myVersion !== this._renderVersion) return;

        // ---- Commit via the shared map-commit owner ----
        // updateAtlasView rebuilds scratch maps from current this.zoom and
        // this.offset (live state, not stale snapshot).  It uploads any
        // newly cached tiles to the atlas and commits uniforms atomically.
        // withParents: true for ALL callers — the full atlas path always
        // used parent fallback (child-first, parent for gaps).
        this.updateAtlasView({ withParents: true });

        // ---- Diagnostic snapshot (inspect via window._atlasDiag) ----
        // Read from committed uniforms and current renderer state (set by
        // updateAtlasView), not stale local variables from render start.
        const diagU = this.planeMaterial?.uniforms;
        const cTilesX = diagU ? diagU.visibleTileCount.value.x : 0;
        const cTilesY = diagU ? diagU.visibleTileCount.value.y : 0;
        const cSlots = cTilesX * cTilesY;
        const diagLm = this._atlasLayerMap;
        const diagPlm = this._atlasParentLMap;
        let diagFilled = 0, diagParents = 0;
        if (diagLm && diagPlm) {
            for (let k = 0; k < cSlots; k++) {
                if (diagLm[k] >= 0) diagFilled++;
                if (diagPlm[k] >= 0) diagParents++;
            }
        }
        window._atlasDiag = {
            ts: performance.now().toFixed(0),
            zoom: this.zoom,
            renderedZoom: this._renderedZoom,
            requestedZoom: renderZoom,
            planeSize: this.planeSize,
            tilesX: cTilesX,
            tilesY: cTilesY,
            totalSlots: cSlots,
            filled: diagFilled,
            missing: cSlots - diagFilled,
            parentLOD: diagParents,
            fetching: tilesToFetch.length,
            tileOrigin: diagU ? { x: diagU.tileOrigin.value.x, y: diagU.tileOrigin.value.y } : null,
            mosaicOrigin: diagU ? { x: diagU.mosaicOrigin.value.x, y: diagU.mosaicOrigin.value.y } : null,
            offset: { x: this.offset.x.toFixed(1), y: this.offset.y.toFixed(1) },
            renderedOffset: this._renderedOffset
                ? { x: this._renderedOffset.x.toFixed(1), y: this._renderedOffset.y.toFixed(1) } : null,
            delta: this.getOffsetDelta ? this.getOffsetDelta() : null,
            settled: this._isSettled,
            atlasSize: this._tileAtlas.size,
            version: myVersion,
            targetLocked: this._targetLocked,
            dirty: this._atlasCommitDirty,
        };
        if (this._isSettled) {
            const mo = diagU?.mosaicOrigin?.value;
            log.info(
                `Atlas render z${this.zoom}: ${diagFilled}/${cSlots} tiles, ${diagParents} LOD, ${tilesToFetch.length} fetched` +
                (mo ? `, mosaic(${mo.x},${mo.y})` : '')
            );
        }

        // The globe's patch has shown its level: coarser steps from now on
        // only as the coarsest of a ladder (above)
        if (this._patch) this._patchShown = true;

        // Prefetch border + parent tiles.
        // Pass renderZoom (frozen at render start) — this.zoom may have
        // changed across the await boundary during a moving zoom transition.
        // Not on the globe's patch (Kaveh 2026-11-19, "Cut the cost now"):
        // its box has its margin, its levels come as the camera asks (a
        // ring of 5 tiles and two levels up were ~2,000 tiles more at L7)
        const visibleRange = { startX, endX, startY, endY, numTiles };
        const prefetchTiles = this._patch ? [] : [
            ...this._prefetchBorderTiles(visibleRange, validTxMin, validTxMax, validTyMin, validTyMax, dataExists, renderZoom),
            ...this._prefetchParentTiles(visibleRange, validTxMin, validTxMax, validTyMin, validTyMax, dataExists, renderZoom),
        ];
        if (prefetchTiles.length > 0) {
            this._schedulePrefetch(prefetchTiles);
        }

        // Post-render fill: re-render after 300ms to pick up tiles that
        // arrived late. Unconditional — don't gate on _renderVersion because
        // onTilesRendered → _syncDEM can bump the version even when idle.
        // The _failedTiles set prevents infinite 404 loops.
        if (tilesToFetch.length > 0 && this._isSettled) {
            clearTimeout(this._postRenderFillTimer);
            this._postRenderFillTimer = setTimeout(() => this._renderTilesAtlas(), 300);
        }

        // Free CPU-side tile data for tiles safely on GPU
        this._enforceTileBudget();
        // NOTE: callbacks (onTilesRendered, onRenderComplete) are fired by
        // updateAtlasView — not duplicated here.
    }

    /**
     * Fetch tiles into the tile cache: raw .bin where the pyramid holds that
     * level, else LZ4 through the workers; a 404 marks a tile failed, other
     * errors after two tries.
     * @param {{key: string, url: string}[]} tiles
     * @param {number} zoom - Their level
     * @param {AbortSignal} [signal]
     * @param {{urgent?: boolean}} [options] - urgent: past the renderer's in-flight budget (_fetchTilesRaw)
     * @private
     */
    async _fetchIntoCache(tiles, zoom, signal, options) {
        const decompressedTiles = hasFormat(this.formats, 'bin', zoom)
            ? await this._fetchTilesRaw(tiles, signal, options)
            : await this._fetchTilesDistributed(tiles);

        // _fetchTilesRaw caches tiles individually on success.
        // Cache remaining tiles from _fetchTilesDistributed and
        // record error status for all paths.
        const tileErrors = decompressedTiles._errors || {};
        for (const tileInfo of tiles) {
            if (this.tileCache.has(tileInfo.key)) {
                this._tileRetryCount.delete(tileInfo.key);
                continue;
            }
            const buffer = decompressedTiles[tileInfo.key];
            if (buffer && buffer.byteLength === this.tileSize * this.tileSize * 4) {
                const floatData = new Float32Array(buffer);
                this.tileCache.set(tileInfo.key, { floatData });
                this._tileEpoch++;
                this._tileRetryCount.delete(tileInfo.key);
            } else {
                const reason = tileErrors[tileInfo.key];
                if (reason === 'http-404' || reason === 'http-410') {
                    this._failedTiles.add(tileInfo.key);
                } else if (reason) {
                    const count = (this._tileRetryCount.get(tileInfo.key) || 0) + 1;
                    this._tileRetryCount.set(tileInfo.key, count);
                    if (count >= 2) {
                        this._failedTiles.add(tileInfo.key);
                    }
                }
            }
        }
    }

    /**
     * The finer elevation sources shown over its own pyramid (Kaveh 2026-11-24, "One surface, finest wins": GEBCO under
     * EMODnet under Ifremer's surveys): its quadtree draws, where each has data, the finest shown there over the coarser
     * ones and its own heights (demMosaic.js); none: its own pyramid alone
     * @param {Object[]} sources - MosaicSource (GlobeQuadtree.js), finest first
     */
    setMosaicSources(sources) {
        const next = [...(sources ?? [])];
        const was = this.mosaicSources;
        if (next.length === was.length && next.every((s, i) => s === was[i])) return;
        this.mosaicSources = next;
        // The CPU readers' tiles are the mosaic's from now (tileKey)
        this._sampleMemo = null;
        this._mosaicSpace = next.length ? `~${next.map((s) => s.id).join('+')}` : '';
        this._globeQuadtree?.mosaicChanged();
    }

    /**
     * A data tile's key in the cache as the drawn terrain names it: under its quadtree's mosaic the tile composed there
     * (GlobeQuadtree._keyOf), else its own pyramid's
     * @param {number} z
     * @param {number} x
     * @param {number} y
     * @returns {string}
     */
    tileKey(z, x, y) {
        const q = this._globeQuadtree;
        if (this._quadtree && q?.grid?.sources.length) return q._keyOf(z, x, y);
        return `${this.options.folder || 'dem'}/${z}/${x}/${y}`;
    }

    /** @returns {Object|null|undefined} A cache entry without reordering the cache */
    _cacheEntry(key) {
        const cache = this.tileCache;
        return cache?.peek ? cache.peek(key) : cache?.cache?.get(key);
    }

    /** @returns {Promise<Float32Array|null>} Its own pyramid's tile (z, x, y), from the cache or fetched into it */
    async _baseHeights(z, x, y) {
        const key = `${this.options.folder || 'dem'}/${z}/${x}/${y}`;
        if (!this._cacheEntry(key)?.floatData && !this._failedTiles.has(key)) {
            await this._fetchIntoCache([{ key, url: this._tileUrl(z, x, y) }], z);
        }
        return this._cacheEntry(key)?.floatData ?? null;
    }

    /**
     * A mosaic source's tile (z, x, y): its heights (NaN where it has none) and, on its footprint's edge, its blend
     * weights, from the cache or fetched into it (one fetch a tile); null where it has none
     * @param {Object} source - MosaicSource
     * @returns {Promise<{floatData: Float32Array, weights: Float32Array|null}|null>}
     */
    _sourceTile(source, z, x, y) {
        const key = `${source.folder}/${z}/${x}/${y}`;
        const cached = this._cacheEntry(key);
        if (cached?.floatData) return Promise.resolve(cached);
        if (this._failedTiles.has(key)) return Promise.resolve(null);
        let job = this._sourceFetches.get(key);
        if (job) return job;
        const signal = this._lifetimeAbort?.signal;
        const get = (url) =>
            fetch(url, signal ? { signal } : undefined)
                .then((r) => (r.ok ? r.arrayBuffer() : null))
                .catch(() => null);
        const cells = this.tileSize * this.tileSize;
        job = Promise.all([
            get(`${source.folder}/${z}/${x}/${y}.bin`),
            source.weighted?.(z, x, y) ? get(`${source.folder}/${z}/${x}/${y}.w`) : null,
        ])
            .then(([h, w]) => {
                if (this._disposed) return null;
                if (h?.byteLength !== cells * 4) {
                    this._failedTiles.add(key);
                    return null;
                }
                const entry = {
                    floatData: new Float32Array(h),
                    weights: w?.byteLength === cells ? weightsOf(new Uint8Array(w)) : null,
                };
                this.tileCache.set(key, entry);
                return entry;
            })
            .finally(() => this._sourceFetches.delete(key));
        this._sourceFetches.set(key, job);
        return job;
    }

    /**
     * A mosaic tile into the cache (Kaveh 2026-11-24, "One surface, finest wins"): its own pyramid's tile for it (past
     * its last level read from its ancestor, as the shader reads a parent) under each source drawn there, coarsest
     * first (demMosaic.composeTile); per pixel the source drawn kept beside the heights (`drawn`: 0 its own pyramid,
     * i + 1 `sources[i]`), for hover. Its own pyramid's tile failing fails it.
     * @param {string} key - Its key (GlobeQuadtree._keyOf)
     * @param {number} z
     * @param {number} x
     * @param {number} y
     * @param {Object[]} sources - The sources over it, finest first (GlobeQuadtree.covering)
     * @private
     */
    async _composeIntoCache(key, z, x, y, sources) {
        const zb = Math.min(z, this.maxZoom);
        const db = z - zb;
        const [base, ...tiles] = await Promise.all([
            this._baseHeights(zb, x >> db, y >> db),
            ...sources.map((s) => {
                const d = z - Math.min(z, s.maxZoom);
                return this._sourceTile(s, z - d, x >> d, y >> d);
            }),
        ]);
        if (this._disposed) return;
        if (!base) {
            this._failedTiles.add(key);
            return;
        }
        // Read past their edges, the ancestors' neighbours (demMosaic.readFrom: no step where two meet; Kaveh
        // 2026-11-26, "Fix before deploying"): the base's within its pyramid, a source's where it has a tile
        const level = this._globeQuadtree?.grid?.levels?.[zb];
        const inBase = (ax, ay) => !level || (ay >= level.ty0 && ay <= level.ty1 && ax >= level.tx0 && ax <= level.tx1);
        const [baseAround, ...sourceAround] = await Promise.all([
            this._aroundOf(zb, db, x, y, (ax, ay) => (inBase(ax, ay) ? this._baseHeights(zb, ax, ay) : null)),
            ...sources.map((s, i) => {
                const zs = Math.min(z, s.maxZoom);
                if (!tiles[i]) return null;
                return this._aroundOf(zs, z - zs, x, y, (ax, ay) =>
                    s.has(zs, ax, ay) ? this._sourceTile(s, zs, ax, ay) : null
                );
            }),
        ]);
        if (this._disposed) return;
        const layers = [];
        for (let i = sources.length - 1; i >= 0; i--) {
            const t = tiles[i];
            if (!t) continue;
            const d = z - Math.min(z, sources[i].maxZoom);
            const around = sourceAround[i];
            const heightsAround = around && ((dx, dy) => around(dx, dy)?.floatData ?? null);
            const weightsAround =
                around &&
                ((dx, dy) => {
                    const beside = around(dx, dy);
                    return beside ? (beside.weights ?? FULL_WEIGHT) : null;
                });
            layers.push({
                heights: readFrom(t.floatData, d, x, y, undefined, heightsAround),
                weights: t.weights ? readFrom(t.weights, d, x, y, undefined, weightsAround) : null,
                index: i + 1,
            });
        }
        const drawn = new Uint8Array(this.tileSize * this.tileSize);
        const floatData = composeTile(readFrom(base, db, x, y, undefined, baseAround), layers, undefined, drawn);
        this.tileCache.set(key, { floatData, drawn, sources });
        this._tileEpoch++;
    }

    /**
     * The neighbours of tile (x, y)'s ancestor `up` levels above (at level `za`) that a read past its edges needs
     * (demMosaic.neighboursRead), fetched: a lookup (dx, dy) → the tile beside, null where there is none; null when
     * none is read
     * @param {number} za - The ancestor's level
     * @param {number} up
     * @param {number} x - The tile's column at its own level
     * @param {number} y - Its row
     * @param {(ax: number, ay: number) => Promise<*>|null} get - A tile of the ancestor's level (columns round the world)
     * @returns {Promise<((dx: number, dy: number) => *)|null>}
     * @private
     */
    async _aroundOf(za, up, x, y, get) {
        const pairs = neighboursRead(up, x, y);
        if (!pairs.length) return null;
        const n = 2 ** za;
        const ax = x >> up;
        const ay = y >> up;
        const got = await Promise.all(
            pairs.map(([dx, dy]) => {
                const ny = ay + dy;
                return ny < 0 || ny >= n ? null : get((((ax + dx) % n) + n) % n, ny);
            })
        );
        const beside = new Map(pairs.map(([dx, dy], i) => [dx * 3 + dy, got[i] ?? null]));
        return (dx, dy) => beside.get(dx * 3 + dy) ?? null;
    }

    /**
     * The coarser levels a large fetch shows first (coarseFirst; Kaveh
     * 2026-11-13: the world's level 3 at once, then 4, then 5): from the
     * finest coarser level whose tiles over the same ones are at most
     * COARSE_FIRST_TILES, every level up to the fetch's own, each with those
     * of its tiles not yet cached (nor failed), from the view's centre out.
     * @param {{key: string}[]} tiles - The fetch, keys ending /zoom/x/y
     * @param {number} zoom - Their level
     * @param {{x: number, y: number}} centre - The view's centre, in that level's tiles
     * @returns {{zoom: number, list: {key: string, url: string}[]}[]} Coarsest
     *   first; none when no coarser level is that small
     * @private
     */
    _coarseLadder(tiles, zoom, centre) {
        const folder = this.options.folder || 'dem';
        const xy = tiles.map((t) => t.key.split('/').slice(-2).map(Number));
        let first = 0;
        for (let d = 1; d <= zoom && !first; d++) {
            const under = new Set();
            for (const [x, y] of xy) under.add(`${x >> d}/${y >> d}`);
            if (under.size <= COARSE_FIRST_TILES) first = d;
        }
        const ladder = [];
        for (let d = first; d >= 1; d--) {
            const z = zoom - d;
            const seen = new Set();
            const list = [];
            for (const [x, y] of xy) {
                const key = `${folder}/${z}/${x >> d}/${y >> d}`;
                if (seen.has(key)) continue;
                seen.add(key);
                if (!this.tileCache.has(key) && !this._failedTiles.has(key) && !this._tileAtlas?.tileToLayer?.has(key))
                    list.push({ key, url: this._tileUrl(z, x >> d, y >> d) });
            }
            const scale = 1 << d;
            ladder.push({ zoom: z, list: centreFirst(list, centre.x / scale, centre.y / scale, 1 << z) });
        }
        return ladder;
    }

    /**
     * Fetch tiles into the cache (_fetchIntoCache), showing them as they
     * arrive: a commit at most every STREAM_SHOW_MS while new ones came in
     * and no newer render has started (Kaveh 2026-11-13, "higher levels tiles
     * continue to update and display as they arrive").
     * @param {{key: string, url: string}[]} tiles
     * @param {number} zoom - Their level
     * @param {AbortSignal} [signal]
     * @param {number} version - The render asking (_renderVersion)
     * @private
     */
    async _fetchShown(tiles, zoom, signal, version) {
        let epoch = this._tileEpoch;
        const timer = setInterval(() => {
            if (version !== this._renderVersion || this._disposed || !this.planeEngine) return;
            if (this._tileEpoch === epoch) return;
            epoch = this._tileEpoch;
            this.updateAtlasView({ withParents: true });
        }, STREAM_SHOW_MS);
        try {
            await this._fetchIntoCache(tiles, zoom, signal);
        } finally {
            clearInterval(timer);
        }
    }

    /**
     * Tile URL for a given zoom/x/y: raw .bin where the pyramid holds it (no
     * worker decompression needed), else .lz4.
     * @private
     */
    _tileUrl(zoom, tileX, tileY) {
        const folder = this.options.folder || 'dem';
        const ext = hasFormat(this.formats, 'bin', zoom) ? '.bin' : '.lz4';
        return `${folder}/${zoom}/${tileX}/${tileY}${ext}`;
    }

    /**
     * Fetch raw .bin tiles directly on the main thread (no worker needed).
     * Tiles that 404 (e.g., VGG has no .bin pyramid) are collected into a
     * fallback list and decompressed via the worker pool as .lz4.
     * Returns a { key: ArrayBuffer } map matching _fetchTilesDistributed's API.
     * An urgent batch (the coarse globe's few tiles) goes past the in-flight
     * budget: asked for at once, the browser serves them before the next of
     * a window's, which wait for its slots (a waiting batch could otherwise
     * wait for a busy one to end: its workers take back each slot they free).
     * @param {{key: string, url: string}[]} tiles
     * @param {AbortSignal} [signal] - Aborted: none of its tiles asked for from then
     * @param {{urgent?: boolean}} [options]
     * @private
     */
    async _fetchTilesRaw(tiles, signal, { urgent = false } = {}) {
        const expected = this.tileSize * this.tileSize * 4;
        const results = {};
        const fallback = [];
        const CONCURRENCY = 6; // Chrome's per-domain connection limit
        const inFlight = this._inFlightFetches;
        const tileCache = this.tileCache;

        // In-flight dedup across all concurrent render/prefetch batches.
        // Each URL has at most one physical HTTP request.  Results are
        // cached in tileCache immediately on successful completion so
        // later overlapping batches find them in cache rather than
        // re-fetching.  No abort signal on fetches — tile data is valid
        // regardless of which render version requested it.
        let cursor = 0;
        let stopped = false;
        const fetchOne = async (tile) => {
            // Skip remaining tiles if disposed — don't throw, preserve
            // results obtained so far.
            if (stopped || this._disposed) { stopped = true; return; }

            // Skip if already in tileCache (another batch cached it
            // while we were queued)
            if (tileCache.has(tile.key)) {
                const cached = tileCache.get(tile.key);
                if (cached?.floatData) {
                    results[tile.key] = cached.floatData.buffer;
                    return;
                }
            }

            const url = tile.url;
            try {
                let bufferPromise = inFlight.get(url);
                if (!bufferPromise) {
                    const lifetimeSignal = this._lifetimeAbort?.signal;
                    bufferPromise = fetch(url, lifetimeSignal ? { signal: lifetimeSignal } : undefined)
                        .then(resp => {
                            if (!resp.ok) return { _notOk: true, status: resp.status };
                            return resp.arrayBuffer();
                        })
                        .finally(() => inFlight.delete(url));
                    inFlight.set(url, bufferPromise);
                }
                const result = await bufferPromise;
                if (result && result._notOk) {
                    fallback.push({ ...tile, url: url.replace(/\.bin$/, '.lz4'), _binStatus: result.status });
                    return;
                }
                if (result?.byteLength === expected) {
                    results[tile.key] = result;
                    // Cache immediately — other batches can find it
                    // without re-fetching.
                    if (!this._disposed) {
                        tileCache.set(tile.key, { floatData: new Float32Array(result) });
                        this._tileEpoch++;
                        this._atlasCommitDirty = true;
                    }
                }
            } catch (err) {
                // Network/fetch errors — queue for LZ4 fallback
                fallback.push({ ...tile, url: url.replace(/\.bin$/, '.lz4'), _binStatus: 0 });
            }
        };

        // Semaphore: limit TOTAL in-flight across all batches to
        // CONCURRENCY.  Each worker waits for an in-flight slot.
        const activeWorkers = urgent ? tiles.length : Math.min(CONCURRENCY, tiles.length);
        const worker = async () => {
            while (!stopped && cursor < tiles.length) {
                // Respect renderer-wide in-flight budget (not an urgent batch)
                while (!urgent && inFlight.size >= CONCURRENCY && !stopped) {
                    await new Promise(r => setTimeout(r, 10));
                }
                // A render superseded (its signal, aborted when a newer one
                // starts): none of its tiles asked for from here, those in
                // flight still land in the cache (Kaveh 2026-11-19, "Cut the
                // cost now": the switch's 4,000 tiles fetched on while the
                // next level and the coarse globe waited)
                if (signal?.aborted) break;
                const idx = cursor++;
                if (idx >= tiles.length) break;
                await fetchOne(tiles[idx]);
            }
        };
        await Promise.all(Array.from({ length: activeWorkers }, worker));

        // Decompress any tiles that only exist as .lz4.
        // try/catch: a fallback rejection must not discard raw successes.
        if (fallback.length > 0 && this.workerPool) {
            try {
                const lz4Results = await this._fetchTilesDistributed(fallback);
                // Merge successful tile data
                for (const key of Object.keys(lz4Results)) {
                    if (key === '_errors') continue;
                    results[key] = lz4Results[key];
                }
                // C3: preserve transient .bin error when .lz4 is permanently absent
                const lz4Errors = lz4Results._errors;
                if (lz4Errors) {
                    if (!results._errors) results._errors = {};
                    for (const fb of fallback) {
                        const lz4Err = lz4Errors[fb.key];
                        if (!lz4Err) continue;
                        if ((lz4Err === 'http-404' || lz4Err === 'http-410') &&
                            fb._binStatus && fb._binStatus !== 404 && fb._binStatus !== 410) {
                            results._errors[fb.key] = 'http-' + fb._binStatus;
                        } else {
                            results._errors[fb.key] = lz4Err;
                        }
                    }
                }
            } catch (err) {
                log.warn('LZ4 fallback failed, preserving raw successes:', err.message);
                // C4: keyed failure accounting for all fallback tiles
                if (!results._errors) results._errors = {};
                for (const fb of fallback) {
                    results._errors[fb.key] = 'worker-rejected';
                }
            }
        }
        return results;
    }

    /**
     * Distribute tile fetches across all workers in the pool.
     * Returns a merged { key: ArrayBuffer } map of decompressed tiles.
     * @private
     */
    async _fetchTilesDistributed(tiles) {
        const poolSize = this.workerPool.size;

        // Single tile or single worker — no split needed
        if (tiles.length <= 1 || poolSize <= 1) {
            const result = await this.workerPool.post({ batch: tiles });
            const out = result.decompressedTiles;
            if (result.errors) out._errors = result.errors;
            return out;
        }

        // Round-robin distribute tiles across sub-batches
        const subBatches = Array.from({ length: Math.min(poolSize, tiles.length) }, () => []);
        for (let i = 0; i < tiles.length; i++) {
            subBatches[i % subBatches.length].push(tiles[i]);
        }

        // allSettled: one worker failure does not discard successful siblings
        const outcomes = await Promise.allSettled(subBatches.map((sb) => this.workerPool.post({ batch: sb })));

        const merged = {};
        const mergedErrors = {};
        for (const outcome of outcomes) {
            if (outcome.status === 'fulfilled') {
                Object.assign(merged, outcome.value.decompressedTiles);
                if (outcome.value.errors) Object.assign(mergedErrors, outcome.value.errors);
            } else {
                log.warn('Worker batch rejected:', outcome.reason?.message);
            }
        }
        if (Object.keys(mergedErrors).length > 0) merged._errors = mergedErrors;
        return merged;
    }

    _copyTileToAssembled(floatData, localX, localY) {
        const ts = this.tileSize;
        const as = this.currentAssembledSize;
        const dst = this.currentAssembledData;
        for (let row = 0; row < ts; row++) {
            dst.set(floatData.subarray(row * ts, row * ts + ts), (localY + row) * as + localX);
        }
    }

    /**
     * Row-level canonical copy for Y-wrap: each output row resolves its
     * canonical source tile from the cache or an upsampled parent,
     * handling sub-tile padding at z0/z1 and full-tile-period padding
     * at higher zooms.
     *
     * Parent buffers are computed once per canonical tile and cached
     * across all rows within a single assembly call.
     * @private
     */
    _copyTileYWrap(tileX, rawTileY, localX, localY, dataOffY, dataH) {
        const ts = this.tileSize;
        const as = this.currentAssembledSize;
        const dst = this.currentAssembledData;
        const folder = this.options.folder || 'dem';

        // Per-canonical-tile parent fallback (computed on first miss)
        const parentBufs = new Map();

        for (let row = 0; row < ts; row++) {
            const mosaicY = rawTileY * ts + row;
            const canonY = Math.floor(dataOffY + this._mod(mosaicY - dataOffY, dataH));
            const canonTY = Math.floor(canonY / ts);
            const canonRow = canonY - canonTY * ts;

            const key = `${folder}/${this.zoom}/${tileX}/${canonTY}`;
            const cached = this.tileCache.get(key);
            let srcData;
            if (cached?.floatData) {
                srcData = cached.floatData;
            } else {
                // Compute upsampled parent for this canonical tile (once)
                if (!parentBufs.has(canonTY)) {
                    const pInfo = this._getParentTileData(tileX, canonTY, this.zoom);
                    parentBufs.set(canonTY, pInfo
                        ? this._upsampleParentTile(pInfo)
                        : null);
                }
                srcData = parentBufs.get(canonTY);
                if (!srcData) continue;
            }

            dst.set(srcData.subarray(canonRow * ts, canonRow * ts + ts),
                    (localY + row) * as + localX);
        }
    }

    /**
     * Compute border tiles (1-tile margin) around the visible range for prefetching
     * @private
     */
    _prefetchBorderTiles(visibleRange, validTxMin, validTxMax, validTyMin, validTyMax, dataExists, renderZoom) {
        const { startX, endX, startY, endY, numTiles } = visibleRange;
        const tiles = [];
        const folder = this.options.folder || 'dem';
        // Use frozen renderZoom — this.zoom may have changed after the await
        const zoom = renderZoom ?? this.zoom;

        // Y-wrap: canonical tile addressing + dedup
        const wrapLat = this._wrapLatitude && dataExists;
        const dataTilesYPre = wrapLat ? (validTyMax - validTyMin + 1) : 0;
        const seen = new Set();

        // Omnidirectional prefetch ring (5 tiles in all directions)
        // so panning in any direction finds tiles already cached.
        const padW = 5;
        const padE = 5;
        const padN = 5;
        const padS = 5;

        for (let i = startX - padW; i <= endX + padE; i++) {
            for (let j = startY - padN; j <= endY + padS; j++) {
                // Skip tiles already in the visible range
                if (i >= startX && i <= endX && j >= startY && j <= endY) continue;

                const tileX = this._mod(i, numTiles);
                let tileY;
                if (wrapLat) {
                    const rawTileY = this._mod(j, numTiles);
                    tileY = validTyMin + this._mod(rawTileY - validTyMin, dataTilesYPre);
                } else {
                    tileY = this._mod(j, numTiles);
                }
                const cacheKey = `${folder}/${zoom}/${tileX}/${tileY}`;

                if (seen.has(cacheKey) || this.tileCache.has(cacheKey)) continue;
                seen.add(cacheKey);

                const tileShouldExist =
                    dataExists &&
                    tileX >= validTxMin &&
                    tileX <= validTxMax &&
                    tileY >= validTyMin &&
                    tileY <= validTyMax;
                if (!tileShouldExist) continue;

                tiles.push({
                    key: cacheKey,
                    url: this._tileUrl(zoom, tileX, tileY),
                });
            }
        }
        return tiles;
    }

    /**
     * Prefetch tiles at adjacent zoom levels so zoom-in/zoom-out transitions
     * find tiles already cached (eliminates dark areas during zoom).
     *
     * Covers: zoom-1 parents, zoom-2 grandparents (for zoom-out),
     * and zoom+1 children of the center area (for zoom-in).
     * @private
     */
    _prefetchParentTiles(visibleRange, validTxMin, validTxMax, validTyMin, validTyMax, dataExists, renderZoom) {
        const { startX, endX, startY, endY, numTiles } = visibleRange;
        const folder = this.options.folder || 'dem';
        // Use frozen renderZoom — this.zoom may have changed after the await
        const zoom = renderZoom ?? this.zoom;
        const seen = new Set();
        const tiles = [];

        // Cache valid-tile bounds per zoom level (avoid recomputing per tile)
        const boundsForZoom = {};
        const getValidBounds = (z) => {
            if (!(z in boundsForZoom)) {
                boundsForZoom[z] = calculateValidTileBounds(this.metadata, z, this.maxZoom, this.tileSize);
            }
            return boundsForZoom[z];
        };

        // Helper: add a tile at a given zoom if it exists in the data domain
        const addTile = (z, tx, ty) => {
            if (z < 0 || z > this.maxZoom) return;
            const b = getValidBounds(z);
            if (!b.dataExists) return;
            const nz = Math.pow(2, z);
            const wrappedX = this._mod(tx, nz);
            const wrappedY = this._mod(ty, nz);
            if (wrappedX < b.validTxMin || wrappedX > b.validTxMax) return;
            if (wrappedY < b.validTyMin || wrappedY > b.validTyMax) return;
            const key = `${folder}/${z}/${wrappedX}/${wrappedY}`;
            if (seen.has(key) || this.tileCache.has(key)) return;
            seen.add(key);
            tiles.push({ key, url: this._tileUrl(z, wrappedX, wrappedY) });
        };

        // Y-wrap: use canonical source tileY for parent/child computation
        const wrapLat = this._wrapLatitude && dataExists;
        const dataTilesYPar = wrapLat ? (validTyMax - validTyMin + 1) : 0;
        const canonTY = (j_) => {
            if (!wrapLat) return this._mod(j_, numTiles);
            const raw = this._mod(j_, numTiles);
            return validTyMin + this._mod(raw - validTyMin, dataTilesYPar);
        };

        // zoom-1 parents (covers zoom-out by one level)
        if (zoom > 0) {
            for (let i = startX; i <= endX; i++) {
                for (let j = startY; j <= endY; j++) {
                    const tx = this._mod(i, numTiles);
                    const ty = canonTY(j);
                    addTile(zoom - 1, Math.floor(tx / 2), Math.floor(ty / 2));
                }
            }
        }

        // zoom-2 grandparents (covers fast zoom-out)
        if (zoom > 1) {
            for (let i = startX; i <= endX; i++) {
                for (let j = startY; j <= endY; j++) {
                    const tx = this._mod(i, numTiles);
                    const ty = canonTY(j);
                    addTile(zoom - 2, Math.floor(tx / 4), Math.floor(ty / 4));
                }
            }
        }

        // zoom+1 children of center tiles (covers zoom-in)
        if (zoom < this.maxZoom) {
            const cx = Math.floor((startX + endX) / 2);
            const cy = Math.floor((startY + endY) / 2);
            // Prefetch a 3x3 area of parent tiles -> 6x6 children at zoom+1
            for (let i = cx - 1; i <= cx + 1; i++) {
                for (let j = cy - 1; j <= cy + 1; j++) {
                    const tx = this._mod(i, numTiles);
                    const ty = canonTY(j);
                    addTile(zoom + 1, tx * 2, ty * 2);
                    addTile(zoom + 1, tx * 2 + 1, ty * 2);
                    addTile(zoom + 1, tx * 2, ty * 2 + 1);
                    addTile(zoom + 1, tx * 2 + 1, ty * 2 + 1);
                }
            }
        }

        return tiles;
    }

    /**
     * Schedule prefetch of tiles during idle time
     * @private
     */
    _schedulePrefetch(tilesToPrefetch) {
        if (!tilesToPrefetch.length) return;
        // Don't compete with visible tile fetches — check both worker pool
        // and renderer-wide in-flight HTTP requests.
        if (this.workerPool?.getPendingCount() > 0) return;
        if (this._inFlightFetches.size > 0) return;

        const schedule = typeof requestIdleCallback === 'function' ? requestIdleCallback : (fn) => setTimeout(fn, 100);

        schedule(() => {
            // Re-check after idle delay — disposal or new fetches may have started.
            if (this._disposed) return;
            if (this.workerPool?.getPendingCount() > 0) return;
            if (this._inFlightFetches.size > 0) return;

            // Skip tiles already cached (another batch may have fetched them)
            const uncached = tilesToPrefetch.filter(
                (t) => !this.tileCache.has(t.key)
            );
            if (uncached.length === 0) return;

            // Split by format: raw .bin vs .lz4 (prefetch can mix zoom levels)
            const rawTiles = uncached.filter((t) => t.url.endsWith('.bin'));
            const lz4Tiles = uncached.filter((t) => t.url.endsWith('.lz4'));

            const cacheTiles = (decompressedTiles) => {
                if (this._disposed) return;
                let added = false;
                for (const tileInfo of uncached) {
                    if (this.tileCache.has(tileInfo.key)) continue;
                    const buffer = decompressedTiles[tileInfo.key];
                    if (buffer && buffer.byteLength === this.tileSize * this.tileSize * 4) {
                        this.tileCache.set(tileInfo.key, { floatData: new Float32Array(buffer) });
                        this._tileEpoch++;
                        added = true;
                    }
                }
                if (added) this._atlasCommitDirty = true;
            };

            const fetches = [];
            if (rawTiles.length) fetches.push(this._fetchTilesRaw(rawTiles));
            if (lz4Tiles.length && this.workerPool) fetches.push(this._fetchTilesDistributed(lz4Tiles));

            // allSettled: one format's failure must not discard the other's successes.
            Promise.allSettled(fetches)
                .then((outcomes) => {
                    if (this._disposed) return;
                    const merged = {};
                    for (const o of outcomes) {
                        if (o.status === 'fulfilled') Object.assign(merged, o.value);
                    }
                    cacheTiles(merged);
                })
                .catch((err) => log.warn('Prefetch error:', err));
        });
    }

    /**
     * Walk up the zoom pyramid to find a cached parent tile
     * @param {number} tileX - Tile X at current zoom
     * @param {number} tileY - Tile Y at current zoom
     * @param {number} zoom - Current zoom level
     * @returns {Object|null} { floatData, subX, subY, scale } or null
     * @private
     */
    _getParentTileData(tileX, tileY, zoom) {
        const folder = this.options.folder || 'dem';
        for (let z = zoom - 1; z >= 0; z--) {
            const diff = zoom - z;
            const scale = Math.pow(2, diff);
            const parentX = Math.floor(tileX / scale);
            const parentY = Math.floor(tileY / scale);
            const cacheKey = `${folder}/${z}/${parentX}/${parentY}`;

            if (this.tileCache.has(cacheKey)) {
                const cached = this.tileCache.get(cacheKey);
                if (cached && cached.floatData) {
                    return {
                        floatData: cached.floatData,
                        subX: tileX % scale,
                        subY: tileY % scale,
                        scale,
                    };
                }
            }
        }
        return null;
    }

    /**
     * Atlas layer of a tile of NaN — no data, drawn as a hole — uploaded once
     * per pyramid; -1 while GL is not ready (the shader's flat mean then).
     * @private
     */
    _noDataLayer() {
        const key = `${this.options.folder || 'dem'}/no-data`;
        const layer = this._tileAtlas.getLayer(key);
        if (layer >= 0) return layer;
        this._noDataTile ??= new Float32Array(this.tileSize * this.tileSize).fill(NaN);
        return this._tileAtlas.upload(key, this._noDataTile);
    }

    /**
     * Find nearest ancestor tile in the atlas for GPU-side LOD fallback.
     * If ancestor is in tileCache but not atlas, uploads it.
     * Writes to parentLayerMap and parentZoomDiff arrays at flatIdx.
     * @private
     */
    _findParentInAtlas(tileX, tileY, flatIdx, parentLMap, parentZDiff, zoom) {
        const folder = this.options.folder || 'dem';
        const atZoom = zoom ?? this.zoom;
        for (let z = atZoom - 1; z >= 0; z--) {
            const diff = atZoom - z;
            const scale = 1 << diff;
            const parentX = Math.floor(tileX / scale);
            const parentY = Math.floor(tileY / scale);
            const parentKey = `${folder}/${z}/${parentX}/${parentY}`;

            // Already in atlas?
            let layer = this._tileAtlas.getLayer(parentKey);
            if (layer >= 0) {
                parentLMap[flatIdx] = layer;
                parentZDiff[flatIdx] = diff;
                return;
            }

            // In tile cache but not atlas? Upload it.
            const cached = this.tileCache.get(parentKey);
            if (cached?.floatData) {
                layer = this._tileAtlas.upload(parentKey, cached.floatData);
                if (layer >= 0) {
                    parentLMap[flatIdx] = layer;
                    parentZDiff[flatIdx] = diff;
                    return;
                }
            }
        }
    }

    /**
     * Free CPU-side floatData for tiles safely resident in the atlas.
     * Keeps the most recent tiles for sampleAtMosaic() and CPU fallback.
     * @private
     */
    _enforceTileBudget() {
        // This pyramid's tiles only: the cache is shared by every DEM on the
        // engine, and another DEM's heights are not this one's to drop
        const CPU_TILE_BUDGET = 200; // ~50MB of this pyramid's CPU tile data
        const prefix = `${this.options.folder || 'dem'}/`;
        const cacheMap = this.tileCache.cache; // LRUCache wraps a Map
        const held = [];
        for (const [key, val] of cacheMap) {
            if (val?.floatData && key.startsWith(prefix)) held.push(key);
        }
        let excess = held.length - CPU_TILE_BUDGET;
        if (excess <= 0) return;

        // Free oldest first (Map preserves insertion order), drawn on the GPU
        // already; keep the LOD parents (z0-3) and the tiles under the drawn
        // window (hover, Raw Data, placement read their heights)
        const drawn = this._drawnTileKeys(prefix);
        for (const key of held) {
            if (excess <= 0) break;
            const z = parseInt(key.slice(prefix.length));
            if (z <= 3 || drawn.has(key) || !this._tileAtlas.has(key)) continue;
            cacheMap.get(key).floatData = null;
            excess--;
        }
    }

    /** @returns {Set<string>} Cache keys of the tiles under the window last drawn (one tile of margin) */
    _drawnTileKeys(prefix) {
        const keys = new Set();
        const z = this._renderedZoom;
        const at = this._renderedOffset;
        if (z == null || !at) return keys;
        const { startX, endX, startY, endY, numTiles } = calculateVisibleTileRange(
            z, at, this.planeSize, this.tileSize);
        for (let y = startY - 1; y <= endY + 1; y++) {
            for (let x = startX - 1; x <= endX + 1; x++) {
                keys.add(`${prefix}${z}/${x}/${y}`);
                keys.add(`${prefix}${z}/${((x % numTiles) + numTiles) % numTiles}/${y}`);
            }
        }
        return keys;
    }

    /**
     * Upsample a sub-region of a parent tile to fill a child tile
     * @param {Object} parentInfo - { floatData, subX, subY, scale }
     * @returns {Float32Array} Upsampled tile data at this.tileSize^2
     * @private
     */
    _upsampleParentTile(parentInfo, outBuffer) {
        const { floatData, subX, subY, scale } = parentInfo;
        const ts = this.tileSize;
        const subSize = ts / scale;
        const startX = subX * subSize;
        const startY = subY * subSize;
        const result = outBuffer || new Float32Array(ts * ts);

        for (let row = 0; row < ts; row++) {
            const srcRow = Math.min(Math.floor(row / scale) + startY, ts - 1);
            for (let col = 0; col < ts; col++) {
                const srcCol = Math.min(Math.floor(col / scale) + startX, ts - 1);
                result[row * ts + col] = floatData[srcRow * ts + srcCol];
            }
        }
        return result;
    }

    /**
     * Sample assembled data to snapshot buffer for rendering
     * @private
     */
    _sampleToSnapshot(renderOffset) {
        const ps = this.planeSize;
        const as = this.currentAssembledSize;
        const snap = this.snapshotRawData;
        const asm = this.currentAssembledData;

        // Use the frozen offset captured at render start when provided,
        // so assembly and sampling use the same coordinate frame even
        // when this.offset mutates across an await boundary.
        const ox = renderOffset ? renderOffset.x : this.offset.x;
        const oy = renderOffset ? renderOffset.y : this.offset.y;
        const mosaicScale = this.metadata ? (this.tileSize * Math.pow(2, this.zoom)) / this.metadata.width : 1;
        const alignX = Math.round(this.alignmentOffset.x * mosaicScale);
        const alignY = Math.round(this.alignmentOffset.y * mosaicScale);
        const sampleOffsetX = Math.round(-ox) - this.assemblyOriginX + alignX;
        const sampleOffsetY = Math.round(-oy) - this.assemblyOriginY + alignY;

        // Pre-compute the valid X column range (constant across all rows)
        const xStart = Math.max(0, -sampleOffsetX); // first valid dst column
        const xEnd = Math.min(ps, as - sampleOffsetX); // one past last valid dst column
        const validWidth = xEnd - xStart;

        for (let i = 0; i < ps; i++) {
            const dstBase = i * ps;
            // Y-flip: texture UV Y=0 is south (bottom of source)
            const srcY = sampleOffsetY + (ps - 1 - i);

            if (srcY < 0 || srcY >= as || validWidth <= 0) {
                // Entire row out of bounds — native memset
                snap.fill(NaN, dstBase, dstBase + ps);
                continue;
            }

            // Left NaN margin
            if (xStart > 0) snap.fill(NaN, dstBase, dstBase + xStart);

            // Bulk copy valid columns — native memcpy (~100× faster than per-element)
            const srcStart = srcY * as + sampleOffsetX + xStart;
            snap.set(asm.subarray(srcStart, srcStart + validWidth), dstBase + xStart);

            // Right NaN margin
            if (xEnd < ps) snap.fill(NaN, dstBase + xEnd, dstBase + ps);
        }
    }

    /**
     * Update displacement texture from snapshot data
     * @private
     */
    _updateDisplacementTexture() {
        if (!this.displacementTexture || this.displacementTexture.image.width !== this.planeSize) {
            if (this.displacementTexture) {
                this.displacementTexture.dispose();
            }

            this.displacementTexture = new THREE.DataTexture(
                this.snapshotRawData,
                this.planeSize,
                this.planeSize,
                THREE.RedFormat,
                THREE.FloatType
            );

            const filter = this.settings.filter === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;

            this.displacementTexture.minFilter = filter;
            this.displacementTexture.magFilter = filter;
            this.displacementTexture.wrapS = THREE.RepeatWrapping;
            this.displacementTexture.wrapT = THREE.ClampToEdgeWrapping;
            this.displacementTexture.needsUpdate = true;

            this.planeMaterial.uniforms.displacementMap.value = this.displacementTexture;
            this.planeMaterial.uniforms.displacementMapSize.value.set(this.planeSize, this.planeSize);
            this.planeMaterial.uniforms.planeSize.value = this.planeSize;

            this.trackDisposable(this.displacementTexture);
        } else {
            this.displacementTexture.image.data = this.snapshotRawData;
            this.displacementTexture.needsUpdate = true;
        }

        // Sync displacement texture to spherical material ONLY if globe has no dedicated texture
        if (this.sphereMaterial && !this._globeDisplacementTexture) {
            this.sphereMaterial.uniforms.displacementMap.value = this.displacementTexture;
        }

        this._updateMaterialUniforms();
    }

    /**
     * Set plane size and recreate geometry
     * @param {number} size - New plane size
     */
    setPlaneSize(size) {
        if (size === this.planeSize) return;

        this.planeSize = size;
        this.snapshotRawData = new Float32Array(size * size);

        // Recreate geometry
        if (this.planeMesh) {
            this.root.remove(this.planeMesh);
            this._disposePlaneGeometry();
        }

        this._createPlaneGeometry();

        this.planeMesh = this._createPlaneMesh();
        this.planeMesh.rotation.x = -Math.PI / 2;
        this.planeMesh.name = 'dem-plane';
        this.addToScene(this.planeMesh);

        // Force re-render
        this.renderTiles();
    }

    /**
     * Modulo operation that handles negative numbers
     * @private
     */
    _mod(n, m) {
        return ((n % m) + m) % m;
    }

    /**
     * Render method (called each frame)
     */
    render(data, options = {}) {
        // Update from dataset if provided
        if (data && data.metadata) {
            this.metadata = data.metadata;
        }

        if (options.zoom !== undefined) {
            this.zoom = options.zoom;
        }

        if (options.offset) {
            this.offset = { ...options.offset };
        }

        if (this.needsUpdate) {
            this.needsUpdate = false;
        }
    }

    /**
     * Update on each frame
     */
    update(deltaTime, elapsedTime) {
        // cameraPosition is provided automatically by Three.js
    }

    /**
     * Get diagnostic info about current coordinate mapping
     * Useful for debugging alignment issues with coastlines
     * @returns {Object} Diagnostic information
     */
    getDiagnostics() {
        if (!this.metadata) {
            return { error: 'No metadata loaded' };
        }

        const origW = this.metadata.width;
        const origH = this.metadata.height;
        const mosaicSize = this.tileSize * Math.pow(2, this.zoom);
        const scale = mosaicSize / origW;
        const scaledH = origH * scale;
        const offsetY = (mosaicSize - scaledH) / 2;

        // Calculate what geographic bounds the texture center represents
        const halfPlane = this.planeSize / 2;

        // Mosaic pixels at plane corners (before Y-flip in sampling)
        const mosaicLeft = Math.round(-this.offset.x);
        const mosaicTop = Math.round(-this.offset.y);
        const mosaicRight = mosaicLeft + this.planeSize - 1;
        const mosaicBottom = mosaicTop + this.planeSize - 1;
        const mosaicCenterX = mosaicLeft + halfPlane;
        const mosaicCenterY = mosaicTop + halfPlane;

        // Convert mosaic pixels to lat/lon
        const mosaicToLatLon = (px, py) => {
            const col = px / scale;
            const row = (py - offsetY) / scale;
            const lon = this.metadata.minX + col * this.metadata.resX;
            const lat = this.metadata.maxY + row * this.metadata.resY;
            return { lat, lon };
        };

        // Geographic bounds of displayed data
        // Note: mosaicTop is actually south after Y-flip in texture
        const geoTopLeft = mosaicToLatLon(mosaicLeft, mosaicTop);
        const geoBottomRight = mosaicToLatLon(mosaicRight, mosaicBottom);
        const geoCenter = mosaicToLatLon(mosaicCenterX, mosaicCenterY);

        // After Y-flip in _sampleToSnapshot:
        // Texture row 0 = assembled row (sampleOffsetY + planeSize - 1) = south
        // Texture row max = assembled row sampleOffsetY = north
        const displayedBounds = {
            west: geoTopLeft.lon,
            east: geoBottomRight.lon,
            // Flip north/south because of the Y-flip in sampling
            north: geoTopLeft.lat, // mosaicTop row = north after sampling flip
            south: geoBottomRight.lat, // mosaicBottom row = south after sampling flip
        };

        return {
            zoom: this.zoom,
            offset: { x: this.offset.x, y: this.offset.y },
            planeSize: this.planeSize,
            mosaicSize,
            scale,
            scaledH,
            offsetY,
            mosaicBounds: {
                left: mosaicLeft,
                right: mosaicRight,
                top: mosaicTop,
                bottom: mosaicBottom,
                centerX: mosaicCenterX,
                centerY: mosaicCenterY,
            },
            displayedGeo: {
                center: geoCenter,
                bounds: displayedBounds,
                lonRange: displayedBounds.east - displayedBounds.west,
                latRange: displayedBounds.north - displayedBounds.south,
            },
            assemblyOrigin: {
                x: this.assemblyOriginX,
                y: this.assemblyOriginY,
            },
            alignmentOffset: { ...this.alignmentOffset },
        };
    }

    /**
     * Dispose of all resources
     */
    dispose() {
        this._disposed = true;

        clearTimeout(this._renderTimer);
        clearTimeout(this._settleTimer);
        clearTimeout(this._postRenderFillTimer);
        clearTimeout(this._ghostRefetchTimer);
        this._ghostRefetchTimer = null;
        this._disposeBake();

        if (this._cacheAutoScaleTimer) {
            clearInterval(this._cacheAutoScaleTimer);
            this._cacheAutoScaleTimer = null;
        }

        // Abort view-level fetch controller
        if (this._fetchAbort) {
            try { this._fetchAbort.abort(); } catch {}
            this._fetchAbort = null;
        }
        // Abort owned lifetime controller — cancels physical HTTP requests
        // independently of per-view aborts.
        if (this._lifetimeAbort) {
            try { this._lifetimeAbort.abort(); } catch {}
            this._lifetimeAbort = null;
        }

        if (this._engine) {
            // The last renderer frees the workers, the cached tiles and the atlas
            this._engine.release(this);
        } else {
            this.workerPool?.dispose();
            this.tileCache.clear();
        }
        this.workerPool = null;
        this._inFlightFetches.clear();
        this._globeQuadtree?.dispose();
        this._globeQuadtree = null;

        if (this.displacementTexture) {
            this.displacementTexture.dispose();
        }

        if (this.gradientTexture) {
            this.gradientTexture.dispose();
        }

        if (this.sphereGeometry) {
            this.sphereGeometry.dispose();
        }
        if (this.sphereMaterial) {
            this.sphereMaterial.dispose();
        }

        this.snapshotRawData = null;
        this.currentAssembledData = null;

        super.dispose();
        log.info('DEMTileRenderer disposed');
    }
}

export default DEMTileRenderer;
