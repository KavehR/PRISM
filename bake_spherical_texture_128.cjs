/**
 * Pre-bake spherical 3D texture from planar lat/lon/depth data (128³ version)
 *
 * Run with: node bake_spherical_texture_128.cjs
 *
 * Output: data/texture_spherical_128.bin
 */

const fs = require('fs');
const path = require('path');

// Configuration
const RESOLUTION = 128; // 128³ cube
const INNER_RADIUS = 0.54;
const OUTER_RADIUS = 1.0;

const DATA_EXTENTS = {
    lonMin: -180, lonMax: 180,
    latMin: -90, latMax: 90,
    depthMin: 0, depthMax: 2900
};

const WORLD_SIZE = { x: 720, y: 360, z: 29 };

console.log('='.repeat(60));
console.log('Spherical 3D Texture Baker (128³)');
console.log('='.repeat(60));
console.log(`Output resolution: ${RESOLUTION}³ = ${Math.pow(RESOLUTION, 3).toLocaleString()} voxels`);

// Load planar world data
console.log('Loading sat_world.bin...');
const binPath = path.join(__dirname, 'data', 'sat_world.bin');
const binData = fs.readFileSync(binPath);
const dataView = new DataView(binData.buffer, binData.byteOffset, binData.byteLength);
const dataCount = dataView.getUint32(0, true);
const worldData = new Float32Array(binData.buffer, binData.byteOffset + 4, dataCount);
console.log(`Loaded ${worldData.length.toLocaleString()} values`);

function samplePlanar(lon, lat, depth) {
    const lonRange = DATA_EXTENTS.lonMax - DATA_EXTENTS.lonMin;
    const latRange = DATA_EXTENTS.latMax - DATA_EXTENTS.latMin;
    const depthRange = DATA_EXTENTS.depthMax - DATA_EXTENTS.depthMin;

    let u = ((lon - DATA_EXTENTS.lonMin) / lonRange) * WORLD_SIZE.x;
    let v = ((DATA_EXTENTS.latMax - lat) / latRange) * WORLD_SIZE.y;
    let w = (depth / depthRange) * (WORLD_SIZE.z - 1);

    while (u < 0) u += WORLD_SIZE.x;
    while (u >= WORLD_SIZE.x) u -= WORLD_SIZE.x;
    v = Math.max(0, Math.min(WORLD_SIZE.y - 1, v));
    w = Math.max(0, Math.min(WORLD_SIZE.z - 1, w));

    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const z0 = Math.floor(w);
    const x1 = (x0 + 1) % WORLD_SIZE.x;
    const y1 = Math.min(y0 + 1, WORLD_SIZE.y - 1);
    const z1 = Math.min(z0 + 1, WORLD_SIZE.z - 1);

    const fx = u - x0;
    const fy = v - y0;
    const fz = w - z0;

    const idx = (z, y, x) => z * (WORLD_SIZE.x * WORLD_SIZE.y) + y * WORLD_SIZE.x + x;

    const c000 = worldData[idx(z0, y0, x0)];
    const c100 = worldData[idx(z0, y0, x1)];
    const c010 = worldData[idx(z0, y1, x0)];
    const c110 = worldData[idx(z0, y1, x1)];
    const c001 = worldData[idx(z1, y0, x0)];
    const c101 = worldData[idx(z1, y0, x1)];
    const c011 = worldData[idx(z1, y1, x0)];
    const c111 = worldData[idx(z1, y1, x1)];

    const c00 = c000 * (1 - fx) + c100 * fx;
    const c10 = c010 * (1 - fx) + c110 * fx;
    const c01 = c001 * (1 - fx) + c101 * fx;
    const c11 = c011 * (1 - fx) + c111 * fx;

    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;

    return c0 * (1 - fz) + c1 * fz;
}

function cartesianToSpherical(x, y, z) {
    const r = Math.sqrt(x * x + y * y + z * z);
    if (r < 0.0001) return { r: 0, lat: 0, lon: 0 };
    const lat = Math.asin(y / r) * (180 / Math.PI);
    const lon = Math.atan2(x, z) * (180 / Math.PI);
    return { r, lat, lon };
}

function radiusToDepth(r) {
    const t = (OUTER_RADIUS - r) / (OUTER_RADIUS - INNER_RADIUS);
    return t * DATA_EXTENTS.depthMax;
}

console.log('Baking spherical texture...');
const startTime = Date.now();

const totalVoxels = RESOLUTION * RESOLUTION * RESOLUTION;
const sphericalData = new Float32Array(totalVoxels);

for (let iz = 0; iz < RESOLUTION; iz++) {
    if (iz % 16 === 0) {
        process.stdout.write(`\r  Progress: ${((iz / RESOLUTION) * 100).toFixed(0)}%`);
    }

    for (let iy = 0; iy < RESOLUTION; iy++) {
        for (let ix = 0; ix < RESOLUTION; ix++) {
            const x = (ix / (RESOLUTION - 1)) * 2 - 1;
            const y = (iy / (RESOLUTION - 1)) * 2 - 1;
            const z = (iz / (RESOLUTION - 1)) * 2 - 1;

            const { r, lat, lon } = cartesianToSpherical(x, y, z);
            const outIdx = iz * (RESOLUTION * RESOLUTION) + iy * RESOLUTION + ix;

            if (r >= INNER_RADIUS && r <= OUTER_RADIUS) {
                const depth = radiusToDepth(r);
                sphericalData[outIdx] = samplePlanar(lon, lat, depth);
            } else {
                sphericalData[outIdx] = 0.5;
            }
        }
    }
}

console.log(`\r  Progress: 100%`);
console.log(`  Completed in ${((Date.now() - startTime) / 1000).toFixed(1)}s`);

// Write binary file
const outPath = path.join(__dirname, 'data', 'texture_spherical_128.bin');
const header = Buffer.alloc(12);
header.writeUInt32LE(RESOLUTION, 0);
header.writeFloatLE(INNER_RADIUS, 4);
header.writeFloatLE(OUTER_RADIUS, 8);

const dataBuffer = Buffer.from(sphericalData.buffer);
fs.writeFileSync(outPath, Buffer.concat([header, dataBuffer]));

const stats = fs.statSync(outPath);
console.log(`\nOutput: ${outPath}`);
console.log(`Size: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);
console.log('Done!');
