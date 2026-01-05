/**
 * @module CoordinateTransforms
 * @description Coordinate transformation utilities for geographic, normalized, and cartesian systems
 *
 * Handles conversions between:
 * - Geographic coordinates (lon/lat/depth in degrees/km)
 * - Normalized coordinates (0-1 range for textures/shaders)
 * - Cartesian coordinates (3D world space for Three.js)
 * - Pixel/voxel coordinates (discrete grid indices)
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Geographic: lon [-180, 180], lat [-90, 90], depth [negative km]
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
 * Depth range constants (in km, negative values below surface)
 */
export const DEPTH_MIN = -5.0;    // Shallowest depth (km)
export const DEPTH_MAX = -2815.5; // Deepest depth (km) - near core-mantle boundary

/**
 * Sphere radius constants for spherical rendering mode
 */
export const SPHERE_INNER_RADIUS = INNER_RADIUS;
export const SPHERE_OUTER_RADIUS = 1.0;

/**
 * Standard depth levels (in km, positive values)
 * Used for discrete depth slicing in volumetric data
 */
export const DEPTH_VALUES_KM = [
    5.00, 15.00, 27.50, 52.50, 90.00, 135.00, 185.00, 235.00, 285.00, 335.00,
    385.00, 440.00, 500.00, 562.50, 627.50, 710.00, 810.00, 920.00, 1040.00, 1175.00,
    1325.00, 1500.00, 1700.00, 1900.00, 2100.00, 2300.00, 2480.00, 2650.00, 2815.50
];

/**
 * Default world grid size (lon × lat × depth)
 * Based on typical seismic tomography resolution
 */
export const WORLD_SIZE = { x: 720, y: 360, z: 29 };

/**
 * Default data extents (geographic bounds)
 */
export const DATA_EXTENTS = {
    lonMin: -179.75,
    lonMax: 179.75,
    latMin: -89.75,
    latMax: 89.75
};

/**
 * Degrees per pixel at default resolution
 */
export const LON_DEG_PER_PIXEL = 360.0 / 720.0; // 0.5°
export const LAT_DEG_PER_PIXEL = 180.0 / 360.0; // 0.5°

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
 * @param {number} depthKm - Depth in km (negative, e.g., -100 km)
 * @returns {number} Normalized depth [0, 1] where 0 = surface, 1 = bottom
 */
export function depthToNormalized(depthKm) {
    return (depthKm - DEPTH_MIN) / (DEPTH_MAX - DEPTH_MIN);
}

/**
 * Convert normalized coordinate to depth
 * @param {number} norm - Normalized depth [0, 1]
 * @returns {number} Depth in km (negative)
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
 * @param {number} depth - Depth in km (negative)
 * @returns {Object} {x, y, z} in normalized Cartesian coordinates
 */
export function sphericalToCartesian(lon, lat, depth) {
    const lonRad = (lon * Math.PI) / 180;
    const latRad = (lat * Math.PI) / 180;

    // Calculate radius based on depth
    const r = SPHERE_OUTER_RADIUS + (depth / DEPTH_MIN) * (SPHERE_INNER_RADIUS - SPHERE_OUTER_RADIUS);

    const x = r * Math.cos(latRad) * Math.sin(lonRad);
    const y = r * Math.sin(latRad);
    const z = r * Math.cos(latRad) * Math.cos(lonRad);

    return { x, y, z };
}

/**
 * Convert Cartesian (x, y, z) to spherical coordinates (lon, lat, depth)
 *
 * @param {number} x - X coordinate
 * @param {number} y - Y coordinate
 * @param {number} z - Z coordinate
 * @returns {Object} {lon, lat, depth} in degrees and km
 */
export function cartesianToSpherical(x, y, z) {
    const r = Math.sqrt(x * x + y * y + z * z);
    const lon = (Math.atan2(x, z) * 180) / Math.PI;
    const lat = (Math.asin(y / r) * 180) / Math.PI;

    // Calculate depth from radius
    const depthNorm = (r - SPHERE_INNER_RADIUS) / (SPHERE_OUTER_RADIUS - SPHERE_INNER_RADIUS);
    const depth = DEPTH_MIN * (1 - depthNorm);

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
        Math.cos((lat1 * Math.PI) / 180) *
            Math.cos((lat2 * Math.PI) / 180) *
            Math.sin(dLon / 2) *
            Math.sin(dLon / 2);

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
// EXAMPLE USAGE
// ============================================================================

/*
// Convert London (0°, 51.5°) at 100km depth to various coordinate systems
const lon = 0;
const lat = 51.5;
const depth = -100;

// To normalized coordinates (for GPU sampling)
const normLon = lonToNormalized(lon);       // 0.5
const normLat = latToNormalized(lat);       // 0.214
const normDepth = depthToNormalized(depth); // 0.034

// To grid indices
const x = lonToX(lon);   // 360
const y = latToY(lat);   // 77

// To Cartesian coordinates (for Three.js)
const cart = sphericalToCartesian(lon, lat, depth);
console.log(cart); // {x: 0, y: 0.78, z: 0.62}

// Calculate distance to Paris (2.35°, 48.86°)
const dist = haversineDistance(0, 51.5, 2.35, 48.86);
console.log(dist); // ~343 km
*/
