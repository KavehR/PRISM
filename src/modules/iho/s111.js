/**
 * IHO S-111 file naming and the dataset of IHO S-111 files: a vector field
 * whose grids (one per file) are grouped by forecast period, with producer
 * agency and year read from the file names.
 */

// Organization lookup for IHO country codes
const S111_ORG_MAP = { FR: 'SHOM', GB: 'UKHO', US: 'NOAA', DE: 'BSH', NO: 'NHS', JP: 'JHOD' };

/**
 * Parse an S-111 file name for Outliner grouping.
 * Filename: s111_111FR00_YYYYMMDD_YYYYMMDD_AREACODE_dcf2
 * Period: multi-day ranges (Jun 1-4, 5-8, 9-12), single-day = daily within period
 * Organization derived from IHO country code in filename (111FR00 = SHOM, France)
 */
export function parseS111Filename(candidateName) {
    // e.g. "s111_111FR00_20250601_20250604_3GHINB00_dcf2"
    if (!candidateName || candidateName.split('_').length < 5) {
        return {
            periodKey: 'unknown',
            periodLabel: 'Unknown',
            areaCode: '',
            startDate: '',
            endDate: '',
            year: '',
            org: '',
        };
    }
    const parts = candidateName.split('_');
    // parts: [s111, 111FR00, startDate, endDate, areaCode, dcf2]
    const producerCode = parts[1] || ''; // e.g. "111FR00"
    const startDate = parts[2] || '';
    const endDate = parts[3] || '';
    const areaCode = parts[4] || '';

    // Extract country code (2 letters after "111") and map to organization
    const countryCode = producerCode.slice(3, 5);
    const org = S111_ORG_MAP[countryCode] || countryCode || '';

    // Extract year from startDate
    const year = startDate.slice(0, 4) || '';

    // Determine date period — use the end date to group multi-day forecasts
    let periodKey, periodLabel;
    if (endDate <= '20250604') {
        periodKey = 'jun1_4';
        periodLabel = 'Jun 1-4';
    } else if (endDate <= '20250608') {
        periodKey = 'jun5_8';
        periodLabel = 'Jun 5-8';
    } else {
        periodKey = 'jun9_12';
        periodLabel = 'Jun 9-12';
    }
    // Single-day files (start == end) belong to the period containing that date
    if (startDate === endDate) {
        const day = parseInt(startDate.slice(6, 8));
        if (day <= 4) {
            periodKey = 'jun1_4';
            periodLabel = 'Jun 1-4';
        } else if (day <= 8) {
            periodKey = 'jun5_8';
            periodLabel = 'Jun 5-8';
        } else {
            periodKey = 'jun9_12';
            periodLabel = 'Jun 9-12';
        }
    }

    return { periodKey, periodLabel, areaCode, startDate, endDate, year, org };
}

/**
 * Outliner hierarchy of IHO S-111 files (one group per forecast period, no
 * tier nesting): grid i is file i, its eye on.
 * @param {string[]} names - File names (no extension), in grid order
 * @returns {{hierarchy: Object, year: string, org: string}}
 */
export function s111Hierarchy(names) {
    const parsed = names.map((name) => parseS111Filename(name || ''));
    const year = parsed[0]?.year || '';
    const org = parsed[0]?.org || '';
    // { s111: { label: "S-111 Surface Currents", periods: { jun1_4: { label, layers[] } } } }
    const periods = {};
    names.forEach((name, i) => {
        const { periodKey, periodLabel, areaCode } = parsed[i];
        // Enriched label: "Jun 1-4 (N) 2025 (SHOM)" — count filled in by the Outliner
        if (!periods[periodKey]) periods[periodKey] = { label: periodLabel, year, org: parsed[i].org, layers: [] };
        periods[periodKey].layers.push({ layerIndex: i, name, areaCode, visible: true });
    });
    return { hierarchy: { s111: { label: 'S-111 Surface Currents', periods } }, year, org };
}

/**
 * Dataset options of IHO S-111 surface currents: a vector field, one grid
 * per file, in folders by forecast period.
 * @param {string[]} names - File names (no extension), in grid order
 * @param {{name?: string, dataSource: Object, localData?: Object, visible?: boolean}} opts
 */
export function s111Dataset(names, { name, dataSource, localData, visible = false }) {
    const { hierarchy, year, org } = s111Hierarchy(names);
    return {
        name: name || 'S-111 Surface Currents',
        dataSpec: 'vector-field',
        dataSource,
        dataMetadata: { group: 'IHO S-111', description: `${names.length} layers, Brittany coast` },
        s111Metadata: { hierarchy, year, org, layerCount: names.length },
        visualization: { visible, opacity: 1 },
        ...(localData && { localData }),
    };
}
