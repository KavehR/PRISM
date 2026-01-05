/**
 * Pre-bake spherical 3D texture from planar lat/lon/depth data
 *
 * This script converts the planar equirectangular data (720×360×29) into
 * a true spherical 3D texture (256³) where coordinates are in (r, θ, φ) space.
 *
 * The resulting texture can be sampled directly with Cartesian (x,y,z) coordinates
 * without expensive coordinate transforms in the shader.
 *
 * Run with: node bake_spherical_texture.cjs
 *
 * Output: data/texture_spherical_256.bin
 */

const fs = require('fs');
const path = require('path');

// Configuration
const RESOLUTION = 256; // 256³ cube
const INNER_RADIUS = 0.54; // Matches shader's inner radius
const OUTER_RADIUS = 1.0;  // Surface of Earth

// Data extents (must match the HTML file)
const DATA_EXTENTS = {
    lonMin: -180, lonMax: 180,
    latMin: -90, latMax: 90,
    depthMin: 0, depthMax: 2900  // km
};

const WORLD_SIZE = { x: 720, y: 360, z: 29 };

console.log('='.repeat(60));
console.log('Spherical 3D Texture Baker');
console.log('='.repeat(60));
console.log(`Output resolution: ${RESOLUTION}³ = ${Math.pow(RESOLUTION, 3).toLocaleString()} voxels`);
console.log(`Radius range: ${INNER_RADIUS} to ${OUTER_RADIUS}`);
console.log('');

// Load planar world data
console.log('Loading sat_world.bin...');
const binPath = path.join(__dirname, 'data', 'sat_world.bin');
const binData = fs.readFileSync(binPath);
const dataView = new DataView(binData.buffer, binData.byteOffset, binData.byteLength);
const dataCount = dataView.getUint32(0, true);
const worldData = new Float32Array(binData.buffer, binData.byteOffset + 4, dataCount);
console.log(`Loaded ${worldData.length.toLocaleString()} values`);

// Helper: sample the planar texture with trilinear interpolation
function samplePlanar(lon, lat, depth) {
    // Normalize coordinates to texture space [0, 1]
    const lonRange = DATA_EXTENTS.lonMax - DATA_EXTENTS.lonMin;
    const latRange = DATA_EXTENTS.latMax - DATA_EXTENTS.latMin;
    const depthRange = DATA_EXTENTS.depthMax - DATA_EXTENTS.depthMin;

    // Lon: -180 to 180 -> 0 to 720
    let u = ((lon - DATA_EXTENTS.lonMin) / lonRange) * WORLD_SIZE.x;
    // Lat: 90 to -90 -> 0 to 360 (note: flipped, north is at top)
    let v = ((DATA_EXTENTS.latMax - lat) / latRange) * WORLD_SIZE.y;
    // Depth: 0 to 2900 -> 0 to 29
    let w = (depth / depthRange) * (WORLD_SIZE.z - 1);

    // Wrap longitude
    while (u < 0) u += WORLD_SIZE.x;
    while (u >= WORLD_SIZE.x) u -= WORLD_SIZE.x;

    // Clamp latitude and depth
    v = Math.max(0, Math.min(WORLD_SIZE.y - 1, v));
    w = Math.max(0, Math.min(WORLD_SIZE.z - 1, w));

    // Trilinear interpolation
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const z0 = Math.floor(w);
    const x1 = (x0 + 1) % WORLD_SIZE.x; // Wrap for longitude
    const y1 = Math.min(y0 + 1, WORLD_SIZE.y - 1);
    const z1 = Math.min(z0 + 1, WORLD_SIZE.z - 1);

    const fx = u - x0;
    const fy = v - y0;
    const fz = w - z0;

    // Sample 8 corners
    const idx = (z, y, x) => z * (WORLD_SIZE.x * WORLD_SIZE.y) + y * WORLD_SIZE.x + x;

    const c000 = worldData[idx(z0, y0, x0)];
    const c100 = worldData[idx(z0, y0, x1)];
    const c010 = worldData[idx(z0, y1, x0)];
    const c110 = worldData[idx(z0, y1, x1)];
    const c001 = worldData[idx(z1, y0, x0)];
    const c101 = worldData[idx(z1, y0, x1)];
    const c011 = worldData[idx(z1, y1, x0)];
    const c111 = worldData[idx(z1, y1, x1)];

    // Interpolate
    const c00 = c000 * (1 - fx) + c100 * fx;
    const c10 = c010 * (1 - fx) + c110 * fx;
    const c01 = c001 * (1 - fx) + c101 * fx;
    const c11 = c011 * (1 - fx) + c111 * fx;

    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;

    return c0 * (1 - fz) + c1 * fz;
}

// Helper: convert Cartesian to spherical coordinates
function cartesianToSpherical(x, y, z) {
    const r = Math.sqrt(x * x + y * y + z * z);
    if (r < 0.0001) return { r: 0, lat: 0, lon: 0 };

    const lat = Math.asin(y / r) * (180 / Math.PI); // -90 to 90
    const lon = Math.atan2(x, z) * (180 / Math.PI); // -180 to 180

    return { r, lat, lon };
}

// Helper: convert radius to depth in km
function radiusToDepth(r) {
    // r = 1.0 is surface (depth 0), r = INNER_RADIUS is max depth
    const t = (OUTER_RADIUS - r) / (OUTER_RADIUS - INNER_RADIUS);
    return t * DATA_EXTENTS.depthMax;
}

// Create the spherical 3D texture
console.log('');
console.log('Baking spherical texture...');
const startTime = Date.now();

const totalVoxels = RESOLUTION * RESOLUTION * RESOLUTION;
const sphericalData = new Float32Array(totalVoxels);

let validVoxels = 0;
let outsideVoxels = 0;

for (let iz = 0; iz < RESOLUTION; iz++) {
    // Progress
    if (iz % 32 === 0) {
        const pct = ((iz / RESOLUTION) * 100).toFixed(0);
        process.stdout.write(`\r  Progress: ${pct}%`);
    }

    for (let iy = 0; iy < RESOLUTION; iy++) {
        for (let ix = 0; ix < RESOLUTION; ix++) {
            // Map voxel coordinates to [-1, 1] cube
            const x = (ix / (RESOLUTION - 1)) * 2 - 1;
            const y = (iy / (RESOLUTION - 1)) * 2 - 1;
            const z = (iz / (RESOLUTION - 1)) * 2 - 1;

            // Convert to spherical coordinates
            const { r, lat, lon } = cartesianToSpherical(x, y, z);

            // Calculate output index
            const outIdx = iz * (RESOLUTION * RESOLUTION) + iy * RESOLUTION + ix;

            // Check if within the shell (between inner and outer radius)
            if (r >= INNER_RADIUS && r <= OUTER_RADIUS) {
                const depth = radiusToDepth(r);
                const value = samplePlanar(lon, lat, depth);
                sphericalData[outIdx] = value;
                validVoxels++;
            } else {
                // Outside the shell - use neutral value
                sphericalData[outIdx] = 0.5;
                outsideVoxels++;
            }
        }
    }
}

console.log(`\r  Progress: 100%`);
const bakeTime = Date.now() - startTime;
console.log(`  Completed in ${(bakeTime / 1000).toFixed(1)}s`);
console.log(`  Valid voxels (in shell): ${validVoxels.toLocaleString()}`);
console.log(`  Outside voxels: ${outsideVoxels.toLocaleString()}`);

// Write binary file
console.log('');
console.log('Writing texture_spherical_256.bin...');
const outPath = path.join(__dirname, 'data', 'texture_spherical_256.bin');

// Header: resolution (4 bytes), inner radius (4 bytes), outer radius (4 bytes)
const headerSize = 12;
const header = Buffer.alloc(headerSize);
header.writeUInt32LE(RESOLUTION, 0);
header.writeFloatLE(INNER_RADIUS, 4);
header.writeFloatLE(OUTER_RADIUS, 8);

const dataBuffer = Buffer.from(sphericalData.buffer);
const outputBuffer = Buffer.concat([header, dataBuffer]);

fs.writeFileSync(outPath, outputBuffer);

const stats = fs.statSync(outPath);
console.log(`  Output: ${outPath}`);
console.log(`  Size: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);

console.log('');
console.log('='.repeat(60));
console.log('Done! The spherical texture is ready for use.');
console.log('='.repeat(60));
