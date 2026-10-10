/**
 * H08: tracks tables are read by an import profile. The Yelkouan rules are
 * data (data/import-profiles/hms-seabirds.json: columns, DD/MM/YYYY HH:mm
 * times in UTC, the Crimea artefact boxes, altitude 0–30 m, group 'CIESM
 * HMS', words Country / Bird); new imports are read neutrally (bound columns
 * only — no column-0 fallback —, naive times in UTC, nothing excluded or
 * clamped, group 'Imported Tracks', folders only with a group column). The
 * tooltip gives the fix's time in UTC and leaves out values a table lacks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { TrackingDataLoader } from '../../src/data/loaders/TrackingDataLoader.js';
import { createTrackingTooltipProvider } from '../../src/ui/providers/TrackingTooltipProvider.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf-8'));
const profiles = () => import('../../src/data/import/trackProfiles.js');

// Yelkouan-style rows: a fix above 30 m, one in a Crimea artefact box, one without altitude/speed/direction
const CSV =
    'dataset;device_id;UTC_datetime;Latitude;Longitude;Altitude_m;speed_km_h;direction_deg\n' +
    'Croatia-2021;b1;29/06/2021 21:14;42.75;16.84;44;64;89\n' +
    'Croatia-2021;b1;30/06/2021 02:58;45.0;34.0;3;2;75\n' +
    'Croatia-2021;b2;01/07/2021 10:00;42.80;16.92;;;\n';
const BOUND = { deviceId: 'device_id', datetime: 'UTC_datetime', latitude: 'Latitude', longitude: 'Longitude' };

/** What a loader made of CSV: fixes [group, id, ISO time, alt, speed] and its hierarchy's groups. */
function readWith(options) {
    const loader = new TrackingDataLoader(options);
    loader.parseCSV(CSV);
    return {
        loader,
        fixes: loader.allData.map((r) => [r.dataset, r.deviceId, new Date(r.timestamp).toISOString(), r.alt, r.speed]),
        groups: Object.keys(loader.getHierarchy()),
    };
}

test('the HMS seabirds profile is data, read by the loader with its rules', async () => {
    const { NEUTRAL_TRACK_PROFILE } = await profiles();
    const hms = { key: 'hms-seabirds', ...read('data/import-profiles/hms-seabirds.json') };
    expect(read('data/import-profiles/index.json').profiles).toEqual(['hms-seabirds']);
    expect([hms.label, hms.group, hms.words.individual, hms.exclude.length]).toEqual([
        'HMS seabirds',
        'CIESM HMS',
        'Bird',
        3,
    ]);

    // HMS: its columns, UTC times, the Crimea box out, altitude outside 0–30 m read as 0
    expect(readWith({ profile: hms }).fixes).toEqual([
        ['Croatia-2021', 'b1', '2021-06-29T21:14:00.000Z', 0, 64],
        ['Croatia-2021', 'b2', '2021-07-01T10:00:00.000Z', null, null],
    ]);
    // Neutral: only the bound columns; nothing excluded; one unnamed group
    const neutral = readWith({ profile: NEUTRAL_TRACK_PROFILE, columnMapping: BOUND });
    expect(neutral.fixes).toEqual([
        ['', 'b1', '2021-06-29T21:14:00.000Z', null, null],
        ['', 'b1', '2021-06-30T02:58:00.000Z', null, null],
        ['', 'b2', '2021-07-01T10:00:00.000Z', null, null],
    ]);
    expect(neutral.groups).toEqual(['']);
    // Nothing bound: nothing read (no column-0 fallback)
    expect(readWith({}).fixes).toEqual([]);
});

test('the tooltip gives the time in UTC and leaves out what the table lacks', async () => {
    const { NEUTRAL_TRACK_PROFILE } = await profiles();
    const { loader } = readWith({ profile: NEUTRAL_TRACK_PROFILE, columnMapping: BOUND });
    const points = { visible: true, userData: {} };
    const tr = {
        dataLoaded: true,
        root: { visible: true },
        dataLoader: loader,
        positionDots: { _b2: { points, geometry: { drawRange: { count: 1 } } } },
        inFrame: () => true,
    };
    const provider = createTrackingTooltipProvider(null, () => [tr]);
    provider.getTargets({ params: { Points: {}, Line: {} } }, 1);
    const text = provider
        .onHit({ object: points, index: 0, point: {} })
        .replace(/<[^>]+>/g, ' ')
        .replace(/&mdash;/g, '—')
        .replace(/\s+/g, ' ')
        .trim();
    // Its group (the profile's: no group column bound), its time in UTC, the columns it did not bind as they are
    expect(text).toBe(
        'Imported Tracks — b2 Time: 2021-07-01 10:00:00 UTC Lat: 42.80000° Lon: 16.92000° dataset: Croatia-2021'
    );
});

test('Yelkouan reads by its profile; a new import reads neutrally', async ({ prismPage: page }) => {
    const r = await page.evaluate(async (csv) => {
        const { bundledDataset } = await import('./src/app/BundledData.js');
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        const tracks = typeRegistry.get('tracks');
        const yelkouan = bundledDataset(projectManager, 'yelkouan');
        const loader = APP.layers.get(yelkouan.id).renderer.dataLoader;

        APP.dataImportPanel.show();
        const file = new File([csv], 'campaign.csv', { type: 'text/csv' });
        APP.dataImportPanel._scanFiles(new Map([[file.name, file]]));
        await new Promise((res) => setTimeout(res, 300));
        await APP.dataImportPanel._importSelected();
        const imported = projectManager.getAllDatasets().find((d) => d.name === 'campaign');
        await APP.layers.get(imported.id).ready;
        return {
            yelkouan: {
                profile: yelkouan.trackingMetadata.profile.label,
                rows: tracks.infoRows(yelkouan).map(([label]) => label),
                first: new Date(loader.allData[0].timestamp).toISOString(),
                firstText: loader.allData[0].datetime,
            },
            imported: {
                profile: imported.trackingMetadata.profile.key,
                group: imported.dataMetadata.group,
                rows: tracks.infoRows(imported),
                // No group column: the individuals sit right under the dataset
                tree: tracks.outliner.tree(imported, []).children.map((n) => n.title),
            },
        };
    }, CSV);
    expect(r.yelkouan.profile).toBe('HMS seabirds');
    expect(r.yelkouan.rows).toEqual(['Countries', 'Birds']);
    // The first fix as written (UTC_datetime), now read in UTC
    expect(r.yelkouan.firstText).toBe('29/06/2021 21:14');
    expect(r.yelkouan.first).toBe('2021-06-29T21:14:00.000Z');
    expect(r.imported).toEqual({
        profile: 'neutral',
        group: 'Imported Tracks',
        rows: [['Individuals', 2]],
        tree: ['b1 (2 pts)', 'b2 (1 pts)'],
    });
});
