/**
 * tide.mjs — The sea's high water around the world for the risk map (C6
 * World Tsunami Risk, phase 3; Kaveh 2026-11-10: tsunamis at "high tide where
 * tides are large"): from the EOT20 ocean tide model (Hart-Davis, M. G., et
 * al., 2021, "EOT20: a global ocean tide model from multi-mission satellite
 * altimetry", Earth Syst. Sci. Data 13, 3869–3884, doi:10.5194/essd-13-3869-2021;
 * data SEANOE doi:10.17882/79489, CC BY 4.0), 1/8°: high water above mean sea
 * level = M2 + S2 (spring high water of the twice-daily tide), or K1 + O1
 * where the daily tide is larger; land cells take the nearest sea's value, and
 * so do the river cells whose tide no sea has (`riverTide`).
 *
 *   node tools/tsunami/tide.mjs --zip <EOT20's ocean_tides.zip, or its deflated bytes (.deflate)> --out <highwater.json>
 *
 * Writes highwater.json (prism-tsunami-highwater/v1: lon0, lat0, step, nx, ny,
 * file) and its Float32 grid (m, rows from the south). NetCDF-4 read with
 * h5wasm (libs/h5wasm, already PRISM's NetCDF-4 reader).
 *
 * @license MIT
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { parseArgs } from 'node:util';

const WANTED = ['M2', 'S2', 'K1', 'O1'];

/** A zip's entries from its central directory (ZIP64 too). */
function zipEntries(fd, size) {
    const tailLen = Math.min(size, 1 << 20);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (e < 0) throw new Error('not a zip (no end of central directory)');
    let n = tail.readUInt16LE(e + 10),
        cdOff = tail.readUInt32LE(e + 16),
        cdSize = tail.readUInt32LE(e + 12);
    if (cdOff === 0xffffffff || n === 0xffff) {
        const z = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x06]));
        n = Number(tail.readBigUInt64LE(z + 32));
        cdSize = Number(tail.readBigUInt64LE(z + 40));
        cdOff = Number(tail.readBigUInt64LE(z + 48));
    }
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOff);
    const out = [];
    let p = 0;
    for (let k = 0; k < n; k++) {
        if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error(`bad central directory at entry ${k}`);
        const method = cd.readUInt16LE(p + 10);
        const crc = cd.readUInt32LE(p + 16);
        let csize = cd.readUInt32LE(p + 20),
            usize = cd.readUInt32LE(p + 24),
            off = cd.readUInt32LE(p + 42);
        const fl = cd.readUInt16LE(p + 28),
            el = cd.readUInt16LE(p + 30),
            cl = cd.readUInt16LE(p + 32);
        const name = cd.toString('utf8', p + 46, p + 46 + fl);
        for (let q = p + 46 + fl; q < p + 46 + fl + el; ) {
            const id = cd.readUInt16LE(q),
                sz = cd.readUInt16LE(q + 2);
            if (id === 1) {
                let r = q + 4;
                if (usize === 0xffffffff) [usize, r] = [Number(cd.readBigUInt64LE(r)), r + 8];
                if (csize === 0xffffffff) [csize, r] = [Number(cd.readBigUInt64LE(r)), r + 8];
                if (off === 0xffffffff) off = Number(cd.readBigUInt64LE(r));
            }
            q += 4 + sz;
        }
        out.push({ name, method, crc, csize, usize, off });
        p += 46 + fl + el + cl;
    }
    return out;
}

/** One entry's bytes, checked against the CRC-32 the zip records for it. */
function zipRead(fd, entry) {
    const lh = Buffer.alloc(30);
    fs.readSync(fd, lh, 0, 30, entry.off);
    if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error(`${entry.name}: no local header`);
    const start = entry.off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
    const data = Buffer.alloc(entry.csize);
    fs.readSync(fd, data, 0, entry.csize, start);
    let out;
    if (entry.method === 0) out = data;
    else if (entry.method === 8) out = zlib.inflateRawSync(data);
    else throw new Error(`${entry.name}: compression ${entry.method} not read`);
    if (zlib.crc32(out) !== entry.crc) throw new Error(`${entry.name}: CRC-32 does not match (damaged download?)`);
    return out;
}

/** A NetCDF attribute's value as a number (h5wasm reads `_FillValue` as a one-element array). */
export function attrNumber(attr) {
    const v = attr?.value;
    const x = ArrayBuffer.isView(v) || Array.isArray(v) ? v[0] : v;
    return x == null ? undefined : Number(x);
}

/**
 * Whether EOT20's tide at a cell is no sea's (amplitudes in m): in two river
 * channels, the Amazon's mouth and the St. Lawrence above Tadoussac, its fit
 * gives S2 up to 31 m and K1 up to 2 m, where at sea S2 stays below M2 (0.46
 * of it in equilibrium) and K1 near 1.4 times O1. 43 cells, plus one in a
 * Labrador inlet; the floors keep the real small tides where S2 passes M2
 * (Antarctica's coast, the Great Australian Bight) or K1 is thrice O1 (Baffin Bay).
 */
export function riverTide(m2, s2, k1, o1) {
    return (s2 > m2 && s2 > 1) || (k1 > 3 * o1 && k1 > 0.5);
}

/**
 * The high-water grid this tool wrote (its JSON and the Float32 grid beside it).
 * @param {string} file - highwater.json
 * @returns {{lon0: number, lat0: number, step: number, nx: number, ny: number, data: Float32Array}}
 */
export function readHighWater(file) {
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (meta.format !== 'prism-tsunami-highwater/v1') throw new Error(`${file}: not a high-water grid`);
    const buf = fs.readFileSync(path.join(path.dirname(file), meta.file));
    return {
        ...meta,
        data: new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + meta.nx * meta.ny * 4)),
    };
}

/** The sea's high water (m) at a point: the grid's nearest cell (no grid: 0, mean sea level). */
export function highWaterAt(hw, lon, lat) {
    if (!hw) return 0;
    const { lon0, lat0, step, nx, ny, data } = hw;
    const turn = Math.round(360 / step); // columns around the world (EOT20 repeats 0° at 360°: nx = turn + 1)
    let i = Math.round((lon - lon0) / step);
    i = Math.min(nx - 1, ((i % turn) + turn) % turn);
    const j = Math.min(ny - 1, Math.max(0, Math.round((lat - lat0) / step)));
    return data[j * nx + i];
}

/** Land (NaN) cells take the nearest sea cell's value (breadth-first, longitudes wrapping). */
export function fillLand(grid, nx, ny) {
    const queue = new Int32Array(nx * ny);
    let head = 0,
        tail = 0;
    for (let c = 0; c < nx * ny; c++) if (Number.isFinite(grid[c])) queue[tail++] = c;
    while (head < tail) {
        const c = queue[head++];
        const i = c % nx,
            j = (c - i) / nx;
        for (const [di, dj] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
        ]) {
            const J = j + dj;
            if (J < 0 || J >= ny) continue;
            const m = J * nx + ((((i + di) % nx) + nx) % nx);
            if (Number.isFinite(grid[m])) continue;
            grid[m] = grid[c];
            queue[tail++] = m;
        }
    }
    return grid;
}

async function main() {
    const { values } = parseArgs({ options: { zip: { type: 'string' }, out: { type: 'string' } } });
    if (!values.zip || !values.out) throw new Error('--zip and --out are required');
    let zipFile = values.zip;
    if (zipFile.endsWith('.deflate')) {
        // The outer archive's entry, still deflated: inflate it beside
        const inflated = zipFile.replace(/\.deflate$/, '.zip');
        if (!fs.existsSync(inflated))
            await pipeline(fs.createReadStream(zipFile), zlib.createInflateRaw(), fs.createWriteStream(inflated));
        zipFile = inflated;
    }
    const fd = fs.openSync(zipFile, 'r');
    const entries = zipEntries(fd, fs.fstatSync(fd).size);
    const h5 = await import('../../libs/h5wasm/hdf5_hl.js');
    await h5.ready;
    const amp = {};
    let grid = null;
    for (const c of WANTED) {
        const entry = entries.find((e) => new RegExp(`(^|/)${c}_ocean[^/]*\\.nc$`, 'i').test(e.name));
        if (!entry)
            throw new Error(`no ${c} file in ${path.basename(zipFile)}: ${entries.map((e) => e.name).join(', ')}`);
        h5.FS.writeFile(`/${c}.nc`, zipRead(fd, entry));
        const f = new h5.File(`/${c}.nc`, 'r');
        const a = f.get('amplitude');
        const units = String(a.attrs?.units?.value ?? '');
        const fill = attrNumber(a.attrs?._FillValue); // EOT20: 0 on land
        const scale = /^cm|centimet/i.test(units) ? 0.01 : /^m$|met(er|re)s?$/i.test(units) ? 1 : NaN;
        if (!Number.isFinite(scale)) throw new Error(`${c}: amplitude units "${units}"`);
        const lat = Array.from(f.get('lat').value),
            lon = Array.from(f.get('lon').value);
        const shape = a.shape;
        const v = Float32Array.from(a.value, (x) => (x === fill || !Number.isFinite(x) ? NaN : x * scale));
        f.close();
        h5.FS.unlink(`/${c}.nc`);
        const latFirst = shape[0] === lat.length;
        grid ??= { lon, lat, latFirst };
        amp[c] = v;
        console.log(
            `${c}: ${entry.name}, ${shape.join(' × ')} (${latFirst ? 'lat, lon' : 'lon, lat'}), units ${units}`
        );
    }
    fs.closeSync(fd);
    // On a grid from the south and the west, rows of longitude
    const { lon, lat, latFirst } = grid;
    const nx = lon.length,
        ny = lat.length;
    const southFirst = lat[1] > lat[0];
    const out = new Float32Array(nx * ny);
    let land = 0,
        river = 0;
    for (let j = 0; j < ny; j++) {
        const jj = southFirst ? j : ny - 1 - j;
        for (let i = 0; i < nx; i++) {
            const k = latFirst ? jj * nx + i : i * ny + jj;
            const [m2, s2, k1, o1] = [amp.M2[k], amp.S2[k], amp.K1[k], amp.O1[k]];
            let v = Math.max(m2 + s2, k1 + o1);
            if (Number.isNaN(v)) land++;
            else if (riverTide(m2, s2, k1, o1)) [v, river] = [NaN, river + 1];
            out[j * nx + i] = v;
        }
    }
    console.log(`${land} land cells, ${river} river cells (a tide no sea has): the nearest sea's high water`);
    fillLand(out, nx, ny);
    const step = Math.abs(lon[1] - lon[0]);
    const lon0 = lon[0]; // 0–360 or −180–180: risk-worker's highWaterAt wraps longitudes
    const file = path.basename(values.out).replace(/\.json$/, '.f32');
    fs.writeFileSync(path.join(path.dirname(values.out), file), Buffer.from(out.buffer));
    const meta = {
        format: 'prism-tsunami-highwater/v1',
        source: 'EOT20 (Hart-Davis et al. 2021), max(M2 + S2, K1 + O1), m above mean sea level; land and river cells: nearest sea',
        lon0,
        lat0: Math.min(lat[0], lat[ny - 1]),
        step,
        nx,
        ny,
        file,
    };
    fs.writeFileSync(values.out, JSON.stringify(meta, null, 1));
    let max = 0;
    for (const v of out) if (v > max) max = v;
    console.log(`${values.out}: ${nx} × ${ny}, high water up to ${max.toFixed(2)} m`);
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
