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
import './wfs.js';
import './wcs.js';
import './s102.js';
import './s104.js';

/** NetCDF (.nc, .grd): listed but not importable yet. */
typeRegistry.registerImporter({
    id: 'netcdf',
    order: 2,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.(nc|grd)$/i.test(path)) continue;
            candidates.push({
                id: 'nc:' + path,
                name: file.name,
                type: 'NetCDF',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F310}', // 🌐
                files: { nc: file },
                checked: false,
                format: 'netcdf',
                disabled: true,
            });
        }
        return candidates;
    },
});
