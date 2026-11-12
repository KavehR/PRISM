/**
 * ground-worker.mjs — One worker of ground.mjs. Given a DeltaDTM tile ({low: file}): the lowest sea level that
 * reaches each of its cells (`fillLevels`) and its low land by pixel of level z (`lowCells`), written gzipped.
 * Given tiles of level z ([[x, y], …]): each GEBCO tile with DeltaDTM's cells counted into its pixels (`addCells`)
 * and its low land added (`addLow`): their classes (`classTile`), gates (`gateTile`) and heights (`mergeTile`),
 * the heights written when they differ from GEBCO's.
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parentPort, workerData } from 'node:worker_threads';
import {
    addCells,
    addLow,
    cellCounts,
    classTile,
    dtmName,
    fillLevels,
    gateTile,
    lowCells,
    mergeTile,
} from './ground.mjs';
import { highWaterAt, readHighWater } from './tide.mjs';
import { TILE } from './tiles.mjs';

await import('../../libs/geotiff/geotiff.min.js'); // MIT; sets globalThis.GeoTIFF; decodes DeltaDTM's ZSTD
const { dtmDir, maskDir, gebcoDir, outDir, highWater: hwFile, z, squares } = workerData;
const DEG = 360 / 2 ** z;
const PAD = 2 ** (z - 2);
const hw = readHighWater(hwFile);
let HW_MAX = 0; // no ground above it is ever at or below high water
for (const v of hw.data) if (v > HW_MAX) HW_MAX = v;
const highWaterAtCell = (lon, lat) => highWaterAt(hw, lon, lat);

async function readTiff(file) {
    const b = fs.readFileSync(file);
    return (await globalThis.GeoTIFF.fromArrayBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))).getImage();
}

/** Phase 1: a DeltaDTM tile's low land by pixel, as one buffer: [x0, y0, w, h] Int32, tidal, held Uint16, gate Float32. */
async function lowOf(file) {
    const img = await readTiff(path.join(dtmDir, file)),
        mask = await readTiff(path.join(maskDir, file));
    const [west, , , north] = img.getBoundingBox();
    const [rx, ry] = img.getResolution();
    const W = img.getWidth(),
        H = img.getHeight();
    const [[v], [m]] = await Promise.all([img.readRasters(), mask.readRasters()]);
    const fill = fillLevels(v, m, W, H);
    const low = lowCells(v, m, fill, { west, north, rx, ry: Math.abs(ry), w: W, h: H }, highWaterAtCell, z, HW_MAX);
    const n = low.w * low.h;
    const buf = Buffer.alloc(16 + n * 8);
    Int32Array.from([low.x0, low.y0, low.w, low.h]).forEach((x, i) => buf.writeInt32LE(x, i * 4));
    Buffer.from(low.tidal.buffer).copy(buf, 16);
    Buffer.from(low.held.buffer).copy(buf, 16 + n * 2);
    Buffer.from(low.gate.buffer).copy(buf, 16 + n * 4);
    fs.writeFileSync(path.join(outDir, 'low', `${file}.bin.gz`), zlib.gzipSync(buf, { level: 6 }));
    let tidal = 0,
        held = 0;
    for (let q = 0; q < n; q++) [tidal, held] = [tidal + low.tidal[q], held + low.held[q]];
    return { tidal, held };
}

/** A DeltaDTM tile's low land read back (phase 1's buffer). */
function readLow(file) {
    const b = zlib.gunzipSync(fs.readFileSync(path.join(outDir, 'low', `${file}.bin.gz`)));
    const [x0, y0, w, h] = [0, 4, 8, 12].map((o) => b.readInt32LE(o));
    const n = w * h;
    const copy = (o, len) => b.buffer.slice(b.byteOffset + o, b.byteOffset + o + len);
    return {
        x0,
        y0,
        w,
        h,
        tidal: new Uint16Array(copy(16, n * 2)),
        held: new Uint16Array(copy(16 + n * 2, n * 2)),
        gate: new Float32Array(copy(16 + n * 4, n * 4)),
    };
}

// DeltaDTM tiles opened (heights, mask, low land), the last few kept
const open = new Map();
async function square(name) {
    if (open.has(name)) return open.get(name);
    const file = squares[name];
    let sq = null;
    if (file) {
        const img = await readTiff(path.join(dtmDir, file)),
            mask = await readTiff(path.join(maskDir, file));
        const [west, , , north] = img.getBoundingBox();
        const [rx, ry] = img.getResolution();
        if (mask.getWidth() !== img.getWidth() || mask.getHeight() !== img.getHeight())
            throw new Error(
                `${file}: mask ${mask.getWidth()}×${mask.getHeight()}, heights ${img.getWidth()}×${img.getHeight()}`
            );
        sq = {
            img,
            mask,
            low: readLow(file),
            west,
            north,
            rx,
            ry: Math.abs(ry),
            W: img.getWidth(),
            H: img.getHeight(),
        };
    }
    if (open.size > 8) open.delete(open.keys().next().value);
    open.set(name, sq);
    return sq;
}

/** Phase 2: one tile of level z. */
async function groundTile(tx, ty) {
    const gb = fs.readFileSync(path.join(gebcoDir, String(z), String(tx), `${ty}.bin`));
    const gebco = new Float32Array(gb.buffer.slice(gb.byteOffset, gb.byteOffset + TILE * TILE * 4));
    const west = -180 + tx * DEG,
        north = 90 - (ty - PAD) * DEG;
    const acc = cellCounts();
    let any = false;
    for (let lat = Math.floor(north - DEG); lat <= Math.floor(north - 1e-9); lat++) {
        for (let lon = Math.floor(west); lon <= Math.floor(west + DEG - 1e-9); lon++) {
            const sq = await square(dtmName(lon, lat));
            if (!sq) continue;
            const c0 = Math.max(0, Math.floor((west - sq.west) / sq.rx)),
                c1 = Math.min(sq.W, Math.ceil((west + DEG - sq.west) / sq.rx) + 1);
            const r0 = Math.max(0, Math.floor((sq.north - north) / sq.ry)),
                r1 = Math.min(sq.H, Math.ceil((sq.north - (north - DEG)) / sq.ry) + 1);
            if (c1 <= c0 || r1 <= r0) continue;
            const window = [c0, r0, c1, r1];
            const [[v], [m]] = await Promise.all([sq.img.readRasters({ window }), sq.mask.readRasters({ window })]);
            addCells(
                acc,
                { west, north, px: DEG / TILE },
                {
                    west: sq.west + c0 * sq.rx,
                    north: sq.north - r0 * sq.ry,
                    rx: sq.rx,
                    ry: sq.ry,
                    w: c1 - c0,
                    h: r1 - r0,
                    v,
                    m,
                }
            );
            addLow(acc, sq.low, tx, ty - PAD);
            any = true;
        }
    }
    if (!any) return null;
    const dir = path.join(outDir, String(z), String(tx));
    fs.mkdirSync(dir, { recursive: true });
    // What each pixel is (land, sea, inland water, tidal, low behind its line), wherever DeltaDTM has cells
    const classes = classTile(acc);
    fs.writeFileSync(path.join(dir, `${ty}.cls`), classes);
    const gates = gateTile(acc, classes);
    if (gates) fs.writeFileSync(path.join(dir, `${ty}.gate`), Buffer.from(gates.buffer));
    const merged = mergeTile(gebco, acc);
    let changed = 0;
    for (let p = 0; p < merged.length; p++) if (merged[p] !== gebco[p]) changed++;
    if (changed) fs.writeFileSync(path.join(dir, `${ty}.bin`), Buffer.from(merged.buffer));
    return changed;
}

parentPort.on('message', async (job) => {
    try {
        if (job.low) {
            parentPort.postMessage(await lowOf(job.low));
            return;
        }
        let written = 0,
            classed = 0,
            pixels = 0;
        for (const [tx, ty] of job) {
            const changed = await groundTile(tx, ty);
            if (changed === null) continue;
            classed++;
            if (changed) [written, pixels] = [written + 1, pixels + changed];
        }
        parentPort.postMessage({ written, classed, pixels });
    } catch (err) {
        parentPort.postMessage({ error: String(err?.stack ?? err) });
    }
});
