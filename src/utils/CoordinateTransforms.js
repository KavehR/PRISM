/**
 * @module CoordinateTransforms
 * @description PRISM scene frame and coordinate transformation utilities
 *
 * One place for the frame every renderer shares (no app dependency):
 * world Y per metre (Depth-Glue contract), planar stacking offsets, the
 * legacy absolute Y slots, globe radii, the viewport grid, the Earth radius
 * and the depth convention (km below sea level, positive down).
 *
 * Handles conversions between:
 * - Geographic coordinates (lon/lat/depth in degrees/km)
 * - Normalized coordinates (0-1 range for textures/shaders)
 * - Cartesian coordinates (3D world space for Three.js)
 * - Pixel/voxel coordinates (discrete grid indices)
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Geographic: lon [-180, 180], lat [-90, 90], depth [km, positive down]
 *   - Normalized: [0, 1] range for GPU sampling
 *   - Cartesian: 3D vectors for Three.js scene
 *   - Spherical: radius, theta, phi for Earth shell rendering
 *
 * @license MIT
 */

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Earth parameters
 */
export const EARTH_RADIUS_KM = 6371.0;
export const MAX_DEPTH_KM = 2815.5; // Approximate CMB depth
export const INNER_RADIUS = (EARTH_RADIUS_KM - MAX_DEPTH_KM) / EARTH_RADIUS_KM;

/**
 * Depth convention: km below sea level, positive down (sliders, ruler,
 * readouts, depthToTexFrac). UU-P07 reference span: its levels run
 * DEPTH_MIN → DEPTH_MAX; its dataset bounds and the depth clipping sliders
 * stop at DEPTH_BOUNDS_KM.bottom.
 */
export const DEPTH_MIN = 5.0; // Shallowest level (km)
export const DEPTH_MAX = MAX_DEPTH_KM; // Deepest level (km), near the core-mantle boundary
export const DEPTH_BOUNDS_KM = Object.freeze({ top: DEPTH_MIN, bottom: 2815 });

/**
 * Sphere radius constants for spherical rendering mode
 */
export const SPHERE_INNER_RADIUS = INNER_RADIUS;
export const SPHERE_OUTER_RADIUS = 1.0;

/**
 * Standard depth levels (in km, positive values)
 * Used for discrete depth slicing in volumetric data
 */
export const DEPTH_VALUES_KM = Object.freeze([
    5.0, 15.0, 27.5, 52.5, 90.0, 135.0, 185.0, 235.0, 285.0, 335.0, 385.0, 440.0, 500.0, 562.5, 627.5, 710.0, 810.0,
    920.0, 1040.0, 1175.0, 1325.0, 1500.0, 1700.0, 1900.0, 2100.0, 2300.0, 2480.0, 2650.0, 2815.5,
]);

/**
 * Viewport grid: the planar data viewport moves on the UU-P07 0.5° grid,
 * 720 × 360 cells (centres ±179.75° / ±89.75°) × 29 depth levels. Pans and
 * zooms snap to whole cells (0.5° steps) and the smallest viewport is
 * MIN_VIEWPORT_CELLS a side (4° × 4°). Decoupling the viewport from this
 * grid belongs to S4 (K06, one viewport-to-bounds rule).
 */
export const WORLD_SIZE = Object.freeze({ x: 720, y: 360, z: 29 });

/**
 * The grid's edges (Kaveh 2026-11-14, "Strike the frame": they were its cells' centres, ±179.75° / ±89.75°,
 * so its cells were 0.4993° wide and the whole-world view stopped at ±179.75°, its corners labelled 179.50°).
 */
export const DATA_EXTENTS = Object.freeze({
    lonMin: -180,
    lonMax: 180,
    latMin: -90,
    latMax: 90,
});

/**
 * Degrees per pixel at default resolution
 */
export const LON_DEG_PER_PIXEL = 360.0 / 720.0; // 0.5°
export const LAT_DEG_PER_PIXEL = 180.0 / 360.0; // 0.5°

/** Smallest viewport side, in grid cells (8 × 0.5° = 4°). */
export const MIN_VIEWPORT_CELLS = 8;

// ============================================================================
// SCENE FRAME
// ============================================================================

/**
 * Depth-Glue contract (S8 sea-level datum). World Y is altitude in metres
 * times WORLD_Y_PER_METER: Y = 0 at sea level, positive above, negative
 * below. Half the volume box height (VOLUME_SCALE.y) covers
 * SCENE_DEPTH_METERS, so 1 m ≈ 8.33e-8 world units, UU-P07's 2820 km mantle
 * ≈ 0.235 and the Earth radius ≈ 0.531. SCENE_DEPTH_METERS is large enough
 * for any expected dataset (atmosphere headroom + mantle + trench pad) and
 * small enough that UU-P07 keeps a recognisable shape. Every layer that
 * follows the global exaggeration maps metres through this one factor.
 */
export const VOLUME_SCALE = Object.freeze({ x: 1.0, y: 0.5, z: 0.5 });
export const SCENE_DEPTH_METERS = 6_000_000;
export const WORLD_Y_PER_METER = VOLUME_SCALE.y / SCENE_DEPTH_METERS;

/**
 * Signed altitude in metres to world Y (no exaggeration).
 * @param {number} altitudeMetres - > 0 above sea level, 0 at sea level, < 0 below
 * @returns {number} World Y
 */
export function metersToWorldY(altitudeMetres) {
    return (altitudeMetres || 0) * WORLD_Y_PER_METER;
}

/**
 * Globe radius units per metre of altitude (unit sphere = sea level), before
 * exaggeration. The same factor as the plane, as prism-app gives the DEM globe
 * (setBaseRescales), so surfaces on the globe keep the planar proportions.
 */
export const GLOBE_Y_PER_METER = WORLD_Y_PER_METER;

/**
 * Planar stacking offsets, metres above sea level: thin layers sit just
 * above the surface they overlay so they win the depth test without a
 * visible lift.
 */
export const STACK_OFFSET_M = Object.freeze({
    dem: 0.5, // GEBCO
    vgg: 1,
    coast: 1,
    coastHD: 2,
    s111: 2,
    tracking: 3,
});

/**
 * Pre-S8 absolute planar Y slots, stacked on the old volume top (0.25).
 * Spin-off pages still run this frame (their shim sets no
 * WORLD_Y_PER_METER until the one boot, S6); prism-app reaches these only
 * as fallbacks.
 */
export const LEGACY_PLANAR_Y = Object.freeze({
    volumeTop: 0.25,
    coast: 0.251,
    dem: 0.251,
    geotectonicFill: 0.2514,
    geotectonic: 0.2515,
    tracking: 0.252,
    vgg: 0.252,
    s102: 0.253,
    s104: 0.254,
    wms: 0.255,
});

/** The terrain's sea level on the globe: its heights are drawn from this radius (GLOBE_R.dem) */
const GLOBE_SEA_R = 1.005;

/**
 * Globe radii (unit sphere = sea level). What marks a place on the ground lies
 * on the terrain's sea level as on the plane (its STACK_OFFSET_M metres; drawn
 * over the terrain without a depth test, or placed on its ground): a shell
 * above it shifted it off its place in a tilted view (the coastlines' 1.01:
 * ~40 px at 360 km; Kaveh 2026-11-26, "Coastlines only", then "Floating layers
 * first": tracks, surface currents, stations, features). Features and stations
 * start there and are placed on their ground (placement.js). A WMS picture
 * drawn on its own sphere (no terrain under it) stays a shell above the DEM's.
 */
export const GLOBE_R = Object.freeze({
    dem: GLOBE_SEA_R, // GEBCO/VGG globe
    field: GLOBE_SEA_R, // 2-D field surfaces, flush with the DEM globe
    coast: GLOBE_SEA_R + STACK_OFFSET_M.coastHD * GLOBE_Y_PER_METER,
    wms: 1.006,
    wfs: GLOBE_SEA_R,
    sos: GLOBE_SEA_R,
    geotectonic: GLOBE_SEA_R,
    tracking: GLOBE_SEA_R + STACK_OFFSET_M.tracking * GLOBE_Y_PER_METER,
    s111: GLOBE_SEA_R + STACK_OFFSET_M.s111 * GLOBE_Y_PER_METER,
});

/**
 * On the globe the view's centre and corner labels (CornerLabels) stand this far from its centre, at the tip of a
 * leader from the ground: past the relief at the default exaggeration (Everest at 40× rises 0.03 above the terrain's
 * sea level).
 */
export const GLOBE_LABEL_R = 1.05;

const DEG2RAD = Math.PI / 180;

/**
 * Geographic position on a globe of radius r (unit sphere = sea level):
 *   x = r·cos(lat)·sin(lon), y = r·sin(lat), z = r·cos(lat)·cos(lon)
 * (lon 0 faces +z, north is +y). The one JS implementation; the IHO
 * surface shader keeps a commented GLSL twin (uvToSphereDir).
 *
 * @param {number} lonDeg - Longitude in degrees
 * @param {number} latDeg - Latitude in degrees
 * @param {number} r - Radius
 * @param {number[]|Float32Array} [out] - Destination (a new array if omitted)
 * @param {number} [offset=0] - Index of x in `out`
 * @returns {number[]|Float32Array} `out`
 */
export function lonLatToSphere(lonDeg, latDeg, r, out = [0, 0, 0], offset = 0) {
    const lat = latDeg * DEG2RAD;
    const lon = lonDeg * DEG2RAD;
    const cLat = Math.cos(lat);
    out[offset] = r * cLat * Math.sin(lon);
    out[offset + 1] = r * Math.sin(lat);
    out[offset + 2] = r * cLat * Math.cos(lon);
    return out;
}

// ============================================================================
// GEOGRAPHIC ↔ NORMALIZED CONVERSIONS
// ============================================================================

/**
 * Convert longitude to normalized [0, 1] coordinate
 * @param {number} lon - Longitude in degrees [-180, 180]
 * @returns {number} Normalized longitude [0, 1]
 */
export function lonToNormalized(lon) {
    return (lon + 180.0) / 360.0;
}

/**
 * Convert normalized coordinate to longitude
 * @param {number} norm - Normalized longitude [0, 1]
 * @returns {number} Longitude in degrees [-180, 180]
 */
export function normalizedToLon(norm) {
    return norm * 360.0 - 180.0;
}

/**
 * Convert latitude to normalized [0, 1] coordinate
 * Note: 0 = North Pole (90°), 1 = South Pole (-90°)
 * @param {number} lat - Latitude in degrees [-90, 90]
 * @returns {number} Normalized latitude [0, 1]
 */
export function latToNormalized(lat) {
    return (90.0 - lat) / 180.0;
}

/**
 * Convert normalized coordinate to latitude
 * @param {number} norm - Normalized latitude [0, 1]
 * @returns {number} Latitude in degrees [-90, 90]
 */
export function normalizedToLat(norm) {
    return 90.0 - norm * 180.0;
}

/**
 * Convert depth to normalized [0, 1] coordinate
 * @param {number} depthKm - Depth in km, positive down (e.g., 100 km)
 * @returns {number} Normalized depth [0, 1] where 0 = shallowest level, 1 = deepest
 */
export function depthToNormalized(depthKm) {
    return (depthKm - DEPTH_MIN) / (DEPTH_MAX - DEPTH_MIN);
}

/**
 * Convert normalized coordinate to depth
 * @param {number} norm - Normalized depth [0, 1]
 * @returns {number} Depth in km, positive down
 */
export function normalizedToDepth(norm) {
    return DEPTH_MIN + norm * (DEPTH_MAX - DEPTH_MIN);
}

// ============================================================================
// GEOGRAPHIC ↔ GRID INDEX CONVERSIONS
// ============================================================================

/**
 * Convert longitude to grid X index
 * @param {number} lonDeg - Longitude in degrees
 * @param {Object} extents - Data extents {lonMin, lonMax}
 * @param {Object} worldSize - Grid size {x, y, z}
 * @returns {number} Grid X index [0, worldSize.x-1]
 */
export function lonToX(lonDeg, extents = DATA_EXTENTS, worldSize = WORLD_SIZE) {
    const lonRange = extents.lonMax - extents.lonMin;
    const x = Math.floor(((lonDeg - extents.lonMin) / lonRange) * worldSize.x);
    return Math.max(0, Math.min(worldSize.x - 1, x));
}

/**
 * Convert latitude to grid Y index
 * @param {number} latDeg - Latitude in degrees
 * @param {Object} extents - Data extents {latMin, latMax}
 * @param {Object} worldSize - Grid size {x, y, z}
 * @returns {number} Grid Y index [0, worldSize.y-1]
 */
export function latToY(latDeg, extents = DATA_EXTENTS, worldSize = WORLD_SIZE) {
    const latRange = extents.latMax - extents.latMin;
    const y = Math.floor(((extents.latMax - latDeg) / latRange) * worldSize.y);
    return Math.max(0, Math.min(worldSize.y - 1, y));
}

/**
 * Convert grid X index to longitude
 * @param {number} x - Grid X index
 * @param {Object} extents - Data extents {lonMin, lonMax}
 * @param {Object} worldSize - Grid size {x, y, z}
 * @returns {number} Longitude in degrees
 */
export function xToLon(x, extents = DATA_EXTENTS, worldSize = WORLD_SIZE) {
    const lonRange = extents.lonMax - extents.lonMin;
    return extents.lonMin + (x + 0.5) * (lonRange / worldSize.x);
}

/**
 * Convert grid Y index to latitude
 * @param {number} y - Grid Y index
 * @param {Object} extents - Data extents {latMin, latMax}
 * @param {Object} worldSize - Grid size {x, y, z}
 * @returns {number} Latitude in degrees
 */
export function yToLat(y, extents = DATA_EXTENTS, worldSize = WORLD_SIZE) {
    const latRange = extents.latMax - extents.latMin;
    return extents.latMax - (y + 0.5) * (latRange / worldSize.y);
}

// ============================================================================
// VIEWPORT-RELATIVE CONVERSIONS (for planar mode zooming)
// ============================================================================

/**
 * Convert geographic coordinates to viewport-relative normalized coordinates
 * Used when rendering a zoomed subset of the world grid
 *
 * @param {number} lon - Longitude in degrees
 * @param {number} lat - Latitude in degrees
 * @param {Object} sourceRegion - {offsetX, offsetY, sizeX, sizeY}
 * @param {Object} extents - Data extents
 * @param {Object} worldSize - Grid size
 * @returns {Object} {x, y} in viewport-relative normalized coords [0, 1]
 */
export function geoToViewportNormalized(lon, lat, sourceRegion, extents = DATA_EXTENTS, worldSize = WORLD_SIZE) {
    const lonRange = extents.lonMax - extents.lonMin;
    const latRange = extents.latMax - extents.latMin;

    // Convert to world grid coordinates
    const worldX = ((lon - extents.lonMin) / lonRange) * worldSize.x;
    const worldY = ((extents.latMax - lat) / latRange) * worldSize.y;

    // Convert to viewport-relative normalized coordinates
    const normX = (worldX - sourceRegion.offsetX) / sourceRegion.sizeX;
    const normY = (worldY - sourceRegion.offsetY) / sourceRegion.sizeY;

    return { x: normX, y: normY };
}

/**
 * Convert longitude to viewport-normalized X coordinate
 * @param {number} lon - Longitude in degrees
 * @param {Object} sourceRegion - {offsetX, sizeX}
 * @param {Object} extents - Data extents
 * @param {Object} worldSize - Grid size
 * @returns {number} Viewport-normalized X [0, 1]
 */
export function lonToViewportNormalized(lon, sourceRegion, extents = DATA_EXTENTS, worldSize = WORLD_SIZE) {
    const viewportLonMin = xToLon(sourceRegion.offsetX, extents, worldSize);
    const viewportLonMax = xToLon(sourceRegion.offsetX + sourceRegion.sizeX - 1, extents, worldSize);
    return (lon - viewportLonMin) / (viewportLonMax - viewportLonMin);
}

/**
 * Convert latitude to viewport-normalized Y coordinate
 * @param {number} lat - Latitude in degrees
 * @param {Object} sourceRegion - {offsetY, sizeY}
 * @param {Object} extents - Data extents
 * @param {Object} worldSize - Grid size
 * @returns {number} Viewport-normalized Y [0, 1]
 */
export function latToViewportNormalized(lat, sourceRegion, extents = DATA_EXTENTS, worldSize = WORLD_SIZE) {
    const viewportLatMax = yToLat(sourceRegion.offsetY, extents, worldSize);
    const viewportLatMin = yToLat(sourceRegion.offsetY + sourceRegion.sizeY - 1, extents, worldSize);
    // In texture space: 0 = top (max lat), 1 = bottom (min lat)
    return (viewportLatMax - lat) / (viewportLatMax - viewportLatMin);
}

// ============================================================================
// SPHERICAL ↔ CARTESIAN CONVERSIONS
// ============================================================================

/**
 * Convert spherical coordinates (lon, lat, depth) to Cartesian (x, y, z)
 * For Three.js rendering in spherical mode
 *
 * @param {number} lon - Longitude in degrees [-180, 180]
 * @param {number} lat - Latitude in degrees [-90, 90]
 * @param {number} depth - Depth in km, positive down
 * @returns {Object} {x, y, z} in normalized Cartesian coordinates
 */
export function sphericalToCartesian(lon, lat, depth) {
    // Radius at that depth (unit sphere = sea level)
    const [x, y, z] = lonLatToSphere(lon, lat, SPHERE_OUTER_RADIUS - depth / EARTH_RADIUS_KM);
    return { x, y, z };
}

/**
 * Convert Cartesian (x, y, z) to spherical coordinates (lon, lat, depth)
 *
 * @param {number} x - X coordinate
 * @param {number} y - Y coordinate
 * @param {number} z - Z coordinate
 * @returns {Object} {lon, lat, depth} in degrees and km (positive down)
 */
export function cartesianToSpherical(x, y, z) {
    const r = Math.sqrt(x * x + y * y + z * z);
    const lon = (Math.atan2(x, z) * 180) / Math.PI;
    const lat = (Math.asin(y / r) * 180) / Math.PI;

    // Depth below the unit sphere (sea level)
    const depth = (SPHERE_OUTER_RADIUS - r) * EARTH_RADIUS_KM;

    return { lon, lat, depth };
}

// ============================================================================
// DATA VALUE CONVERSIONS
// ============================================================================

/**
 * Convert temperature anomaly to normalized [0, 1] for shader
 * @param {number} tempK - Temperature anomaly in Kelvin [-400, +400]
 * @returns {number} Normalized temperature [0, 1]
 */
export function tempAnomalyToNormalized(tempK) {
    return (tempK + 400.0) / 800.0;
}

/**
 * Convert normalized temperature to Kelvin anomaly
 * @param {number} norm - Normalized temperature [0, 1]
 * @returns {number} Temperature anomaly in Kelvin [-400, +400]
 */
export function normalizedToTempAnomaly(norm) {
    return norm * 800.0 - 400.0;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Calculate great circle distance between two points on Earth
 * Uses Haversine formula
 *
 * @param {number} lon1 - Longitude of point 1 (degrees)
 * @param {number} lat1 - Latitude of point 1 (degrees)
 * @param {number} lon2 - Longitude of point 2 (degrees)
 * @param {number} lat2 - Latitude of point 2 (degrees)
 * @returns {number} Distance in kilometers
 */
export function haversineDistance(lon1, lat1, lon2, lat2) {
    const R = EARTH_RADIUS_KM;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;

    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

/**
 * Clamp a value between min and max
 * @param {number} value - Value to clamp
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value
 * @returns {number} Clamped value
 */
export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/**
 * Linear interpolation between two values
 * @param {number} a - Start value
 * @param {number} b - End value
 * @param {number} t - Interpolation factor [0, 1]
 * @returns {number} Interpolated value
 */
export function lerp(a, b, t) {
    return a + (b - a) * t;
}

/**
 * Inverse linear interpolation - find t for a value between a and b
 * @param {number} a - Start value
 * @param {number} b - End value
 * @param {number} value - Value to find t for
 * @returns {number} Interpolation factor t [0, 1]
 */
export function inverseLerp(a, b, value) {
    return (value - a) / (b - a);
}

// ============================================================================
// TILED DEM COORDINATE CONVERSIONS
// ============================================================================

/**
 * Convert lat/lon to scene coordinates for tiled DEM display
 * Matches the yelkouan_tracking.html birdLatLonToScene function
 *
 * @param {number} lat - Latitude in degrees
 * @param {number} lon - Longitude in degrees
 * @param {number} altitude - Altitude in meters (optional, for Z offset)
 * @param {Object} metadata - DEM metadata { width, height, minX, maxX, minY, maxY, resX, resY }
 * @param {number} zoom - Current zoom level
 * @param {Object} offset - Current pan offset { x, y }
 * @param {number} planeSize - Size of the rendering plane
 * @param {number} [tileSize=256] - Size of each tile
 * @param {number} [rescaleY=1] - Vertical exaggeration factor
 * @returns {Object} { x, y, z } in scene coordinates
 */
export function latLonToTiledScene(
    lat,
    lon,
    altitude,
    metadata,
    zoom,
    offset,
    planeSize,
    tileSize = 256,
    rescaleY = 1
) {
    const origW = metadata.width;
    const origH = metadata.height;
    const mosaicSize = tileSize * Math.pow(2, zoom);

    // Scale factor for current zoom
    const scale = mosaicSize / origW;
    const scaledH = origH * scale;
    const offsetY = (mosaicSize - scaledH) / 2;

    // Convert lat/lon to dataset-space indices
    let col = (lon - metadata.minX) / metadata.resX;
    let row = (lat - metadata.maxY) / metadata.resY;

    // Wrap indices
    col = ((col % origW) + origW) % origW;
    row = ((row % origH) + origH) % origH;

    // Convert to mosaic pixel coordinates
    const pixelX = col * scale;
    const pixelY = row * scale + offsetY;

    // Apply pan offset and center on plane
    const halfPlane = planeSize / 2;
    const x = pixelX + offset.x - halfPlane;
    const z = pixelY + offset.y - halfPlane;

    // Altitude to Y with rescaling
    const y = (altitude / 1000) * rescaleY;

    return { x, y, z };
}

/**
 * Convert scene coordinates back to lat/lon for tiled DEM
 *
 * @param {number} x - Scene X coordinate
 * @param {number} z - Scene Z coordinate
 * @param {Object} metadata - DEM metadata
 * @param {number} zoom - Current zoom level
 * @param {Object} offset - Current pan offset { x, y }
 * @param {number} planeSize - Size of the rendering plane
 * @param {number} [tileSize=256] - Size of each tile
 * @returns {Object} { lat, lon }
 */
export function tiledSceneToLatLon(x, z, metadata, zoom, offset, planeSize, tileSize = 256) {
    const origW = metadata.width;
    const origH = metadata.height;
    const mosaicSize = tileSize * Math.pow(2, zoom);

    const scale = mosaicSize / origW;
    const scaledH = origH * scale;
    const offsetY = (mosaicSize - scaledH) / 2;

    const halfPlane = planeSize / 2;

    // Reverse the scene transformation
    const pixelX = x - offset.x + halfPlane;
    const pixelY = z - offset.y + halfPlane;

    // Wrap horizontally across full mosaic
    const wrappedX = ((pixelX % mosaicSize) + mosaicSize) % mosaicSize;

    // Wrap vertically within data band
    const wrappedY = ((((pixelY - offsetY) % scaledH) + scaledH) % scaledH) + offsetY;

    // Convert to dataset-space indices
    let col = wrappedX / scale;
    let row = (wrappedY - offsetY) / scale;

    // Wrap into dataset bounds
    col = ((col % origW) + origW) % origW;
    row = ((row % origH) + origH) % origH;

    // Convert to lat/lon
    const lon = metadata.minX + col * metadata.resX;
    const lat = metadata.maxY + row * metadata.resY;

    return { lat, lon };
}

/**
 * Convert lat/lon to mosaic pixel coordinates for tile lookup
 *
 * @param {number} lat - Latitude in degrees
 * @param {number} lon - Longitude in degrees
 * @param {Object} metadata - DEM metadata
 * @param {number} zoom - Current zoom level
 * @param {number} [tileSize=256] - Size of each tile
 * @returns {Object} { pixelX, pixelY }
 */
export function latLonToMosaicPixel(lat, lon, metadata, zoom, tileSize = 256) {
    const origW = metadata.width;
    const origH = metadata.height;
    const mosaicSize = tileSize * Math.pow(2, zoom);

    const scale = mosaicSize / origW;
    const scaledH = origH * scale;
    const offsetY = (mosaicSize - scaledH) / 2;

    // Raw dataset-space indices
    let col = (lon - metadata.minX) / metadata.resX;
    let row = (lat - metadata.maxY) / metadata.resY;

    // Wrap indices
    col = ((col % origW) + origW) % origW;
    row = ((row % origH) + origH) % origH;

    const pixelX = col * scale;
    const pixelY = row * scale + offsetY;

    return { pixelX, pixelY };
}

/**
 * Convert mosaic pixel coordinates to lat/lon
 *
 * @param {number} pixelX - Mosaic X pixel
 * @param {number} pixelY - Mosaic Y pixel
 * @param {Object} metadata - DEM metadata
 * @param {number} zoom - Current zoom level
 * @param {number} [tileSize=256] - Size of each tile
 * @returns {Object} { lat, lon }
 */
export function mosaicPixelToLatLon(pixelX, pixelY, metadata, zoom, tileSize = 256) {
    const origW = metadata.width;
    const origH = metadata.height;
    const mosaicSize = tileSize * Math.pow(2, zoom);

    const scale = mosaicSize / origW;
    const scaledH = origH * scale;
    const offsetY = (mosaicSize - scaledH) / 2;

    // Wrap horizontally
    const wrappedX = ((pixelX % mosaicSize) + mosaicSize) % mosaicSize;

    // Wrap vertically within data band
    const wrappedY = ((((pixelY - offsetY) % scaledH) + scaledH) % scaledH) + offsetY;

    // Dataset-space indices
    let col = wrappedX / scale;
    let row = (wrappedY - offsetY) / scale;

    // Wrap
    col = ((col % origW) + origW) % origW;
    row = ((row % origH) + origH) % origH;

    const lon = metadata.minX + col * metadata.resX;
    const lat = metadata.maxY + row * metadata.resY;

    return { lat, lon };
}

/**
 * Calculate visible tile range for given view parameters
 *
 * @param {number} zoom - Current zoom level
 * @param {Object} offset - Pan offset { x, y }
 * @param {number} planeSize - Size of rendering plane
 * @param {number} [tileSize=256] - Tile size
 * @returns {Object} { startX, endX, startY, endY, numTiles }
 */
export function calculateVisibleTileRange(zoom, offset, planeSize, tileSize = 256) {
    const numTiles = Math.pow(2, zoom);
    const startX = Math.floor(-offset.x / tileSize);
    const startY = Math.floor(-offset.y / tileSize);
    // Last visible pixel is (planeSize - offset - 1); floor gives the tile index
    // that contains it.  The old ceil() formula produced an extra boundary tile
    // when planeSize was exactly divisible by tileSize (e.g. 4096/256 = 16 → tile
    // index 16 wraps to tile 0, a harmless duplicate in the CPU path but pushes
    // the atlas path past its 256-slot uniform limit at zoom ≥ 4).
    const endX = Math.floor((planeSize - offset.x - 1) / tileSize);
    const endY = Math.floor((planeSize - offset.y - 1) / tileSize);

    return { startX, endX, startY, endY, numTiles };
}

/**
 * Calculate tile bounds with metadata validation
 *
 * @param {Object} metadata - DEM metadata
 * @param {number} zoom - Current zoom level
 * @param {number} maxZoom - Maximum zoom level
 * @param {number} [tileSize=256] - Tile size
 * @returns {Object} { validTxMin, validTxMax, validTyMin, validTyMax, dataExists }
 */
export function calculateValidTileBounds(metadata, zoom, maxZoom, tileSize = 256) {
    if (!metadata || !metadata.width || !metadata.height) {
        return { validTxMin: 0, validTxMax: 0, validTyMin: 0, validTyMax: 0, dataExists: false };
    }

    if (zoom > maxZoom) {
        return { validTxMin: 0, validTxMax: 0, validTyMin: 0, validTyMax: 0, dataExists: false };
    }

    const origW = metadata.width;
    const origH = metadata.height;
    const n = Math.pow(2, zoom);
    const mosaicSize = tileSize * n;

    const scale =
        zoom < maxZoom
            ? Math.min(1.0, mosaicSize / origW, mosaicSize / origH)
            : Math.min(mosaicSize / origW, mosaicSize / origH);

    const sw = origW * scale;
    const sh = origH * scale;
    const offX = (mosaicSize - sw) / 2;
    const offY = (mosaicSize - sh) / 2;

    const validTxMin = Math.max(0, Math.floor(offX / tileSize));
    const validTxMax = Math.min(n - 1, Math.floor((offX + sw - 1) / tileSize));
    const validTyMin = Math.max(0, Math.floor(offY / tileSize));
    const validTyMax = Math.min(n - 1, Math.floor((offY + sh - 1) / tileSize));

    const dataExists = validTxMin <= validTxMax && validTyMin <= validTyMax;

    return { validTxMin, validTxMax, validTyMin, validTyMax, dataExists };
}

// ============================================================================
// EXAMPLE USAGE
// ============================================================================

/*
// Convert London (0°, 51.5°) at 100km depth to various coordinate systems
const lon = 0;
const lat = 51.5;
const depth = 100;

// To normalized coordinates (for GPU sampling)
const normLon = lonToNormalized(lon);       // 0.5
const normLat = latToNormalized(lat);       // 0.214
const normDepth = depthToNormalized(depth); // 0.034

// To grid indices
const x = lonToX(lon);   // 360
const y = latToY(lat);   // 77

// To Cartesian coordinates (for Three.js)
const cart = sphericalToCartesian(lon, lat, depth);
console.log(cart); // {x: 0, y: 0.77, z: 0.61}

// Calculate distance to Paris (2.35°, 48.86°)
const dist = haversineDistance(0, 51.5, 2.35, 48.86);
console.log(dist); // ~343 km
*/
