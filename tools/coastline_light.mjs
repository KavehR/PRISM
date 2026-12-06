#!/usr/bin/env node
/**
 * coastline_light.mjs - A light copy of the HD coastlines for a small globe (the website's globe on touch screens):
 * the tiles of one level of data/CoastlinesHD/tiles (z3: the whole world, the level the globe reads), each line
 * simplified by Douglas-Peucker within --tolerance degrees (distances on the ground: longitude scaled by the cosine
 * of the latitude), closed lines (islands) whose box is narrower than --min degrees left out. A line cut at a tile's
 * edge keeps its ends, so neighbours still meet. Same tile format as the HD tiles (uint32 lines, uint32 point counts,
 * float32 longitude / latitude pairs) and the same index (prism-tile-index/v1), under --out.
 *
 *   node tools/coastline_light.mjs [--in data/CoastlinesHD/tiles] [--out data/CoastlinesHD/light] [--z 3]
 *                                  [--tolerance 0.05] [--min 0.2]
 *
 * Heavy data like the HD tiles (out of git, on the data home beside them).
 *
 * @license MIT
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function options(argv) {
    const o = { in: 'data/CoastlinesHD/tiles', out: 'data/CoastlinesHD/light', z: 3, tolerance: 0.05, min: 0.2 };
    for (let i = 0; i < argv.length; i += 2) {
        const key = argv[i].replace(/^--/, '');
        if (!(key in o)) throw new Error(`Unknown option ${argv[i]}`);
        o[key] = typeof o[key] === 'number' ? Number(argv[i + 1]) : argv[i + 1];
    }
    return o;
}

/** A tile's lines: [Float32Array of lon, lat pairs] */
export function readTile(buffer) {
    const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const count = dv.getUint32(0, true);
    const coords = new Float32Array(
        buffer.buffer.slice(buffer.byteOffset + 4 + count * 4, buffer.byteOffset + buffer.byteLength)
    );
    const lines = [];
    let at = 0;
    for (let i = 0; i < count; i++) {
        const n = dv.getUint32(4 + i * 4, true);
        lines.push(coords.subarray(at * 2, (at + n) * 2));
        at += n;
    }
    return lines;
}

/** Lines back into a tile's bytes */
export function writeTile(lines) {
    const points = lines.reduce((a, l) => a + l.length / 2, 0);
    const out = new ArrayBuffer(4 + lines.length * 4 + points * 8);
    const dv = new DataView(out);
    dv.setUint32(0, lines.length, true);
    const coords = new Float32Array(out, 4 + lines.length * 4);
    let at = 0;
    lines.forEach((l, i) => {
        dv.setUint32(4 + i * 4, l.length / 2, true);
        coords.set(l, at);
        at += l.length;
    });
    return new Uint8Array(out);
}

/**
 * Douglas-Peucker on a line of lon / lat pairs, distances on the ground in degrees of latitude (longitude scaled by
 * the cosine of the latitude): the points kept, its two ends always. Iterative (lines of a million points).
 * @returns {Float32Array}
 */
export function simplify(line, tolerance) {
    const n = line.length / 2;
    if (n <= 2) return line;
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const tol2 = tolerance * tolerance;
    const stack = [[0, n - 1]];
    while (stack.length) {
        const [a, b] = stack.pop();
        if (b - a < 2) continue;
        const k = Math.cos((((line[a * 2 + 1] + line[b * 2 + 1]) / 2) * Math.PI) / 180);
        const ax = line[a * 2] * k;
        const ay = line[a * 2 + 1];
        const dx = line[b * 2] * k - ax;
        const dy = line[b * 2 + 1] - ay;
        const len2 = dx * dx + dy * dy;
        let far = -1;
        let farD = tol2;
        for (let i = a + 1; i < b; i++) {
            const px = line[i * 2] * k - ax;
            const py = line[i * 2 + 1] - ay;
            // Distance to the segment (to its nearer end past either end; to the point when both ends meet)
            const t = len2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
            const ex = px - t * dx;
            const ey = py - t * dy;
            const d = ex * ex + ey * ey;
            if (d > farD) {
                farD = d;
                far = i;
            }
        }
        if (far < 0) continue;
        keep[far] = 1;
        stack.push([a, far], [far, b]);
    }
    let m = 0;
    for (let i = 0; i < n; i++) m += keep[i];
    const out = new Float32Array(m * 2);
    for (let i = 0, j = 0; i < n; i++) {
        if (!keep[i]) continue;
        out[j++] = line[i * 2];
        out[j++] = line[i * 2 + 1];
    }
    return out;
}

/** A closed line (an island) narrower than min degrees on the ground: left out */
export function tooSmall(line, min) {
    const n = line.length / 2;
    const closed = n > 2 && line[0] === line[(n - 1) * 2] && line[1] === line[(n - 1) * 2 + 1];
    if (!closed) return false;
    let w = Infinity;
    let e = -Infinity;
    let s = Infinity;
    let no = -Infinity;
    for (let i = 0; i < n; i++) {
        w = Math.min(w, line[i * 2]);
        e = Math.max(e, line[i * 2]);
        s = Math.min(s, line[i * 2 + 1]);
        no = Math.max(no, line[i * 2 + 1]);
    }
    const k = Math.cos((((s + no) / 2) * Math.PI) / 180);
    return Math.max((e - w) * k, no - s) < min;
}

async function main() {
    const o = options(process.argv.slice(2));
    const from = path.resolve(ROOT, o.in);
    const to = path.resolve(ROOT, o.out);
    const index = JSON.parse(await readFile(path.join(from, 'index.json'), 'utf8'));
    const level = index.tiles?.[o.z];
    if (!level) throw new Error(`No level ${o.z} in ${from}/index.json`);
    const kept = {};
    const totals = { lines: 0, points: 0, keptLines: 0, keptPoints: 0, bytesIn: 0, bytesOut: 0 };
    for (const [x, ys] of Object.entries(level)) {
        for (const y of ys) {
            const bytes = await readFile(path.join(from, String(o.z), x, `${y}.bin`));
            totals.bytesIn += bytes.length;
            const lines = readTile(bytes);
            const light = [];
            for (const line of lines) {
                totals.lines++;
                totals.points += line.length / 2;
                if (tooSmall(line, o.min)) continue;
                const s = simplify(line, o.tolerance);
                if (s.length < 4) continue;
                light.push(s);
                totals.keptLines++;
                totals.keptPoints += s.length / 2;
            }
            if (!light.length) continue;
            const out = writeTile(light);
            totals.bytesOut += out.length;
            await mkdir(path.join(to, String(o.z), x), { recursive: true });
            await writeFile(path.join(to, String(o.z), x, `${y}.bin`), out);
            (kept[x] ??= []).push(Number(y));
        }
    }
    await writeFile(
        path.join(to, 'index.json'),
        JSON.stringify({ format: 'prism-tile-index/v1', tiles: { [o.z]: kept } })
    );
    const mb = (b) => (b / 1e6).toFixed(2);
    console.log(
        `z${o.z}: ${totals.lines} lines, ${totals.points} points, ${mb(totals.bytesIn)} MB -> ` +
            `${totals.keptLines} lines, ${totals.keptPoints} points, ${mb(totals.bytesOut)} MB in ${to}`
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
