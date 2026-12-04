/**
 * arrows.mjs — The currents that moved the litter, for PRISM's Timeline > Currents (Examples > C3, marine litter):
 * the run's daily surface currents (currents.mjs) averaged over 8 × 8 model cells (1/3°), as
 * tools/jellywatch_currents.py writes the JellyWatch runs': an arrow where its block's centre is sea, the mean of
 * its sea cells. A PRISM currents grid file (format 'currents', VectorFieldLayer.js, ParticleLayer currentsFrom):
 *
 *   <out>/currents_<year>.json   metadata
 *   <out>/currents_<year>.bin    Float32: speed (m/s), days × rows (south to north) × columns, then direction
 *                                (compass degrees, toward), same layout; -9999 where no arrow
 *
 *   node tools/litter/arrows.mjs [--currents D:/PRISM_Litter/currents] [--out data/Litter/currents] [--year 2025]
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', '..');
const BLOCK = 8; // model cells averaged per arrow, each way: 1/24° → 1/3°
const NO_DATA = -9999;
const DAY_MS = 86400000;

// Read when the tool runs (its parts are imported by the tests)
const parse = () =>
    parseArgs({
        options: {
            currents: { type: 'string', default: 'D:/PRISM_Litter/currents' },
            out: { type: 'string', default: path.join(ROOT, 'data', 'Litter', 'currents') },
            year: { type: 'string', default: '2025' },
        },
    }).values;

function main() {
    const args = parse();
    const folder = path.resolve(args.currents);
    const g = JSON.parse(fs.readFileSync(path.join(folder, 'grid.json'), 'utf8'));
    const year = Number(args.year);
    const first = Date.UTC(year, 0, 1);
    const days = Math.round((Date.UTC(year + 1, 0, 1) - first) / DAY_MS) + 1; // the next year's first day closes it
    const cols = Math.floor(g.nLon / BLOCK);
    const rows = Math.floor(g.nLat / BLOCK);
    const cells = rows * cols;
    const speed = new Float32Array(days * cells).fill(NO_DATA);
    const direction = new Float32Array(days * cells).fill(NO_DATA);
    const all = [];
    const half = BLOCK / 2;
    for (let d = 0; d < days; d++) {
        const name = new Date(first + d * DAY_MS).toISOString().slice(0, 10);
        const bytes = fs.readFileSync(path.join(folder, `${name}.f32`));
        const f = new Float32Array(bytes.buffer, bytes.byteOffset, 2 * g.nLon * g.nLat);
        const n = g.nLon * g.nLat;
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                // Its centre sea (the 2 × 2 cells in its middle)
                let centre = false;
                for (let j = r * BLOCK + half - 1; j <= r * BLOCK + half && !centre; j++)
                    for (let i = c * BLOCK + half - 1; i <= c * BLOCK + half && !centre; i++)
                        centre = Number.isFinite(f[j * g.nLon + i]);
                if (!centre) continue;
                let u = 0;
                let v = 0;
                let k = 0;
                for (let j = r * BLOCK; j < (r + 1) * BLOCK; j++) {
                    for (let i = c * BLOCK; i < (c + 1) * BLOCK; i++) {
                        const a = f[j * g.nLon + i];
                        if (!Number.isFinite(a)) continue;
                        u += a;
                        v += f[n + j * g.nLon + i];
                        k++;
                    }
                }
                u /= k;
                v /= k;
                const at = d * cells + r * cols + c;
                speed[at] = Math.hypot(u, v);
                direction[at] = ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
                all.push(speed[at]);
            }
        }
    }
    all.sort((a, b) => a - b);
    const p95 = all[Math.floor(all.length * 0.95)];
    const centre = (k, axis, size) => g[axis][0] + (k * BLOCK + (BLOCK - 1) / 2) * size;
    const dLon = (g.lon.at(-1) - g.lon[0]) / (g.nLon - 1);
    const dLat = (g.lat.at(-1) - g.lat[0]) / (g.nLat - 1);
    const meta = {
        grid: { nLon: cols, nLat: rows, nDepth: 1 },
        time: {
            steps: days,
            first: `${year}0101T000000Z`,
            last: `${year + 1}0101T000000Z`,
            intervalSeconds: 86400,
        },
        bounds: {
            west: +centre(0, 'lon', dLon).toFixed(6),
            east: +centre(cols - 1, 'lon', dLon).toFixed(6),
            south: +centre(0, 'lat', dLat).toFixed(6),
            north: +centre(rows - 1, 'lat', dLat).toFixed(6),
        },
        speed: {
            min: +all[0].toFixed(6),
            max: +all.at(-1).toFixed(6),
            p95: +p95.toFixed(4),
            unit: 'm/s',
            scale: +p95.toFixed(2),
            range: [+all[0].toFixed(6), +all.at(-1).toFixed(6)],
        },
        depth: +g.level.depth.toFixed(2),
        noDataValue: NO_DATA,
        layout: 'surface',
        product: g.product,
        subProduct: g.dataset,
        version: g.version,
        doi: g.doi,
        averaged: `${BLOCK} x ${BLOCK} model cells (1/3 degree), their sea cells`,
        nativeGrid: { lon: g.nLon, lat: g.nLat },
    };
    const out = path.resolve(args.out);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `currents_${year}.json`), JSON.stringify(meta, null, 1));
    const both = new Float32Array(2 * days * cells);
    both.set(speed);
    both.set(direction, days * cells);
    fs.writeFileSync(path.join(out, `currents_${year}.bin`), Buffer.from(both.buffer));
    console.log(
        `${days} days × ${rows} × ${cols}, p95 ${p95.toFixed(3)} m/s, ${(both.byteLength / 1e6).toFixed(1)} MB`
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
