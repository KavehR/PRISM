/**
 * IHO S-111 file naming and the dataset of IHO S-111 files: a vector field
 * whose grids (one per file) are grouped by forecast period — the windows
 * the grids' own times cover — with producer agency and area read from the
 * file names (IHO S-111 product naming).
 */
import { parseTime } from '../../layers/common.js';

/** Speed unit of IHO S-111 currents: knots (the standard; each file's feature table says so). */
export const S111_SPEED_UNIT = 'kn';

// Organization lookup for IHO country codes
const S111_ORG_MAP = { FR: 'SHOM', GB: 'UKHO', US: 'NOAA', DE: 'BSH', NO: 'NHS', JP: 'JHOD' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;

/**
 * What an S-111 file name says: area and producer agency.
 * Filename: s111_111FR00_YYYYMMDD_YYYYMMDD_AREACODE_dcf2 (111FR00 = SHOM, France)
 * @param {string} name - File name, no extension
 * @returns {{areaCode: string, org: string}}
 */
export function parseS111Filename(name) {
    const parts = String(name || '').split('_');
    if (parts.length < 5) return { areaCode: '', org: '' };
    // Country code: the 2 letters after "111"
    const countryCode = parts[1].slice(3, 5);
    return { areaCode: parts[4] || '', org: S111_ORG_MAP[countryCode] || countryCode || '' };
}

/** A grid's own window: the UTC days of its first and last time, or null. */
function dayWindow(meta) {
    const t = meta?.time || {};
    const times = Array.isArray(t.times) ? t.times : null;
    const first = parseTime(times ? times[0] : t.first);
    const last = parseTime(times ? times[times.length - 1] : t.last);
    if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
    return [Math.floor(first / DAY_MS), Math.floor(last / DAY_MS)];
}

const dateOf = (day) => new Date(day * DAY_MS);
const isoDay = (day) => dateOf(day).toISOString().slice(0, 10);

/** "Jun 1-4", "Jun 9", "May 30-Jun 2" */
function windowLabel([d0, d1]) {
    const a = dateOf(d0);
    const b = dateOf(d1);
    const start = `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}`;
    if (d0 === d1) return start;
    const end =
        a.getUTCMonth() === b.getUTCMonth() ? `${b.getUTCDate()}` : `${MONTHS[b.getUTCMonth()]} ${b.getUTCDate()}`;
    return `${start}-${end}`;
}

/**
 * Outliner hierarchy of IHO S-111 grids: one folder per forecast period —
 * the longest window that holds a grid's own (single-day forecasts join the
 * multi-day window around them); grid i is file i, its eye on.
 * @param {{name: string, meta: Object}[]} grids - In grid order (meta.time first/last or times)
 * @returns {{hierarchy: Object, year: string, org: string}}
 */
export function s111Hierarchy(grids) {
    const windows = grids.map((g) => dayWindow(g.meta));
    // Distinct windows, longest first (then earliest): a grid joins the first holding its own
    const folders = [...new Map(windows.filter(Boolean).map((w) => [w.join('_'), w])).values()].sort(
        (a, b) => b[1] - b[0] - (a[1] - a[0]) || a[0] - b[0]
    );
    const named = grids.map((g) => parseS111Filename(g.name));
    const periods = {};
    grids.forEach((g, i) => {
        const own = windows[i];
        const folder = own && folders.find(([d0, d1]) => d0 <= own[0] && own[1] <= d1);
        const key = folder ? folder.map(isoDay).join('_') : 'unknown';
        // Enriched label: "Jun 1-4 (N) 2025 (SHOM)" — count filled in by the Outliner
        periods[key] ??= {
            label: folder ? windowLabel(folder) : 'Unknown',
            year: folder ? String(dateOf(folder[0]).getUTCFullYear()) : '',
            org: named[i].org,
            layers: [],
        };
        periods[key].layers.push({ layerIndex: i, name: g.name, areaCode: named[i].areaCode, visible: true });
    });
    // Folders in time order
    const ordered = Object.fromEntries(Object.entries(periods).sort(([a], [b]) => a.localeCompare(b)));
    const year = Object.values(ordered)[0]?.year || '';
    return {
        hierarchy: { s111: { label: 'S-111 Surface Currents', periods: ordered } },
        year,
        org: named[0]?.org || '',
    };
}

/**
 * Dataset options of IHO S-111 surface currents: a vector field, one grid
 * per file, in folders by forecast period.
 * @param {{name: string, meta: Object}[]} grids - The files' grids (name, metadata), in order
 * @param {{name?: string, dataSource: Object, localData?: Object, visible?: boolean}} opts
 */
export function s111Dataset(grids, { name, dataSource, localData, visible = false }) {
    const { hierarchy, year, org } = s111Hierarchy(grids);
    return {
        name: name || 'S-111 Surface Currents',
        dataSpec: 'vector-field',
        dataSource,
        dataMetadata: {
            group: 'IHO S-111',
            groupIcon: 'anchor',
            groupFlatten: true,
            description: `${grids.length} layers, Brittany coast`,
            unit: S111_SPEED_UNIT,
        },
        s111Metadata: { hierarchy, year, org, layerCount: grids.length },
        visualization: { visible, opacity: 1 },
        ...(localData && { localData }),
    };
}
