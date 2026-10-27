/**
 * coreTypes.js - Registers the core dataset types. Imported by Dataset.js so
 * every page that creates datasets knows them; modules register their own.
 */
import { typeRegistry } from './TypeRegistry.js';
import './volume.js';
import './dem.js';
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
