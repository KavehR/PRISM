#!/usr/bin/env node
/**
 * coastline_json_to_bin.cjs — Convert CoastlinesHD JSON tiles to binary.
 *
 * Usage:  node tools/coastline_json_to_bin.cjs
 *
 * Walks data/CoastlinesHD/tiles/{z}/{x}/{y}.json for all zoom levels,
 * writes a .bin sibling with a compact binary layout:
 *
 *   uint32        numLinestrings
 *   uint32[N]     pointCounts  (one per linestring)
 *   float32[...]  coords       (flat lon,lat,lon,lat,... pairs)
 *
 * Empty tiles (no coastline) produce a 4-byte file (numLinestrings=0).
 * Existing .bin files are skipped (idempotent).
 *
 * Then writes index.json, the tiles that exist: {format: 'prism-tile-index/v1',
 * tiles: {z: {x: [y, …]}}}. The renderer (CoastlineTileRenderer.js) asks only
 * for those: a square without coastline has no tile. Run it again whenever
 * the tiles are made again (tools/coastline_tiles.py).
 */

const fs = require('fs');
const path = require('path');

const TILE_DIR = path.resolve(__dirname, '..', 'data', 'CoastlinesHD', 'tiles');

let converted = 0;
let skipped = 0;
let errors = 0;
const tiles = {}; // z → x → [y]: the tiles that exist (index.json)
let listed = 0;

for (let z = 0; z <= 9; z++) {
    const zDir = path.join(TILE_DIR, String(z));
    if (!fs.existsSync(zDir)) continue;

    for (const xName of fs.readdirSync(zDir)) {
        const xDir = path.join(zDir, xName);
        if (!fs.statSync(xDir).isDirectory()) continue;

        for (const file of fs.readdirSync(xDir)) {
            if (!file.endsWith('.json')) continue;
            ((tiles[z] ??= {})[xName] ??= []).push(Number(file.slice(0, -'.json'.length)));
            listed++;

            const jsonPath = path.join(xDir, file);
            const binPath = jsonPath.replace(/\.json$/, '.bin');

            if (fs.existsSync(binPath)) {
                skipped++;
                continue;
            }

            try {
                const lines = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

                // Count total floats needed
                const counts = [];
                let totalFloats = 0;
                for (const ls of lines) {
                    counts.push(ls.length);
                    totalFloats += ls.length * 2; // lon + lat per point
                }

                // Header: uint32 numLinestrings + uint32[N] pointCounts
                const headerBytes = 4 + counts.length * 4;
                const buf = Buffer.alloc(headerBytes + totalFloats * 4);

                buf.writeUInt32LE(counts.length, 0);
                for (let i = 0; i < counts.length; i++) {
                    buf.writeUInt32LE(counts[i], 4 + i * 4);
                }

                // Coords: flat float32 lon,lat pairs
                let off = headerBytes;
                for (const ls of lines) {
                    for (const pt of ls) {
                        buf.writeFloatLE(pt[0], off); off += 4;
                        buf.writeFloatLE(pt[1], off); off += 4;
                    }
                }

                fs.writeFileSync(binPath, buf);
                converted++;
            } catch (err) {
                console.error(`  ERR z${z}/${xName}/${file}: ${err.message}`);
                errors++;
            }
        }
    }

    const total = converted + skipped + errors;
    console.log(`z${z} done — converted: ${converted}, skipped: ${skipped}, errors: ${errors} (${total} total)`);
}

console.log(`\nFinished. ${converted} converted, ${skipped} skipped, ${errors} errors.`);

for (const columns of Object.values(tiles)) for (const ys of Object.values(columns)) ys.sort((a, b) => a - b);
fs.writeFileSync(path.join(TILE_DIR, 'index.json'), JSON.stringify({ format: 'prism-tile-index/v1', tiles }));
console.log(`index.json: the ${listed} tiles that exist.`);
