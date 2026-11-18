import { typeRegistry } from './TypeRegistry.js';
import { GROUP_FIELDS, PLANAR_SPHERICAL, elevationEntries, opacityControl, pick } from './common.js';
import { createTrackingBridge } from '../ui/bridges/ControlBridges.js';
import { createTrackLayer, trackRendererOf } from '../layers/TrackLayer.js';
import { createLogger } from '../utils/Logger.js';
import { detectTrackingColumns, detectTrackingColumnsFromHeaders } from '../data/import/csvColumnDetect.js';
import { NEUTRAL_TRACK_PROFILE } from '../data/import/trackProfiles.js';
import { sheetDateText } from '../data/loaders/TrackingDataLoader.js';

const log = createLogger('TracksImport');

// Bytes to read from the head of a CSV for header sniffing. Enough to
// cover a header line and 1-2 data rows even with wide schemas.
const CSV_SNIFF_BYTES = 4096;

// XLSX files above this threshold get a warning log before being parsed —
// SheetJS fully reads into memory, so very large workbooks can OOM the tab.
const XLSX_SIZE_WARN_BYTES = 20 * 1024 * 1024;

// How many rows to pull into the preview table shown in the binding dialog.
const PREVIEW_ROWS = 5;

const RENDER_MODES = [
    { value: 'lines', label: 'Trajectory Lines' },
    { value: 'points', label: 'Points Only' },
    { value: 'fatlines', label: 'Fat Lines' },
];

/** Timed trajectories of tracked individuals. */
typeRegistry.register({
    id: 'tracks',
    label: 'Tracking Data',
    aliases: ['Tracking Data'],
    renderModes: RENDER_MODES,
    projections: PLANAR_SPHERICAL,
    // On the grown globe: its lift over the growth, drawn only inside the data viewport box
    grows: true,
    globeBox: true,
    supportsTimeline: true,
    hover: { priority: 20 },
    tick: true, // screen-space arrows follow the camera
    controls: tracksControls,
    bridge: createTrackingBridge,
    createLayer: createTrackLayer,
    save: saveTracks,
    restore: restoreTracks,
    outliner: {
        order: 2,
        icon: { char: '✈', color: '#ff9f43' },
        // Country → individual folders before the metadata rows.
        tree(ds, rows) {
            if (!ds.trackingMetadata?.hierarchy) return null;
            return { children: [...trackingChildren(ds), ...rows], expanded: false, country: ds.dataMetadata?.country };
        },
        rows: trackingRows,
        toggle: toggleTracks,
    },
    infoRows: trackingRows,
    rawData: trackingRawData,
});

/** The words its import profile uses for groups and individuals (neutral ones by default). */
function trackWords(ds) {
    return { ...NEUTRAL_TRACK_PROFILE.words, ...ds?.trackingMetadata?.profile?.words };
}

/** Folders by group only when the table has a group column (else one unnamed group). */
const grouped = (hierarchy) => Object.keys(hierarchy).some((g) => g !== '');

function trackingRows(ds) {
    const tm = ds.trackingMetadata;
    const h = tm?.hierarchy;
    if (!h) return [];
    const words = trackWords(ds);
    const rows = [];
    if (grouped(h)) rows.push([words.groups, Object.keys(h).length]);
    rows.push([words.individuals, Object.values(h).reduce((sum, arr) => sum + arr.length, 0)]);
    if (tm.qualityFiltered > 0) rows.push(['QF-filtered rows', tm.qualityFiltered]);
    return rows;
}

// The table of a local import travels in the project file: a CSV file as
// its text, a sheet as its header + rows.
const CSV_ASSET = 'tracks.csv';
const TABLE_ASSET = 'tracks.json';

/** Saved source: data location, import settings and what the Outliner shows before the data loads. */
function saveTracks(ds, embed) {
    const local = ds._localData;
    if (local?.text != null) embed(CSV_ASSET, new TextEncoder().encode(local.text));
    else if (local?.rows) embed(TABLE_ASSET, new TextEncoder().encode(JSON.stringify(local)));
    return {
        dataSource: { ...ds.dataSource },
        dataMetadata: pick(ds.dataMetadata, ['bounds', 'description', ...GROUP_FIELDS, 'country']),
        trackingMetadata: pick(ds.trackingMetadata, [
            'profile',
            'columnMapping',
            'qualityFlagColumns',
            'qualityFilterEnabled',
            'hierarchy',
            'individualColors',
            'timeRange',
            'qualityFiltered',
        ]),
    };
}

function restoreTracks({ id, name, type, source, assets }) {
    const options = { id, name, dataSpec: type, ...source };
    const text = (bytes) => new TextDecoder().decode(bytes);
    if (assets?.[CSV_ASSET]) options.localData = { text: text(assets[CSV_ASSET]) };
    else if (assets?.[TABLE_ASSET]) options.localData = JSON.parse(text(assets[TABLE_ASSET]));
    return options;
}

/**
 * Country / individual eye: flips those tracks on the dataset's renderer.
 * @returns {boolean|null} The node's new visibility (null: nothing drawn yet)
 */
function toggleTracks(d) {
    const renderer = trackRendererOf(window.APP, d.datasetId);
    const loader = renderer?.getDataLoader();
    if (!loader) return null;
    if (d.isCountry) {
        const prefix = d.country + '_';
        const anyVisible = Object.entries(loader.dataByIndividual).some(
            ([key, ind]) => key.startsWith(prefix) && ind.visible
        );
        loader.setCountryVisible(d.country, !anyVisible);
        renderer.updatePositions();
        return !anyVisible;
    }
    const individual = loader.dataByIndividual[d.individualKey];
    if (!individual) return null;
    renderer.setIndividualVisible(d.individualKey, !individual.visible);
    return individual.visible;
}

/** Raw Data table: every GPS fix of every individual. */
function trackingRawData(APP, ds) {
    const tr = trackRendererOf(APP, ds?.id);
    if (!tr?.dataLoader?.dataByIndividual) return null;
    const individuals = tr.dataLoader.dataByIndividual;
    // Values a table does not give stay empty
    const cell = (v) => (v == null ? '' : +v.toFixed(1));
    // Units as the import profile names them
    const units = tr.dataLoader.profile?.units || {};
    const label = (name, unit) => (unit ? `${name} (${unit})` : name);

    const columns = [
        { key: 'id', label: 'ID' },
        { key: 'bird', label: trackWords(ds).individual },
        { key: 'datetime', label: 'Date/Time' },
        { key: 'lat', label: 'Lat (°)' },
        { key: 'lon', label: 'Lon (°)' },
        { key: 'alt', label: label('Alt', units.altitude) },
        { key: 'speed', label: label('Speed', units.speed) },
        { key: 'direction', label: 'Direction (°)' },
    ];

    const rows = [];
    let id = 0;
    for (const [key, indiv] of Object.entries(individuals)) {
        for (const [i, rec] of indiv.records.entries()) {
            rows.push({
                id: id++,
                _key: `${key}:${i}`, // its individual and fix (as its hover)
                bird: key,
                datetime: rec.datetime || '',
                lat: +rec.lat.toFixed(4),
                lon: +rec.lon.toFixed(4),
                alt: cell(rec.alt),
                speed: cell(rec.speed),
                direction: cell(rec.direction),
            });
        }
    }
    return { columns, rows, threshold: null };
}

function tracksControls(ds) {
    const range = ds.trackingMetadata.timeRange;
    return [
        ...elevationEntries(),
        // --- Rendering ---
        {
            id: 'render_mode',
            label: 'Render Mode',
            type: 'dropdown',
            group: 'Rendering',
            valueKey: 'visualization.renderMode',
            options: { choices: [...RENDER_MODES] },
            lockable: false,
            default: 'lines',
        },
        opacityControl(1.0),
        // --- Timeline ---
        {
            id: 'time_range',
            label: 'Time Range',
            type: 'dateRange',
            group: 'Timeline',
            valueKey: 'trackingMetadata.timeRange.min,trackingMetadata.timeRange.max',
            options: {
                min: range?.min || 0,
                max: range?.max || Date.now(),
            },
            lockable: false,
            default: [range?.min || 0, range?.max || Date.now()],
        },
    ];
}

/**
 * Group folders of individual tracks (trackingMetadata.hierarchy); the
 * individuals themselves when the table has no group column.
 */
function trackingChildren(ds) {
    const hierarchy = ds.trackingMetadata.hierarchy;
    const colors = ds.trackingMetadata.individualColors || {};
    const words = trackWords(ds);
    const countryNodes = [];

    for (const country in hierarchy) {
        const individuals = hierarchy[country];
        const individualNodes = individuals.map((ind) => ({
            title: `${ind.deviceId || words.individual} (${ind.recordCount} pts)`,
            key: `${ds.id}_${ind.key}`,
            data: {
                datasetId: ds.id,
                individualKey: ind.key,
                isIndividual: true,
                toggle: 'Toggle individual', // eye → outliner.toggle
                color: ind.color || colors[ind.key],
                visible: true,
                treeIcon: { char: '●', color: 'inherit' },
            },
        }));

        countryNodes.push({
            title: `${country} (${individuals.length})`,
            key: `${ds.id}_country_${country}`,
            expanded: false,
            folder: true,
            data: {
                datasetId: ds.id,
                isCountry: true,
                country: country,
                toggle: 'Toggle country',
                treeIcon: { char: '\u{1F4C1}', color: '#ff9f43' },
            },
            children: individualNodes,
        });
    }

    return grouped(hierarchy) ? countryNodes : countryNodes.flatMap((node) => node.children);
}

// ============================================================================
// Import formats: CSV and XLSX trajectory tables
// ============================================================================

/**
 * Dataset options of an imported trajectory table; the dataset holds the
 * table (`localData`) for its layer and for saving.
 * @param {Object} c - Candidate
 * @param {File} file
 * @param {Object} localData - {text} of a CSV file, or {headers, rows} of a sheet
 * @param {string} [sheetName]
 */
function trackDatasetOptions(c, file, localData, sheetName) {
    const label = c.name || file.name;
    const profile = c.profile || NEUTRAL_TRACK_PROFILE;
    const description = [`Imported from ${file.name}`];
    if (sheetName) description.push(`sheet "${sheetName}"`);
    return {
        // Without the "(Sheet)" suffix of extra sheets and the extension
        name: label.replace(/\s*\([^)]*\)\s*$/, '').replace(/\.(csv|xlsx?)$/i, ''),
        dataSpec: 'tracks',
        dataSource: { type: localData.rows ? 'xlsx' : 'csv', path: label },
        // Read by the profile picked for it (neutral by default); its group and group icon in the Outliner
        dataMetadata: { description: description.join(', '), group: profile.group, groupIcon: profile.groupIcon },
        trackingMetadata: {
            profile,
            columnMapping: { ...c.columnMap },
            qualityFlagColumns: c.qualityFlagColumns || [],
            qualityFilterEnabled: !!c.qualityFilterEnabled,
        },
        visualization: { visible: true },
        localData,
    };
}

/**
 * CSV — tracking trajectory binding (V1).
 * Stub candidates only; sniff() reads the header + first row and runs
 * detectTrackingColumns() to classify each file.
 */
typeRegistry.registerImporter({
    id: 'csv',
    order: 3,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.csv$/i.test(path)) continue;
            candidates.push({
                id: 'csv:' + path,
                name: file.name,
                type: 'CSV — sniffing…',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F4C4}', // 📄
                files: { csv: file },
                checked: false,
                format: 'csv-pending',
            });
        }
        return candidates;
    },
    // Read the head, run column detection, fill in type / description /
    // columnMap / preview. Tracking-eligible CSVs become enabled candidates
    // with format='csv-tracking'; unrecognized schemas need manual binding.
    async sniff(c) {
        try {
            const file = c.files.csv;
            const head = await file.slice(0, CSV_SNIFF_BYTES).text();
            const detection = detectTrackingColumns(head);

            c._detection = detection;
            c.headerPreview = detection.headers || [];
            c.qualityFlagColumns = detection.qualityFlagColumns || [];

            // Grab a preview slice — first 5 data rows after header — for
            // the binding dialog's preview table. Keeps parsing trivial
            // (reuse the same delimiter + splitter the loader uses).
            c._previewRows = csvPreview(head, detection);

            if (detection.kind === 'tracking') {
                c.format = 'csv-tracking';
                c.type = 'CSV — Tracking';
                c.icon = NEUTRAL_TRACK_PROFILE.words.icon;
                c.columnMap = detection.columnMap;
                c.checked = true;
                c.qualityFilterEnabled = c.qualityFlagColumns.length > 0;
                const sizeKB = (file.size / 1024).toFixed(0);
                const cols = detection.headers.length;
                const qfBit = c.qualityFlagColumns.length ? `, QF: ${c.qualityFlagColumns.slice(0, 3).join('/')}` : '';
                c.description = `${sizeKB} KB, ${cols} columns, delimiter "${detection.delimiter}"${qfBit}`;
            } else {
                c.format = 'csv-bindable';
                c.needsBinding = true;
                c.type = 'CSV — bind columns';
                c.disabled = false;
                c.checked = false;
                c.description = detection.reason
                    ? `${detection.reason} — click "Bind columns…" to pick manually`
                    : 'Schema unrecognized — click "Bind columns…" to pick manually';
            }
        } catch (err) {
            log.warn(`CSV sniff failed for ${c.name}:`, err);
            c.format = 'csv-other';
            c.type = 'CSV (unreadable)';
            c.disabled = true;
            c.checked = false;
            c.description = 'Could not read CSV header';
        }
    },
    // The host adds the dataset; its layer parses the text with the column map.
    async load(c) {
        if (c.format !== 'csv-tracking') return null;
        const file = c.files.csv;
        return { candidate: c, format: c.format, dataset: trackDatasetOptions(c, file, { text: await file.text() }) };
    },
});

/**
 * Pull the first 5 non-header rows out of the CSV head for the binding
 * dialog's preview table. Uses the same delimiter the detector picked,
 * and the same simple `split` scheme as TrackingDataLoader — good
 * enough for preview, not a full RFC 4180 parser.
 */
function csvPreview(csvHead, detection) {
    if (!detection || !detection.delimiter) return [];
    const lines = csvHead.split(/\r?\n/).filter((l) => l.trim().length > 0);
    return lines
        .slice(1, 1 + PREVIEW_ROWS)
        .map((ln) => ln.split(detection.delimiter).map((v) => v.replace(/^"|"$/g, '').trim()));
}

/**
 * XLS / XLSX — one `xlsx-pending` stub per file; sniff() reads the workbook
 * via SheetJS (ctx.xlsx(), lazily loaded) and fans each sheet out into its
 * own candidate (id: `xlsx:file.xlsx#SheetName`).
 */
typeRegistry.registerImporter({
    id: 'xlsx',
    order: 6,
    scan(fileMap) {
        const candidates = [];
        for (const [path, file] of fileMap) {
            if (!/\.xlsx?$/i.test(path)) continue;
            candidates.push({
                id: 'xlsx:' + path,
                name: file.name,
                type: 'XLSX — sniffing…',
                description: `${(file.size / 1024).toFixed(0)} KB`,
                icon: '\u{1F4D1}', // 📑
                files: { xlsx: file },
                checked: false,
                format: 'xlsx-pending',
            });
        }
        return candidates;
    },
    // Parse the workbook, fan out one candidate per sheet. Each sheet runs
    // through detectTrackingColumnsFromHeaders; recognized sheets become
    // `xlsx-tracking`, others land as bindable (manual column picker) unless
    // the header row is missing entirely. The original `xlsx-pending`
    // candidate is mutated to represent the first sheet; additional sheets
    // are pushed to ctx.appendAfter.
    async sniff(c, ctx) {
        try {
            const file = c.files.xlsx;
            if (file.size > XLSX_SIZE_WARN_BYTES) {
                log.warn(
                    `Large XLSX file (${(file.size / 1024 / 1024).toFixed(1)} MB) — ` +
                        `parsing into memory; watch for tab OOM on low-memory machines.`
                );
            }
            const XLSX = await ctx.xlsx();
            const buf = await file.arrayBuffer();
            const wb = XLSX.read(buf, { type: 'array', cellDates: true });
            const sheetNames = wb.SheetNames || [];
            if (sheetNames.length === 0) {
                c.format = 'xlsx-other';
                c.type = 'XLSX (empty workbook)';
                c.disabled = true;
                c.checked = false;
                c.description = 'No sheets found in workbook';
                return;
            }
            for (let i = 0; i < sheetNames.length; i++) {
                const sheetName = sheetNames[i];
                const sheet = wb.Sheets[sheetName];
                const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
                // Target candidate: mutate the first one in-place, create
                // siblings for sheets 2..N.
                const target =
                    i === 0
                        ? c
                        : {
                              id: `${c.id}#${sheetName}`,
                              name: `${c.name} (${sheetName})`,
                              files: { xlsx: file },
                              icon: '\u{1F4D1}',
                              checked: false,
                          };
                target._sheetName = sheetName;
                target._sheetRows = rows; // cached for import — avoids re-parse
                applyXlsxSheetDetection(target, rows, sheetName);
                if (i > 0) ctx.appendAfter.push(target);
            }
        } catch (err) {
            log.warn(`XLSX sniff failed for ${c.name}:`, err);
            c.format = 'xlsx-other';
            c.type = 'XLSX (unreadable)';
            c.disabled = true;
            c.checked = false;
            c.description = err.message ? `Parse error: ${err.message}` : 'Could not read workbook';
        }
    },
    // The sheet's rows (cached on c._sheetRows by sniff so it is not
    // re-parsed) become the dataset's table; its layer reads them.
    async load(c, ctx) {
        if (c.format !== 'xlsx-tracking') return null;
        const rowsRaw = c._sheetRows || (await readXlsxSheet(c, ctx));
        if (!rowsRaw || rowsRaw.length < 2) {
            throw new Error(`Sheet "${c._sheetName}" has no data rows`);
        }
        const headers = rowsRaw[0].map((h) => String(h ?? '').trim());
        // Date cells as the date-time they show: the table the dataset holds (and saves) reads the same again
        const sheetCell = (cell) => (cell instanceof Date ? sheetDateText(cell) : cell);
        const rows = rowsRaw.slice(1).map((row) => row.map(sheetCell));
        const table = { headers, rows };
        return { candidate: c, format: c.format, dataset: trackDatasetOptions(c, c.files.xlsx, table, c._sheetName) };
    },
});

/** Populate detection fields on a per-sheet candidate (sheet 0 in place, or a sibling). */
function applyXlsxSheetDetection(target, rows, sheetName) {
    if (!rows || rows.length === 0) {
        target.format = 'xlsx-other';
        target.type = `XLSX — ${sheetName} (empty)`;
        target.disabled = true;
        target.checked = false;
        target.description = 'Sheet has no rows';
        return;
    }
    const rawHeaders = rows[0].map((h) => String(h ?? '').trim());
    const headers = rawHeaders.filter((h) => h.length > 0);
    if (headers.length < 2) {
        target.format = 'xlsx-bindable';
        target.needsBinding = true;
        target.type = `XLSX — ${sheetName}`;
        target.disabled = false;
        target.checked = false;
        target.headerPreview = headers;
        target._previewRows = rows.slice(1, 1 + PREVIEW_ROWS);
        target.description = 'No header row detected — click "Bind columns…" to pick manually';
        target._detection = { kind: 'unknown', reason: 'No header row', qualityFlagColumns: [] };
        return;
    }

    const detection = detectTrackingColumnsFromHeaders(headers);
    target._detection = detection;
    target.headerPreview = headers;
    target._previewRows = rows.slice(1, 1 + PREVIEW_ROWS);
    target.qualityFlagColumns = detection.qualityFlagColumns || [];

    const dataRowCount = rows.length - 1;
    if (detection.kind === 'tracking') {
        target.format = 'xlsx-tracking';
        target.type = 'XLSX — Tracking';
        target.icon = NEUTRAL_TRACK_PROFILE.words.icon;
        target.columnMap = detection.columnMap;
        target.qualityFilterEnabled = target.qualityFlagColumns.length > 0;
        target.checked = true;
        target.disabled = false;
        const qfBit = target.qualityFlagColumns.length
            ? `, QF: ${target.qualityFlagColumns.slice(0, 3).join('/')}`
            : '';
        target.description = `${sheetName}: ${dataRowCount} rows, ${headers.length} columns${qfBit}`;
    } else {
        target.format = 'xlsx-bindable';
        target.needsBinding = true;
        target.type = `XLSX — ${sheetName} (bind columns)`;
        target.disabled = false;
        target.checked = false;
        target.description = detection.reason
            ? `${detection.reason} — click "Bind columns…" to pick manually`
            : 'Schema unrecognized — click "Bind columns…" to pick manually';
    }
}

/**
 * Read an XLSX sheet on demand. Fallback for the rare case where the sniff
 * pass didn't cache _sheetRows (e.g. a bound candidate that was manually
 * promoted). Uses the same SheetJS options as the sniff path.
 */
async function readXlsxSheet(c, ctx) {
    const XLSX = await ctx.xlsx();
    const buf = await c.files.xlsx.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', cellDates: true });
    const sheetName = c._sheetName || wb.SheetNames[0];
    return XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '', blankrows: false });
}
