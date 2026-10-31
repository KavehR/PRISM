/**
 * zarrImport.js - Zarr stores in the Import Data panel (the importer of
 * types/coreTypes.js loads this module once a store is picked). A store's
 * gridded variables are rows as a NetCDF file's are (netcdfImport.js: a 3-D
 * volume or a 2-D field each, Subset…), their frames read chunk by chunk:
 * only the chunks a frame touches. A store of particle trajectories
 * (OceanParcels' layout: lon, lat, time over trajectory × obs) is one row,
 * a particles dataset holding the store. A zip's stores (zarr-python's
 * ZipStore, a .zarr folder zipped) are read in place (zipEntries.js).
 *
 * @license MIT
 */
import { ZarrReader, localZarrStore } from '../decoders/ZarrReader.js';
import { zipEntries } from '../decoders/zipEntries.js';
import { gridRows, netcdfDataset } from './netcdfImport.js';
import { zarrStores } from './zarrStores.js';

const GROUP = Object.freeze({ group: 'Imported Zarr', groupIcon: 'globe' });
const ICON = '\u{1F9CA}'; // 🧊
const MAX_FIELDS = 8; // values a particle's tooltip shows, at most
// Particle variables that are not values it carries
const NOT_CARRIED = new Set(['lon', 'lat', 'z', 'time', 'alive', 'trajectory', 'obs']);

/** @returns {boolean} Whether a store holds particle trajectories: lon, lat and time over the same two dimensions */
function holdsTrajectories(zr) {
    const [lon, lat, time] = ['lon', 'lat', 'time'].map((name) => zr.variable(name));
    const same = (v) => v?.dims.length === 2 && v.dims.join() === lon?.dims.join();
    return same(lon) && same(lat) && same(time);
}

/**
 * Import Data: the rows of the candidate's store, the candidate becoming the
 * first (ctx.appendAfter takes the others); the first importable one ticked.
 * @param {Object} c - The store's candidate (types/coreTypes.js scan)
 * @param {{appendAfter: Object[]}} ctx
 */
export async function sniffZarr(c, ctx) {
    const unread = { format: 'zarr', disabled: true, checked: false };
    let zr;
    let rows = [];
    try {
        zr = await ZarrReader.open(localZarrStore(c.files.store));
        if (holdsTrajectories(zr)) {
            const [count, records] = zr.variable('lon').shape;
            Object.assign(c, {
                type: 'Zarr — particle trajectories',
                description: `${count} particles, ${records} records each`,
                icon: ICON,
                format: 'zarr-particles',
                checked: true,
                disabled: false,
                _zarr: zr,
            });
            return;
        }
        rows = await gridRows(zr);
    } catch (err) {
        Object.assign(c, unread, { type: 'Zarr — not read', description: err.message });
        return;
    }
    if (!rows.length) {
        Object.assign(c, unread, { type: 'Zarr — no gridded variables' });
        return;
    }
    const ticked = rows.findIndex((r) => r.kind);
    rows.forEach((row, i) => {
        const target = i === 0 ? c : { files: c.files, _store: c._store };
        Object.assign(target, {
            id: `${c.id.split('#')[0]}#${row.variable}`,
            name: `${row.variable} — ${c._store}`,
            type: row.kind === 'volume' ? 'Zarr — 3-D volumes' : row.kind ? 'Zarr — 2-D fields' : 'Zarr — not read',
            description: row.kind ? row.description : `${row.label}: ${row.reason}`,
            icon: ICON,
            format: 'zarr',
            checked: i === ticked,
            disabled: !row.kind,
            // A gridded row as a NetCDF one (Subset…)
            _netcdf: { nc: zr, row },
        });
        if (i > 0) ctx.appendAfter.push(target);
    });
}

/**
 * Import Data: the rows of a zip's stores, the candidate becoming the first
 * store's (ctx.appendAfter takes the others); a zip holding none, or no zip,
 * leaves the list.
 * @param {Object} c - The zip's candidate (types/coreTypes.js scan)
 * @param {{appendAfter: Object[]}} ctx
 */
export async function sniffZarrZip(c, ctx) {
    let stores = [];
    try {
        const entries = await zipEntries(c.files.zip);
        // A store at the zip's root (ZipStore) is named after it
        entries.folder = c.name.replace(/\.zip$/i, '');
        stores = zarrStores(entries);
    } catch {
        // Not a zip it can read
    }
    if (!stores.length) {
        c.drop = true;
        return;
    }
    const zipId = c.id;
    for (const [i, store] of stores.entries()) {
        const target = i === 0 ? c : {};
        Object.assign(target, {
            id: store.root ? `${zipId}/${store.root}` : zipId,
            name: store.name,
            description: `${store.files.size} files`,
            icon: ICON,
            files: { store: store.files },
            _store: store.name,
        });
        if (i > 0) ctx.appendAfter.push(target);
        await sniffZarr(target, ctx);
    }
}

/**
 * Import Data: the dataset of a ticked row.
 * @returns {Promise<Object|null>} null: not importable as it stands
 */
export async function loadZarr(c) {
    if (c.format === 'zarr-particles') {
        return { candidate: c, format: c.format, dataset: await particleDataset(c) };
    }
    const found = c._netcdf;
    if (c.format !== 'zarr' || !found?.row.kind) return null;
    const dataset = await netcdfDataset(found.nc, found.row, c._store, { format: 'zarr', group: GROUP });
    return { candidate: c, format: c.format, dataset };
}

/** A particles dataset holding the store's files (its layer reads them; a project file embeds them) */
async function particleDataset(c) {
    const store = {};
    for (const [key, file] of c.files.store) store[key] = new Uint8Array(await file.arrayBuffer());
    const fields = c._zarr.variables
        .filter((v) => v.dims.length === 2 && !NOT_CARRIED.has(v.name) && /float|double/.test(v.type))
        .slice(0, MAX_FIELDS)
        .map((v) => ({ name: v.name, label: v.attributes.long_name || v.name, unit: unitOf(v) }));
    return {
        name: c._store.replace(/\.zarr$/i, ''),
        dataSpec: 'particles',
        dataSource: { type: 'zarr', path: c._store },
        dataMetadata: { description: `Particle trajectories read from ${c._store}`, ...GROUP },
        particleMetadata: { fields },
        // Drawn at full strength (a dataset's own default is 0.8)
        visualization: { visible: true, opacity: 1 },
        localData: { store },
    };
}

/** A variable's units, none when its file says "unknown" */
function unitOf(v) {
    const units = typeof v.attributes.units === 'string' ? v.attributes.units.trim() : '';
    return units === 'unknown' ? '' : units;
}
