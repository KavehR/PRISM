/**
 * IHO module: IHO S-100 format knowledge (S-102 bathymetry, S-104 water
 * level, S-111 surface currents). Rendering stays in the core types.
 */
import { typeRegistry } from '../../types/TypeRegistry.js';
import { s102Dataset, s104Dataset, s104Tile } from './surfaces.js';
import { S111_SPEED_UNIT, s111Dataset, s111Hierarchy } from './s111.js';

/** A file's name without its folder and extension. */
function stem(path) {
    return path.slice(path.lastIndexOf('/') + 1).replace(/\.json$/i, '');
}

// What IHO files say, for datasets saved by their files alone: S-111
// speeds in knots, forecast-period folders from the grids' own times (once
// read), producer and area from their names; S-104 areas and periods from
// their names.
typeRegistry.registerFormat({
    id: 's111',
    grids(dataset, grids) {
        dataset.dataMetadata.unit ||= grids[0]?.meta?.speed?.unit || S111_SPEED_UNIT;
        const md = dataset.s111Metadata;
        if (Object.keys(md.hierarchy || {}).length) return;
        Object.assign(md, s111Hierarchy(grids));
    },
});
typeRegistry.registerFormat({
    id: 's104',
    complete(options) {
        const fm = (options.fieldMetadata ??= {});
        const files = options.dataSource?.files;
        if (fm.tiles || !Array.isArray(files)) return;
        fm.tiles = files.map((f) => s104Tile(stem(f)));
    },
});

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
                    `max ${meta.speed.max.toFixed(1)} ${meta.speed.unit || S111_SPEED_UNIT}`;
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
    // S-102: a 2-D field dataset holding its grid (saving embeds it);
    // S-104 and S-111: one grid per file, combined below.
    async load(c) {
        const files = { jsonFile: c.files.json, binFile: c.files.bin };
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
            const { meta, data } = await loadS104(files);
            return { candidate: c, format: 's104', grid: { name: c.name, meta, data } };
        } else if (c.format === 's111') {
            const { loadS111 } = await import('./S111Loader.js');
            const { meta, speed, direction } = await loadS111(files);
            return { candidate: c, format: 's111', grid: { name: c.name, meta, speed, direction } };
        }
        return null;
    },
    // The S-104 files of one import are one dataset with a grid each; so are the S-111 files.
    combine(results) {
        const out = results.filter((r) => r.format !== 's104' && r.format !== 's111');
        const s104 = results.filter((r) => r.format === 's104').map((r) => r.grid);
        if (s104.length) {
            const dataset = s104Dataset(s104, {
                dataSource: { type: 'file', format: 's104', files: s104.map((g) => g.name) },
                localData: { tiles: s104.map(({ meta, data }) => ({ meta, data })) },
                visible: true,
            });
            out.push({ candidate: results.find((r) => r.format === 's104').candidate, format: 's104', dataset });
        }
        const s111 = results.filter((r) => r.format === 's111').map((r) => r.grid);
        if (s111.length) {
            const names = s111.map((g) => g.name);
            const dataset = s111Dataset(s111, {
                dataSource: { type: 'file', format: 's111', files: names },
                localData: { grids: s111 },
                visible: true,
            });
            out.push({ candidate: results.find((r) => r.format === 's111').candidate, format: 's111', dataset });
        }
        return out;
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
