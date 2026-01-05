/**
 * Convert world data JSON to binary Float32Array format
 *
 * This script converts sat_world.json (7.5M floats as JSON) into
 * a binary file for much faster loading.
 *
 * Run with: node bake_world_data.cjs
 *
 * Output: data/sat_world.bin (binary Float32Array)
 */

const fs = require('fs');
const path = require('path');

console.log('Loading sat_world.json (this may take a moment)...');
const startLoad = Date.now();
const jsonPath = path.join(__dirname, 'data', 'sat_world.json');
const worldData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
console.log(`Loaded ${worldData.length} values in ${Date.now() - startLoad}ms`);

// Convert to Float32Array
console.log('Converting to Float32Array...');
const startConvert = Date.now();
const floatArray = new Float32Array(worldData);
console.log(`Converted in ${Date.now() - startConvert}ms`);

// Write binary file with header
console.log('\nWriting sat_world.bin...');
const binaryPath = path.join(__dirname, 'data', 'sat_world.bin');

// Header: 4 bytes for count
const headerBuffer = Buffer.alloc(4);
headerBuffer.writeUInt32LE(worldData.length, 0);
const dataBuffer = Buffer.from(floatArray.buffer);
const binaryData = Buffer.concat([headerBuffer, dataBuffer]);

fs.writeFileSync(binaryPath, binaryData);

const jsonStats = fs.statSync(jsonPath);
const binaryStats = fs.statSync(binaryPath);

console.log(`\nJSON file:   ${(jsonStats.size / 1024 / 1024).toFixed(2)} MB`);
console.log(`Binary file: ${(binaryStats.size / 1024 / 1024).toFixed(2)} MB`);
console.log(`Reduction:   ${(100 - (binaryStats.size / jsonStats.size) * 100).toFixed(1)}% smaller`);
console.log(`\nDone! Binary format will load ~10-20x faster than JSON.`);
