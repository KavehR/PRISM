/**
 * IHO surfaces as 2-D fields: names, groups, icons, ramps and relief of the
 * IHO products. The core 2-D field type draws them.
 */
import { BATHYMETRY_STOPS, WATER_LEVEL_STOPS } from '../../utils/gradientRamp.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Dataset options of an S-102 bathymetric surface (depths, positive down).
 * @param {{name?: string, description?: string, dataSource: Object, localData?: Object, visible?: boolean}} opts
 */
export function s102Dataset({ name, description, dataSource, localData, visible = false }) {
    return {
        name: name || 'S-102 Bathymetry',
        dataSpec: '2d-field',
        dataSource,
        dataMetadata: {
            group: 'IHO S-102',
            groupIcon: 'anchor',
            groupFlatten: true,
            description: description || '',
            unit: 'm',
            icon: { char: '⚓', color: '#4fc3f7' },
        },
        fieldMetadata: { relief: 'depth', gradientStops: BATHYMETRY_STOPS.map((s) => ({ ...s })) },
        visualization: { visible, opacity: 1 },
        ...(localData && { localData }),
    };
}

/**
 * Dataset options of an S-104 water level: one grid per file (its area,
 * in a folder per prediction period), heights over time (positive up).
 * @param {{name: string, meta: Object}[]} files - File names (no extension) and metadata, in order
 * @param {{name?: string, dataSource: Object, localData?: Object, visible?: boolean}} opts
 */
export function s104Dataset(files, { name, dataSource, localData, visible = false }) {
    let min = Infinity;
    let max = -Infinity;
    for (const { meta } of files) {
        min = Math.min(min, ihoTime(meta.time?.first));
        max = Math.max(max, ihoTime(meta.time?.last));
    }
    return {
        name: name || 'S-104 Water Level',
        dataSpec: '2d-field',
        dataSource,
        dataMetadata: {
            group: 'IHO S-104',
            groupIcon: 'anchor',
            groupFlatten: true,
            description: `${files.length} layers, tidal prediction`,
            unit: 'm',
            icon: { char: '⚓', color: '#81d4fa' },
        },
        fieldMetadata: {
            relief: 'height',
            gradientStops: WATER_LEVEL_STOPS.map((s) => ({ ...s })),
            timeRange: max > min ? { min, max } : null,
            tiles: files.map(({ name }) => s104Tile(name)),
        },
        // The former ramp texture's alpha (210/255) times its 0.85
        visualization: { visible, opacity: 0.7 },
        ...(localData && { localData }),
    };
}

/** Area and prediction period of an S-104 file: s104_<producer>_<start>-<end>_<area>_… */
export function s104Tile(fileName) {
    const m = fileName.match(/^s104_[^_]+_\d{4}(\d{2})(\d{2})-\d{6}(\d{2})_([^_]+)/);
    if (!m) return { name: fileName };
    const [, month, startDay, endDay, area] = m;
    return { name: area, group: `${MONTHS[+month - 1]} ${+startDay}-${+endDay}` };
}

/** Epoch ms of an IHO time stamp (20251201T000000Z). */
function ihoTime(t) {
    const m = typeof t === 'string' && t.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}
