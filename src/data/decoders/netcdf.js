/**
 * netcdf.js - A NetCDF file opened whatever its format, told by its first
 * bytes (not its name: a .grd may be a Surfer grid): NetCDF-3 through
 * NetCDF3Reader; NetCDF-4, an HDF5 file, through NetCDF4Reader (h5wasm in a
 * background worker).
 *
 * @license MIT
 */
import { NetCDF3Reader } from './NetCDF3Reader.js';
import { NetCDF4Reader } from './NetCDF4Reader.js';

const HDF5_SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
// The HDF5 superblock starts the file or follows a user block of 512, 1024, 2048… bytes
const HDF5_OFFSETS = [0, 512, 1024, 2048];

/**
 * @param {Blob} blob - A File or Blob
 * @returns {Promise<'netcdf3'|'hdf5'|null>} null: neither
 */
export async function netcdfFormat(blob) {
    const head = new Uint8Array(await blob.slice(0, 2048 + HDF5_SIGNATURE.length).arrayBuffer());
    if (head[0] === 0x43 && head[1] === 0x44 && head[2] === 0x46 && [1, 2, 5].includes(head[3])) return 'netcdf3';
    if (HDF5_OFFSETS.some((o) => HDF5_SIGNATURE.every((b, i) => head[o + i] === b))) return 'hdf5';
    return null;
}

/**
 * A reader of the file: `format`, `dimensions`, `variables`, `attributes`,
 * `variable(name)`, `read(name, window, Out)` (NetCDF3Reader's interface).
 * @param {Blob} blob
 * @returns {Promise<NetCDF3Reader|NetCDF4Reader>}
 */
export async function openNetCDF(blob) {
    const format = await netcdfFormat(blob);
    if (format === 'netcdf3') return NetCDF3Reader.open(blob);
    if (format === 'hdf5') return NetCDF4Reader.open(blob);
    throw new Error('Not a NetCDF file');
}
