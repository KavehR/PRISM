#!/usr/bin/env node
/**
 * lz4_to_bin.cjs — Convert LZ4 tile pyramid to raw Float32 .bin tiles.
 *
 * Usage:  node tools/lz4_to_bin.cjs <tileDir> [maxZoom]
 *
 * Examples:
 *   node tools/lz4_to_bin.cjs data/GEBCO_2024_tile_lz4 9
 *   node tools/lz4_to_bin.cjs data/vgg_smooth_Oct16_tile_lz4 7
 *
 * Walks <tileDir>/z0..maxZoom, decompresses each .lz4 tile (4-byte LE size
 * prefix + LZ4 block), writes a .bin sibling with the raw Float32 buffer.
 * Existing .bin files are skipped (idempotent).
 *
 * Requires: lz4js (pure JS, already in devDependencies)
 */

const fs = require('fs');
const path = require('path');
const lz4 = require('lz4js');

const tileDir = process.argv[2];
if (!tileDir) {
    console.error('Usage: node tools/lz4_to_bin.cjs <tileDir> [maxZoom]');
    console.error('  e.g. node tools/lz4_to_bin.cjs data/GEBCO_2024_tile_lz4 9');
    process.exit(1);
}

const TILE_DIR = path.resolve(__dirname, '..', tileDir);
const TILE_SIZE = 256;
const EXPECTED_RAW = TILE_SIZE * TILE_SIZE * 4; // 262144 bytes
const SIZE_PREFIX = 4; // 4-byte LE uncompressed-size header

const maxZoom = parseInt(process.argv[3] || '9', 10);

if (!fs.existsSync(TILE_DIR)) {
    console.error(`Tile directory not found: ${TILE_DIR}`);
    process.exit(1);
}

console.log(`Converting ${tileDir} z0-z${maxZoom} (.lz4 → .bin)`);
console.log(`Tile dir: ${TILE_DIR}\n`);

let totalConverted = 0;
let totalSkipped = 0;
let totalErrors = 0;

for (let z = 0; z <= maxZoom; z++) {
    const zDir = path.join(TILE_DIR, String(z));
    if (!fs.existsSync(zDir)) continue;

    let converted = 0;
    let skipped = 0;
    let errors = 0;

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

    totalConverted += converted;
    totalSkipped += skipped;
    totalErrors += errors;
    console.log(`z${z}: +${converted} converted, ${skipped} skipped, ${errors} errors`);
}

console.log(`\nDone. ${totalConverted} converted, ${totalSkipped} skipped, ${totalErrors} errors.`);
