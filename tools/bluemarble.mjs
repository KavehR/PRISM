#!/usr/bin/env node
/**
 * bluemarble.mjs — PRISM's own copy of NASA's Blue Marble (Kaveh 2026-11-12,
 * "Our own copy": NASA's map server answered in 46–150 s or not at all, and
 * forbids caching). Downloads the ready-made tiles of GIBS's WMTS service for
 * BlueMarble_ShadedRelief_Bathymetry (EPSG:4326, tile matrix set 500m:
 * 512 px JPEG tiles, levels 0–7, the top-left corner at 180°W 90°N, a tile of
 * level n 288 / 2^n degrees wide) as they are, into
 * <out>/500m/{level}/{row}/{col}.jpg, and writes <out>/tiles.json, the grid
 * the page cuts PRISM's own tiles from (WMSOverlayRenderer `tileGrid`).
 * Resumable: a tile already there is kept. A few at a time, under Node's
 * own client name (no browser's).
 *
 *   node tools/bluemarble.mjs --out data/BlueMarble [--levels 0-7] [--parallel 6]
 *
 * NASA's imagery, public domain; credit requested by GIBS: "We acknowledge the
 * use of imagery provided by services from NASA's Global Imagery Browse
 * Services (GIBS), part of NASA's Earth Science Data and Information System
 * (ESDIS)."
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';

const SOURCE =
    'https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/BlueMarble_ShadedRelief_Bathymetry/default/500m/{level}/{row}/{col}.jpeg';

/** GIBS's 500m tile matrix set (its WMTS capabilities, read 2026-11-12): [columns, rows] per level. */
export const GRID = Object.freeze({
    format: 'prism-tile-grid/v1',
    tiles: 'data/BlueMarble/500m/{level}/{row}/{col}.jpg',
    tileSize: 512,
    west: -180,
    north: 90,
    span0: 288, // degrees of a level-0 tile (512 px × 0.5625°)
    matrices: [
        [2, 1],
        [3, 2],
        [5, 3],
        [10, 5],
        [20, 10],
        [40, 20],
        [80, 40],
        [160, 80],
    ],
    source: 'NASA GIBS WMTS, BlueMarble_ShadedRelief_Bathymetry, EPSG:4326 500m',
    credit: "We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).",
});

/** Every tile of the levels asked for: [level, row, col]. */
export function gridTiles(levels) {
    const out = [];
    for (const n of levels) {
        const [cols, rows] = GRID.matrices[n];
        for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) out.push([n, row, col]);
    }
    return out;
}

/** A tile's path under the copy's folder. */
export function tilePath(out, [n, row, col]) {
    return path.join(out, '500m', String(n), String(row), `${col}.jpg`);
}

async function fetchTile(url, tries = 4) {
    for (let k = 1; ; k++) {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
            const buf = Buffer.from(await res.arrayBuffer());
            if (res.ok && buf[0] === 0xff && buf[1] === 0xd8) return buf;
            throw new Error(`HTTP ${res.status}${res.ok ? ', not a JPEG' : ''}`);
        } catch (err) {
            if (k >= tries) throw err;
            await new Promise((r) => setTimeout(r, 2000 * k));
        }
    }
}

async function main() {
    const { values } = parseArgs({
        options: {
            out: { type: 'string', default: 'data/BlueMarble' },
            levels: { type: 'string', default: '0-7' },
            parallel: { type: 'string', default: '6' },
        },
    });
    const [a, b = a] = values.levels.split('-').map(Number);
    const levels = Array.from({ length: b - a + 1 }, (_, i) => a + i);
    const tiles = gridTiles(levels);
    const todo = tiles.filter(
        (t) => !(fs.existsSync(tilePath(values.out, t)) && fs.statSync(tilePath(values.out, t)).size > 0)
    );
    console.log(
        `${tiles.length} tiles of levels ${values.levels}; ${tiles.length - todo.length} already here, ${todo.length} to fetch`
    );
    const t0 = Date.now();
    let done = 0,
        bytes = 0;
    const failed = [];
    let next = 0;
    const worker = async () => {
        while (next < todo.length) {
            const t = todo[next++];
            const [n, row, col] = t;
            const url = SOURCE.replace('{level}', n).replace('{row}', row).replace('{col}', col);
            try {
                const buf = await fetchTile(url);
                const file = tilePath(values.out, t);
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(`${file}.part`, buf);
                fs.renameSync(`${file}.part`, file);
                bytes += buf.length;
            } catch (err) {
                failed.push(`${n}/${row}/${col}: ${err.message}`);
            }
            if (++done % 500 === 0 || done === todo.length) {
                const s = (Date.now() - t0) / 1000;
                console.log(
                    `${done}/${todo.length} (${(bytes / 1e6).toFixed(0)} MB, ${s.toFixed(0)} s, about ${(((todo.length - done) * s) / done / 60).toFixed(0)} min left)`
                );
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, +values.parallel) }, worker));
    fs.mkdirSync(values.out, { recursive: true });
    fs.writeFileSync(
        path.join(values.out, 'tiles.json'),
        JSON.stringify({ ...GRID, made: new Date().toISOString() }, null, 1)
    );
    console.log(
        `done: ${done - failed.length} fetched, ${(bytes / 1e6).toFixed(0)} MB in ${((Date.now() - t0) / 60000).toFixed(1)} min; ${failed.length} failed${failed.length ? `:\n  ${failed.slice(0, 20).join('\n  ')}` : ''}`
    );
    if (failed.length) process.exitCode = 1;
}

if (
    process.argv[1] &&
    path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'))
) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
