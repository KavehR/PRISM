/**
 * Pre-bake spherical coastline vertices to binary format
 *
 * This script converts coastlines.json (lat/lon coordinates) into
 * pre-computed 3D vertex positions for the spherical projection.
 *
 * Run with: node bake_spherical_coastlines.cjs
 *
 * Output:
 *   - data/coastlines_spherical.bin (binary Float32Array - fast to load)
 *   - data/coastlines_spherical.json (JSON fallback)
 */

const fs = require('fs');
const path = require('path');

const SURFACE_RADIUS = 1.01;
const DEG_TO_RAD = Math.PI / 180;

console.log('Loading coastlines.json...');
const coastlinesPath = path.join(__dirname, 'data', 'coastlines.json');
const coastlinesData = JSON.parse(fs.readFileSync(coastlinesPath, 'utf8'));
console.log(`Loaded ${coastlinesData.length} coastline features`);

// First pass: count total vertices needed
console.log('Counting vertices...');
let totalVertices = 0;
for (let i = 0; i < coastlinesData.length; i++) {
    const multiLineString = coastlinesData[i];
    for (let j = 0; j < multiLineString.length; j++) {
        const lineString = multiLineString[j];
        if (lineString.length >= 2) {
            totalVertices += (lineString.length - 1) * 2;
        }
    }
}
console.log(`Total vertices needed: ${totalVertices} (${totalVertices * 3} floats)`);

// Pre-allocate Float32Array directly for binary output
const positions = new Float32Array(totalVertices * 3);
let vertexIndex = 0;

// Compute vertex positions
console.log('Computing spherical vertex positions...');
const startTime = Date.now();

for (let i = 0; i < coastlinesData.length; i++) {
    const multiLineString = coastlinesData[i];
    for (let j = 0; j < multiLineString.length; j++) {
        const lineString = multiLineString[j];
        if (lineString.length < 2) continue;

        let [lon0, lat0] = lineString[0];
        let lonRad0 = lon0 * DEG_TO_RAD;
        let latRad0 = lat0 * DEG_TO_RAD;
        let cosLat0 = Math.cos(latRad0);
        let x0 = SURFACE_RADIUS * cosLat0 * Math.sin(lonRad0);
        let y0 = SURFACE_RADIUS * Math.sin(latRad0);
        let z0 = SURFACE_RADIUS * cosLat0 * Math.cos(lonRad0);

        for (let k = 1; k < lineString.length; k++) {
            const [lon1, lat1] = lineString[k];
            const lonRad1 = lon1 * DEG_TO_RAD;
            const latRad1 = lat1 * DEG_TO_RAD;
            const cosLat1 = Math.cos(latRad1);
            const x1 = SURFACE_RADIUS * cosLat1 * Math.sin(lonRad1);
            const y1 = SURFACE_RADIUS * Math.sin(latRad1);
            const z1 = SURFACE_RADIUS * cosLat1 * Math.cos(lonRad1);

            positions[vertexIndex++] = x0;
            positions[vertexIndex++] = y0;
            positions[vertexIndex++] = z0;
            positions[vertexIndex++] = x1;
            positions[vertexIndex++] = y1;
            positions[vertexIndex++] = z1;

            x0 = x1; y0 = y1; z0 = z1;
        }
    }
}

const computeTime = Date.now() - startTime;
console.log(`Computation completed in ${computeTime}ms`);

// Write BINARY file (much smaller and faster to load)
console.log('\nWriting coastlines_spherical.bin (binary)...');
const binaryPath = path.join(__dirname, 'data', 'coastlines_spherical.bin');

// Create header: 4 bytes for vertex count, then Float32Array data
const headerBuffer = Buffer.alloc(4);
headerBuffer.writeUInt32LE(totalVertices, 0);
const dataBuffer = Buffer.from(positions.buffer);
const binaryData = Buffer.concat([headerBuffer, dataBuffer]);

fs.writeFileSync(binaryPath, binaryData);
const binaryStats = fs.statSync(binaryPath);
console.log(`Binary file: ${binaryPath}`);
console.log(`Binary size: ${(binaryStats.size / 1024 / 1024).toFixed(2)} MB`);

// Also write JSON fallback (with reduced precision)
console.log('\nWriting coastlines_spherical.json (fallback)...');
const jsonPath = path.join(__dirname, 'data', 'coastlines_spherical.json');

// Round to 5 decimal places for JSON to reduce size
const roundedPositions = Array.from(positions).map(v => Math.round(v * 100000) / 100000);
const outputData = {
    vertexCount: totalVertices,
    positions: roundedPositions
};

fs.writeFileSync(jsonPath, JSON.stringify(outputData));
const jsonStats = fs.statSync(jsonPath);
console.log(`JSON file: ${jsonPath}`);
console.log(`JSON size: ${(jsonStats.size / 1024 / 1024).toFixed(2)} MB`);

console.log(`\nVertex count: ${totalVertices}`);
console.log(`\nDone! Binary is ${(jsonStats.size / binaryStats.size).toFixed(1)}x larger as JSON.`);
console.log('The binary format is recommended for faster loading.');
