/**
 * The risk map's products (tools/tsunami): the bundle the example loads
 * (bundle.mjs), each event against its record (record.mjs), the people bands
 * (population.mjs), high water filled over the land and EOT20's river cells
 * (tide.mjs).
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { CALIBRATION, METHOD_REFERENCES, tsunamiBundle } from '../../tools/tsunami/bundle.mjs';
import { BANDS, bandOf, landPeople, lowLandPeople, nearFlood } from '../../tools/tsunami/population.mjs';
import { RULE, counts, nearestCap, recordFactor } from '../../tools/tsunami/record.mjs';
import { heldShore } from '../../tools/tsunami/risk.mjs';
import { attrNumber, fillLand, highWaterAt, riverTide } from '../../tools/tsunami/tide.mjs';
import { RAMP, TILE } from '../../tools/tsunami/tiles.mjs';

const catalogue = JSON.parse(fs.readFileSync(new URL('../../tools/tsunami/scenarios.json', import.meta.url), 'utf8'));

test('the bundle: a draped tile pyramid of the overlay grid, saved as its bundle, with its Data Info', () => {
    const risk = {
        z: 9,
        n: 0.025,
        highWater: 'highwater.json',
        floodedKm2: { under03: 1, '03to1': 2, '1to2': 3, over2: 40, total: 46 },
    };
    const people = {
        radiusKm: 50,
        world: [10, 20, 30, 4_000_000],
        places: [{ name: 'Tokyo', people: [1, 2, 300_000, 1_200_000] }],
    };
    const bundle = tsunamiBundle(risk, people, catalogue);
    expect(bundle.format).toBe('prism-bundle/v1');
    const [entry] = bundle.entries;
    expect(entry.type).toBe('wms');
    const { dataSource, dataMetadata, wmsMetadata } = entry.source;
    expect(dataSource.bundleKey).toBe('tsunami'); // a saved project comes back by the bundle's step
    expect(wmsMetadata).toMatchObject({
        tiles: 'data/Tsunami/risk/{z}/{x}/{y}.png',
        tileIndex: 'data/Tsunami/risk/index.json',
        maxZoom: 9,
        transparent: true,
        drapeOnTerrain: true,
    });
    expect(wmsMetadata.serverUrl).toBeUndefined();
    const rows = Object.fromEntries(dataMetadata.infoRows);
    expect(rows.Earthquakes).toMatch(/^51: /);
    expect(rows['At the coast']).toMatch(/high water \(EOT20\)/);
    expect(rows['People in it (GHSL 2025)']).toMatch(/^4\.0 M: 4\.0 M where the water stands 2 m or more/);
    expect(rows['Most exposed cities (1 m or more, within 50 km)']).toBe('Tokyo 1.5 M');
    // Every reference with a text; the scenarios' and the method's
    expect(dataMetadata.references).toHaveLength(Object.keys(catalogue.references).length + METHOD_REFERENCES.length);
    for (const r of dataMetadata.references) expect(r.text.length).toBeGreaterThan(10);
    // Without high water the coast row says nothing of it
    const dry = tsunamiBundle({ ...risk, highWater: null }, people, catalogue);
    expect(Object.fromEntries(dry.entries[0].source.dataMetadata.infoRows)['At the coast']).not.toMatch(/EOT20/);
    // Without a record, no row of it, and NOAA's reference without its note
    expect(rows['Against the record']).toBeUndefined();
    const noaa = (b) =>
        b.entries[0].source.dataMetadata.references.find((r) => r.url === 'https://doi.org/10.7289/V5PN93H7');
    expect(noaa(bundle).note).toBeUndefined();
    // Not made with the calibration's roughness and ground: the Inland row quotes no area
    expect(rows.Inland).not.toMatch(/km²/);
    // No low land beside the flood counted: no row of it
    expect(rows['Left out']).toBeUndefined();
    const low = tsunamiBundle(
        risk,
        { ...people, lowLand: { people: 2_017_226, withinKm: 2, places: [{ name: 'Alexandria', people: 1_091_572 }] } },
        catalogue
    );
    expect(Object.fromEntries(low.entries[0].source.dataMetadata.infoRows)['Left out']).toMatch(
        /^2\.0 M people live within 2 km of the flood where DeltaDTM's 30 m shows the sea at high water, with no wall, dyke or ridge between, or inland water \(near Alexandria\): the map leaves them out$/
    );
    // DeltaDTM's ground, the calibration's roughness and the record: Miyagi's areas, the events raised (the most
    // first), DeltaDTM credited
    const full = tsunamiBundle(
        {
            ...risk,
            n: CALIBRATION.n,
            ground: 'DeltaDTM v1.1 (Pronk et al. 2024, CC BY 4.0) on coastal land, GEBCO 2024 elsewhere',
            record: {
                measurements: 7038,
                events: 36,
                held: 1500,
                capKm: 50,
                capNearest: 3,
                raised: {
                    'sumatra-andaman-2004': { factor: 2.21, n: 737 },
                    'aleutians-east-1946': { factor: 6.39, n: 37 },
                },
            },
        },
        people,
        catalogue
    );
    const fullRows = Object.fromEntries(full.entries[0].source.dataMetadata.infoRows);
    expect(fullRows['Against the record']).toMatch(
        /^7,038 heights NOAA measured at the coast within 1,000 km of 36 of these tsunamis; .* \(Aleutians East \(Unimak\) 1946 ×6\.39, Sumatra–Andaman 2004 ×2\.21\), each coast at most to the median of its 3 nearest measurements within 50 km; never lowered$/
    );
    expect(fullRows.Inland).toMatch(/the bare ground \(DeltaDTM/);
    expect(fullRows.Inland).toMatch(
        new RegExp(
            `floods ${CALIBRATION.meanSea} km² of Miyagi at mean sea level${CALIBRATION.highWater === CALIBRATION.meanSea ? ' and at high water' : `, ${CALIBRATION.highWater} km² at high water`}, where ${CALIBRATION.measured} km² were flooded$`
        )
    );
    expect(noaa(full).note).toMatch(/raised/);
    expect(
        full.entries[0].source.dataMetadata.references.some(
            (r) => r.url === 'https://doi.org/10.1038/s41597-024-03091-9'
        )
    ).toBe(true);
});

test("the bundle's rows over the map: its outlines, the faults with and without teeth, the waves", () => {
    const risk = { z: 9, n: 0.017, floodedKm2: { under03: 1, '03to1': 2, '1to2': 3, over2: 4, total: 10 } };
    const people = { radiusKm: 50, world: [1, 2, 3, 4], places: [] };
    const outlines = { maxZoom: 9, pixelMetres: 305 };
    const ids = (b) => b.entries.map((e) => `${e.id} ${e.type}`);
    expect(ids(tsunamiBundle(risk, people, catalogue))).toEqual(['tsunami-risk wms']);
    const bundle = tsunamiBundle(
        risk,
        people,
        catalogue,
        { thrust: 43, other: 8, waves: 45, years: [-373, 2021] },
        outlines
    );
    expect(ids(bundle)).toEqual([
        'tsunami-risk wms',
        'tsunami-outlines flood-outlines',
        'tsunami-faults-thrust vector-features',
        'tsunami-faults-other vector-features',
        'tsunami-waves wave-fans',
    ]);
    const [fill, lines, thrust, other, waves] = bundle.entries.map((e) => e.source);
    // Every row in the recorded tsunamis' group, read from data/Tsunami (heavy data) through the bundle
    for (const s of [fill, lines, thrust, other, waves]) {
        expect(s.dataSource.bundleKey).toBe('tsunami');
        expect(s.dataMetadata.group).toBe('Recorded tsunamis');
    }
    // The colours and their outlines in one sub-folder, one eye for both; without outlines, the colours alone
    expect(bundle.entries.slice(0, 2).map((e) => [e.name, e.source.dataMetadata.subgroup])).toEqual([
        ['Depth colours', 'Tsunami flood risk'],
        ['Outlines', 'Tsunami flood risk'],
    ]);
    for (const s of [thrust, other, waves]) expect(s.dataMetadata.subgroup).toBeUndefined();
    expect(fill.dataMetadata.infoRows.length).toBeGreaterThan(5); // the map's Data Info stays on its colours
    const alone = tsunamiBundle(risk, people, catalogue).entries[0];
    expect([alone.name, alone.source.dataMetadata.subgroup]).toEqual(['Tsunami flood risk', undefined]);
    expect(lines.dataSource).toMatchObject({ type: 'flood-outlines', path: 'data/Tsunami/outlines' });
    expect(Object.fromEntries(lines.dataMetadata.infoRows).Drawn).toMatch(
        /^Around each band of the map \(red from 2 m, yellow from 1 m, green from 0\.3 m\) where its colour changes: halfway between the level-9 pixels \(about 300 m\)/
    );
    expect(thrust.dataSource).toMatchObject({ type: 'geojson', path: 'data/Tsunami/faults-thrust.geojson' });
    expect(thrust.dataMetadata.lineStyle).toMatchObject({ color: '#d62020', decor: 'tooth' });
    expect(other.dataMetadata.lineStyle.decor).toBeUndefined();
    expect(thrust.dataMetadata.description).toMatch(/^The faults behind 43 of the 51 tsunamis/);
    expect(waves.dataSource).toMatchObject({ type: 'wave-fans', path: 'data/Tsunami/waves.json' });
    expect(waves.dataMetadata.description).toMatch(/^Where 45 of the 51 tsunamis go/);
    // Their fronts at a long wave's speed (Kaveh 2026-11-12, "C: real wave speed")
    expect(Object.fromEntries(waves.dataMetadata.infoRows).Drawn).toMatch(
        /^From each earthquake's moved plate .* the worst of all \(1 m or more at the shore, within 1,500 km of its fault\): the water its wave crosses to reach them, at the speed of a long wave/
    );
    expect(Object.fromEntries(waves.dataMetadata.infoRows).Moving).toMatch(/^Red crests at the wave’s own times/);
    // Named as Kaveh asked, with the years its earthquakes were recorded (its Outliner row and Data Info)
    expect(bundle.entries[4].name).toBe('Recorded tsunami waves');
    expect(waves.dataMetadata.years).toEqual([-373, 2021]);
});

test('the potential tsunamis: their own group beside the recorded one, the same rows, their Data Info and sources', () => {
    const potentialCatalogue = JSON.parse(
        fs.readFileSync(new URL('../../tools/tsunami/scenarios-potential.json', import.meta.url), 'utf8')
    );
    const risk = { z: 9, n: 0.017, floodedKm2: { under03: 1, '03to1': 2, '1to2': 3, over2: 40, total: 46 } };
    const people = {
        radiusKm: 50,
        world: [1, 2, 3, 4],
        places: [
            { name: 'Karachi', people: [0, 0, 10, 20] },
            { name: 'Alexandria', people: [28931, 169668, 330784, 3635871] },
        ],
    };
    const p = {
        risk,
        pop: people,
        catalogue: potentialCatalogue,
        origins: { thrust: 53, other: 0, waves: 40, recipe: 33 },
        outlines: { maxZoom: 9, pixelMetres: 305 },
    };
    const bundle = tsunamiBundle(
        risk,
        people,
        catalogue,
        { thrust: 43, other: 8, waves: 45 },
        { maxZoom: 9, pixelMetres: 305 },
        p
    );
    const potential = bundle.entries.filter((e) => e.source.dataMetadata.group === 'Potential tsunamis');
    expect(potential.map((e) => `${e.id} ${e.type} ${e.name}`)).toEqual([
        'tsunami-potential-risk wms Depth colours',
        'tsunami-potential-outlines flood-outlines Outlines',
        'tsunami-potential-faults-thrust vector-features Faults',
        'tsunami-potential-waves wave-fans Potential tsunami waves',
    ]);
    // Its own folder of heavy data, the flood's sub-folder, read through the same bundle
    const [fill, lines, faults, waves] = potential.map((e) => e.source);
    expect(fill.wmsMetadata.tiles).toBe('data/Tsunami/potential/risk/{z}/{x}/{y}.png');
    expect(lines.dataSource.path).toBe('data/Tsunami/potential/outlines');
    expect(faults.dataSource.path).toBe('data/Tsunami/potential/faults-thrust.geojson');
    expect(waves.dataSource.path).toBe('data/Tsunami/potential/waves.json');
    for (const s of [fill, lines]) expect(s.dataMetadata.subgroup).toBe('Tsunami flood risk');
    for (const s of potential.map((e) => e.source)) expect(s.dataSource.bundleKey).toBe('tsunami');
    // Data Info: how many, chosen from what, how many disputed (their cautious value in the tooltips)
    const rows = Object.fromEntries(fill.dataMetadata.infoRows);
    expect(rows.Earthquakes).toMatch(
        /^53 potential: the largest earthquake the expert hazard studies consider credible .* and of the 51 recorded$/
    );
    expect(rows['Chosen from']).toMatch(/national or regional hazard models/);
    expect(rows.Disputed).toMatch(
        /^18 of these magnitudes; the faults' and waves' tooltips give the cautious value just below$/
    );
    // The Tsunami Recipe's slip on the segments whose mean allows it (Kaveh 2026-11-12, "Recipe, potential only")
    expect(rows.Slip).toMatch(/^33 of the 43 segments in the three levels of Japan's Tsunami Recipe \(HERP 2017\)/);
    expect(rows.Slip).toMatch(/uniform on the 10 whose mean is above the recipe's 10 m/);
    expect(fill.dataMetadata.infoRows.map(([k]) => k).indexOf('Slip')).toBe(
        fill.dataMetadata.infoRows.map(([k]) => k).indexOf('Sources') + 1
    );
    expect(rows.Limits).toMatch(/the Tsunami Recipe's large slip all along each segment at once/);
    // Against the published studies (Kaveh 2026-11-12, "Say so in Data Info"), after its most exposed cities
    expect(rows['Against the studies']).toMatch(
        /^Above them at Alexandria: 10\.7 m at the shore against 4–6 m .*, and 3\.6 M people where the water stands 2 m or more against about 11,000 .*\(Pagnoni et al\. 2015\)\. Below them on the Makran coast: 8–11 m against 15–30 m/
    );
    const keys = fill.dataMetadata.infoRows.map(([k]) => k);
    expect(keys.indexOf('Against the studies')).toBe(keys.findIndex((k) => k.startsWith('Most exposed cities')) + 1);
    for (const author of ['Hassan, H. M.', 'Pagnoni, G.', 'Basili, R., Brizuela, B.'])
        expect(fill.dataMetadata.references.filter((r) => r.text.startsWith(author))).toHaveLength(1);
    expect(Object.fromEntries(waves.dataMetadata.infoRows).Drawn).toMatch(
        /the worst of all 104, recorded and potential/
    );
    expect(fill.dataMetadata.references.some((r) => r.text.includes('Tsunami Recipe'))).toBe(true);
    // Its sources: the potential catalogue's and the recorded one's, each once
    const texts = fill.dataMetadata.references.map((r) => r.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts.some((t) => t.startsWith('Hoechner'))).toBe(true);
    // The recorded rows are those of before
    expect(bundle.entries.slice(0, 5).map((e) => e.source.dataMetadata.group)).toEqual(
        Array(5).fill('Recorded tsunamis')
    );
});

test('a raised coast held to its nearest record: at most the median of its 3 nearest measurements, never below its own', () => {
    // 1703 in Tokyo Bay: three 2 m measurements near the coast, a 10.5 m one on Boso farther off
    const points = [
        { lon: 139.75, lat: 35.62, h: 2 },
        { lon: 139.9, lat: 35.66, h: 2 },
        { lon: 139.98, lat: 35.69, h: 2.5 },
        { lon: 139.95, lat: 35.05, h: 10.5 },
    ];
    expect(nearestCap(points, 139.8, 35.6)).toBe(2);
    expect(nearestCap(points.slice(2), 139.8, 35.6)).toBeNull(); // fewer than 3 within 50 km: no hold
    expect(nearestCap(points, 141, 38)).toBeNull(); // none near
    // The raised height held to the record, never below the model's own
    expect(heldShore(1.7, 4.3, 2)).toBe(2);
    expect(heldShore(2.5, 4.3, 2)).toBe(2.5);
    expect(heldShore(1.7, 4.3, 6)).toBe(4.3);
    expect(heldShore(1.7, 4.3, NaN)).toBe(4.3); // no record near: the event's factor alone
});

test('each tsunami against its record: raised by the median when at least 20 measurements stand higher, never lowered', () => {
    expect(recordFactor([])).toEqual({ n: 0, measuredOverModel: null, factor: 1 });
    expect(recordFactor(Array(RULE.min - 1).fill(2)).factor).toBe(1); // too few
    expect(recordFactor(Array(RULE.min).fill(2))).toEqual({ n: RULE.min, measuredOverModel: 2, factor: 2 });
    expect(recordFactor([...Array(10).fill(1.5), ...Array(10).fill(2.5)]).factor).toBe(2); // an even count: the middle two's mean
    expect(recordFactor([...Array(10).fill(0.5), ...Array(30).fill(0.8)]).factor).toBe(1); // the model higher: as it is
    // NOAA's records that count: heights at the coast within 1,000 km, not doubtful; no tide gauge, DART or seiche
    const survey = {
        runupHt: 8,
        typeMeasurementId: 4,
        latitude: 38,
        longitude: 141,
        distFromSource: 300,
        doubtful: 'n',
    };
    expect(counts(survey)).toBe(true);
    for (const r of [
        { typeMeasurementId: 2 },
        { typeMeasurementId: 3 },
        { typeMeasurementId: 7 },
        { typeMeasurementId: undefined },
        { doubtful: 'y' },
        { distFromSource: 1200 },
        { runupHt: 0 },
    ])
        expect(counts({ ...survey, ...r })).toBe(false);
});

test('the people bands are the colour ramp’s marks', () => {
    expect(BANDS).toHaveLength(RAMP.length + 1);
    expect([0.1, 0.3, 0.99, 1, 1.99, 2, 7].map(bandOf)).toEqual([0, 1, 1, 2, 2, 3, 3]);
});

test('the low land beside the flood the map takes for sea: cells with no pixel above high water, near flooded pixels', () => {
    // 6 × 6 pixels over 2 × 2 cells of 3 × 3; the first cell all low land, the second land, the third low but far
    const pop = [300, 90, 50, 0];
    const cellOf = new Int32Array(TILE * TILE).fill(-1);
    const land = new Uint8Array(TILE * TILE);
    for (let r = 0; r < 6; r++)
        for (let c = 0; c < 6; c++) {
            const p = r * TILE + c;
            cellOf[p] = (r < 3 ? 0 : 2) + (c < 3 ? 0 : 1);
            land[p] = cellOf[p] === 1 ? 1 : 0;
        }
    const bytes = new Uint8Array(TILE * TILE);
    bytes[3] = 50; // a flooded pixel beside the first cell, in the second
    const near = nearFlood(bytes, 1);
    expect([near[2], near[4], near[TILE + 3], near[5]]).toEqual([1, 1, 1, 0]);
    const low = lowLandPeople(pop, cellOf, land, near, 1 / 9);
    expect([low[0], low[1], low[2], low[3]]).toEqual([300, 0, 0, 0]); // the far low cell: no flood near it
});

test('people live on the land: each 30″ cell’s on its land pixels, none at sea', () => {
    // A tile of 6 × 6 pixels over 2 × 2 cells of 3 × 3 pixels (a pixel's share of a cell: 1/9)
    const pop = [900, 90, 50, 0]; // a coastal town, an inland village, a cell below high water, an empty cell
    const cellOf = new Int32Array(36);
    const land = new Uint8Array(36);
    for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 6; c++) {
            const p = r * 6 + c;
            cellOf[p] = (r < 3 ? 0 : 2) + (c < 3 ? 0 : 1);
            land[p] = r < 3 ? (c >= 2 ? 1 : 0) : c >= 3 ? 1 : 0; // the town's cell: land in its east column only
        }
    }
    const held = landPeople(pop, cellOf, land, 1 / 9);
    expect([held[2], held[8], held[14]]).toEqual([300, 300, 300]); // 900 on 3 land pixels (an area's share: 100)
    expect([held[0], held[1]]).toEqual([0, 0]); // the sea holds none
    expect(held[3]).toBeCloseTo(10, 5);
    expect([held[18], held[21]]).toEqual([0, 0]); // no land pixel: nobody counted; the empty cell: none
    expect([...held].reduce((s, v) => s + v, 0)).toBeCloseTo(990, 3);
    // A cell partly in the tile: its pixels here hold the part here
    for (let r = 0; r < 3; r++) cellOf[r * 6 + 5] = -1;
    const cut = landPeople(pop, cellOf, land, 1 / 9);
    expect([0, 1, 2].reduce((s, r) => s + cut[r * 6 + 3] + cut[r * 6 + 4] + cut[r * 6 + 5], 0)).toBeCloseTo(60, 4);
});

test('high water at a point: the nearest cell, longitudes wrapping once around the world', () => {
    // As EOT20's grid: 0° to 360° (its last column repeats the first), here every 90°
    const hw = {
        lon0: 0,
        lat0: -90,
        step: 90,
        nx: 5,
        ny: 3,
        data: Float32Array.from([0, 0, 0, 0, 0, 1, 2, 3, 4, 1, 0, 0, 0, 0, 0]),
    };
    expect([10, 90, -90, -179, 179, 359, 540].map((lon) => highWaterAt(hw, lon, 0))).toEqual([1, 2, 4, 3, 3, 1, 3]);
    expect(highWaterAt(null, 120, 40)).toBe(0); // no grid: mean sea level
});

test('high water over land: each land cell takes the nearest sea’s, across the date line', () => {
    const nx = 6,
        ny = 3;
    const g = new Float32Array(nx * ny).fill(NaN);
    g[0] = 2; // the westernmost column's sea: its neighbour across the date line is the easternmost column
    g[nx * 2 + 3] = 5;
    fillLand(g, nx, ny);
    expect(g[nx - 1]).toBe(2);
    expect(g[nx * 2 + 4]).toBe(5);
    expect([...g].every(Number.isFinite)).toBe(true);
});

test('EOT20 read as it is: its land fill value, and the river cells whose tide no sea has', () => {
    // h5wasm gives _FillValue as a one-element array (EOT20's: 0, on land)
    expect(attrNumber({ value: Float64Array.of(0) })).toBe(0);
    expect(attrNumber({ value: [9.96921e36] })).toBe(9.96921e36);
    expect(attrNumber({ value: -1 })).toBe(-1);
    expect(attrNumber(undefined)).toBeUndefined();
    // Amplitudes (m) EOT20 gives: [M2, S2, K1, O1]
    const tides = {
        quebec: [1.76, 31.01, 1.63, 0.39], // the St. Lawrence above Tadoussac
        amazon: [1.13, 30.73, 1.0, 0.09], // the Amazon's mouth
        amazonK1: [1.08, 0.9, 1.47, 0.06], // S2 below M2, K1 25 times O1
        fundy: [4.61, 1.26, 0.11, 0.11],
        ungava: [4.71, 1.42, 0.21, 0.09],
        okhotsk: [0.5, 0.2, 2.93, 1.64], // Penzhina Bay: the largest daily tide
        bight: [0.25, 0.3, 0.2, 0.15], // the Great Australian Bight: S2 passes M2, small
        baffin: [0.4, 0.15, 0.35, 0.11], // K1 thrice O1, small
    };
    const odd = Object.fromEntries(Object.entries(tides).map(([k, t]) => [k, riverTide(...t)]));
    expect(odd).toEqual({
        quebec: true,
        amazon: true,
        amazonK1: true,
        fundy: false,
        ungava: false,
        okhotsk: false,
        bight: false,
        baffin: false,
    });
    // Land (NaN amplitudes) is not a river cell: it is filled as land
    expect(riverTide(NaN, NaN, NaN, NaN)).toBe(false);
});
