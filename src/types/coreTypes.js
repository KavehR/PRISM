/**
 * coreTypes.js - Registers the core dataset types. Imported by Dataset.js so
 * every page that creates datasets knows them; modules register their own.
 */
import { typeRegistry } from './TypeRegistry.js';
import { zarrStores } from '../data/import/zarrStores.js';
import './volume.js';
import './dem.js';
import './mosaic-source.js';
import './tracks.js';
import './coastlines.js';
import './vector-field.js';
import './vector-features.js';
import './2d-field.js';
import './wms.js';
import './sos.js';
import './particles.js';

/**
 * NetCDF (.nc, .grd …): a stub per file; sniff() reads its header and lists
 * one row per data variable (src/data/import/netcdfImport.js, loaded then).
 */
typeRegistry.registerImporter({
    id: 'netcdf',
    order: 2,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.(nc|nc3|nc4|netcdf|cdf|grd)$/i.test(path)) continue;
            candidates.push({
                id: 'nc:' + path,
                name: file.name,
                type: 'NetCDF — reading…',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F310}', // 🌐
                files: { nc: file },
                checked: false,
                format: 'netcdf-pending',
            });
        }
        return candidates;
    },
    async sniff(c, ctx) {
        const { sniffNetcdf } = await import('../data/import/netcdfImport.js');
        return sniffNetcdf(c, ctx);
    },
    async load(c) {
        const { loadNetcdf } = await import('../data/import/netcdfImport.js');
        return loadNetcdf(c);
    },
});

/**
 * Zarr (a store's folder, format 2 or 3; a zip holding stores): a stub per
 * store or zip; sniff() reads its metadata and lists its rows, gridded
 * variables as NetCDF's or its particle trajectories
 * (src/data/import/zarrImport.js, loaded then); a zip without a store leaves
 * the list.
 */
typeRegistry.registerImporter({
    id: 'zarr',
    order: 2,
    scan(fileMap) {
        const stub = { type: 'Zarr — reading…', icon: '\u{1F9CA}', checked: false, format: 'zarr-pending' }; // 🧊
        const candidates = zarrStores(fileMap).map((store) => ({
            ...stub,
            id: 'zarr:' + (store.root || store.name),
            name: store.name,
            description: `${store.files.size} files`,
            files: { store: store.files },
            _store: store.name,
        }));
        for (const [path, file] of fileMap) {
            if (!/\.zip$/i.test(path)) continue;
            candidates.push({
                ...stub,
                id: 'zarr:' + path,
                name: file.name,
                description: `${(file.size / 1024).toFixed(0)} KB`,
                files: { zip: file },
            });
        }
        return candidates;
    },
    async sniff(c, ctx) {
        const { sniffZarr, sniffZarrZip } = await import('../data/import/zarrImport.js');
        return c.files.zip ? sniffZarrZip(c, ctx) : sniffZarr(c, ctx);
    },
    async load(c) {
        const { loadZarr } = await import('../data/import/zarrImport.js');
        return loadZarr(c);
    },
});

/**
 * GeoTIFF (.tif, .tiff …): a stub per file; sniff() reads its structure and
 * lists one row per band (src/data/import/geotiffImport.js, loaded then).
 */
typeRegistry.registerImporter({
    id: 'geotiff',
    order: 3,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.(tif|tiff|gtif|gtiff)$/i.test(path)) continue;
            candidates.push({
                id: 'tif:' + path,
                name: file.name,
                type: 'GeoTIFF — reading…',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F30D}', // 🌍
                files: { tif: file },
                checked: false,
                format: 'geotiff-pending',
            });
        }
        return candidates;
    },
    async sniff(c, ctx) {
        const { sniffGeotiff } = await import('../data/import/geotiffImport.js');
        return sniffGeotiff(c, ctx);
    },
    async load(c) {
        const { loadGeotiff } = await import('../data/import/geotiffImport.js');
        return loadGeotiff(c);
    },
});
