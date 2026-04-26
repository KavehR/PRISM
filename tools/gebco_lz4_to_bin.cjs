#!/usr/bin/env node
/**
 * gebco_lz4_to_bin.js — Convert LZ4 tile pyramid to raw Float32 .bin tiles.
 *
 * Usage:  node tools/gebco_lz4_to_bin.js [maxZoom]
 *
 * Walks data/GEBCO_2024_tile_lz4/z0..maxZoom (default 6), decompresses each
 * .lz4 tile (4-byte LE size prefix + LZ4 block), writes a .bin sibling with
 * the raw Float32 buffer. Existing .bin files are skipped (idempotent).
 *
 * Requires: npm lz4js (pure JS, already in devDependencies)
 */

const fs = require('fs');
const path = require('path');
const lz4 = require('lz4js');

const TILE_DIR = path.resolve(__dirname, '..', 'data', 'GEBCO_2024_tile_lz4');
const TILE_SIZE = 256;
const EXPECTED_RAW = TILE_SIZE * TILE_SIZE * 4; // 262144 bytes
const SIZE_PREFIX = 4; // 4-byte LE uncompressed-size header

const maxZoom = parseInt(process.argv[2] || '6', 10);

let converted = 0;
let skipped = 0;
let errors = 0;

for (let z = 0; z <= maxZoom; z++) {
    const zDir = path.join(TILE_DIR, String(z));
    if (!fs.existsSync(zDir)) continue;

    for (const xName of fs.readdirSync(zDir)) {
        const xDir = path.join(zDir, xName);
        if (!fs.statSync(xDir).isDirectory()) continue;

        for (const file of fs.readdirSync(xDir)) {
            if (!file.endsWith('.lz4')) continue;

            const lz4Path = path.join(xDir, file);
            const binPath = lz4Path.replace(/\.lz4$/, '.bin');

            if (fs.existsSync(binPath)) {
                skipped++;
                continue;
            }

            try {
                const compressed = fs.readFileSync(lz4Path);
                const out = new Uint8Array(EXPECTED_RAW);
                const written = lz4.decompressBlock(
                    compressed, out,
                    SIZE_PREFIX, compressed.length - SIZE_PREFIX, 0
                );

                if (written !== EXPECTED_RAW) {
                    console.error(`  WARN z${z}/${xName}/${file}: got ${written} bytes, expected ${EXPECTED_RAW}`);
                    errors++;
                    continue;
                }

                fs.writeFileSync(binPath, Buffer.from(out.buffer));
                converted++;
            } catch (err) {
                console.error(`  ERR  z${z}/${xName}/${file}: ${err.message}`);
                errors++;
            }
        }
    }

    const total = converted + skipped + errors;
    console.log(`z${z} done — converted: ${converted}, skipped: ${skipped}, errors: ${errors} (${total} total)`);
}

console.log(`\nFinished. ${converted} converted, ${skipped} skipped, ${errors} errors.`);
