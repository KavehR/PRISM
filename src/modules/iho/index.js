/**
 * IHO module: IHO S-100 format knowledge (S-102 bathymetry, S-104 water
 * level, S-111 surface currents). Rendering stays in the core types.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { s102Dataset } from './surfaces.js';

/**
 * PRISM intermediate format from tools/s100_convert.py / s102_convert.py:
 * a .json (with a `format` field) + its paired .bin. The file name gives a
 * first guess; sniff() reads the JSON to confirm the format.
 */
typeRegistry.registerImporter({
    id: 'iho-intermediate',
    order: 0,
    scan(fileMap) {
        const FORMAT_INFO = {
            s102: { type: 'S-102 Bathymetry', icon: '\u{1F30A}' }, // 🌊
            s111: { type: 'S-111 Surface Current', icon: '\u{1F300}' }, // 🌀
            s104: { type: 'S-104 Water Level', icon: '\u{1F30A}' }, // 🌊
        };
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!path.endsWith('.json')) continue;
            const binPath = path.replace('.json', '.bin');
            const binFile = fileMap.get(binPath);
            if (!binFile) continue;
            // Format will be validated async; use filename hint for initial type
            const name = file.name.replace('.json', '');
            let hintFormat = 's102';
            if (name.startsWith('s111')) hintFormat = 's111';
            else if (name.startsWith('s104')) hintFormat = 's104';
            const info = FORMAT_INFO[hintFormat] || { type: 'Unknown', icon: '\u{1F4C4}' };
            candidates.push({
                id: hintFormat + ':' + path,
                name,
                type: info.type,
                description: `${file.name} + .bin`,
                icon: info.icon,
                files: { json: file, bin: binFile },
                checked: hintFormat === 's102', // S-102 auto-checked, others unchecked
                format: hintFormat,
            });
        }
        return candidates;
    },
    async sniff(c) {
        try {
            const text = await c.files.json.text();
            const meta = JSON.parse(text);
            if (!meta.format) {
                c.disabled = true;
                c.type = 'JSON (unknown)';
                return;
            }

            c.format = meta.format;
            c._meta = meta;

            if (meta.format === 's102') {
                c.type = 'S-102 Bathymetry';
                c.description =
                    `${meta.grid.nLon}x${meta.grid.nLat}, ` +
                    `depth [${meta.depth.min.toFixed(1)}, ${meta.depth.max.toFixed(1)}]m, ` +
                    `${(meta.depth.coverage * 100).toFixed(0)}% coverage`;
                c.checked = true;
            } else if (meta.format === 's111') {
                c.type = 'S-111 Surface Current';
                c.icon = '\u{1F300}';
                c.description =
                    `${meta.grid.nLon}x${meta.grid.nLat}, ${meta.time.steps} steps, ` +
                    `max ${meta.speed.max.toFixed(1)} m/s`;
            } else if (meta.format === 's104') {
                c.type = 'S-104 Water Level';
                c.description =
                    `${meta.grid.nLon}x${meta.grid.nLat}, ${meta.time.steps} steps, ` +
                    `height [${meta.height.min.toFixed(1)}, ${meta.height.max.toFixed(1)}]m`;
            }
        } catch {
            c.checked = false;
            c.disabled = true;
        }
    },
    // S-102: a 2-D field dataset holding its grid (saving embeds it).
    async load(c) {
        const files = { jsonFile: c.files.json, binFile: c.files.bin };
        let result;
        if (c.format === 's102') {
            const { loadS102 } = await import('./S102Loader.js');
            const { meta, data } = await loadS102(files);
            const dataset = s102Dataset({
                name: c.name,
                description: `${meta.grid.nLon}×${meta.grid.nLat}`,
                dataSource: { type: 'file', format: 's102', files: [c.files.json.name, c.files.bin.name] },
                localData: { tiles: [{ meta, data }] },
                visible: true,
            });
            return { candidate: c, format: 's102', dataset };
        } else if (c.format === 's104') {
            const { loadS104 } = await import('./S104Loader.js');
            result = await loadS104(files);
        } else if (c.format === 's111') {
            const { loadS111 } = await import('./S111Loader.js');
            result = await loadS111(files);
        } else {
            return null;
        }
        return { candidate: c, ...result };
    },
});

/** Raw HDF5 S-100 files: listed, not importable (need tools/s102_convert.py). */
typeRegistry.registerImporter({
    id: 'hdf5',
    order: 1,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.h5$/i.test(path)) continue;
            let type = 'HDF5 Data';
            const name = file.name;
            if (/^102/.test(name)) type = 'S-102 Bathymetry (HDF5)';
            else if (/^104/.test(name)) type = 'S-104 Water Level (HDF5)';
            else if (/^111/.test(name)) type = 'S-111 Surface Current (HDF5)';
            candidates.push({
                id: 'hdf5:' + path,
                name,
                type,
                description: `${(file.size / 1024).toFixed(0)} KB — requires conversion (use tools/s102_convert.py)`,
                icon: '\u{1F4CA}', // 📊
                files: { h5: file },
                checked: false,
                format: 'hdf5',
                disabled: true, // not yet importable — needs h5wasm or server-side conversion
            });
        }
        return candidates;
    },
});
