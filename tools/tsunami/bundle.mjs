/**
 * bundle.mjs — The World Tsunami Risk bundle (data/bundles/tsunami.json, the
 * C6 example's `bundle.tsunami` step): the risk map as a draped tile pyramid,
 * with what Data Info says of it (how it was made, the people counted, its
 * limits, its references), from risk.mjs's and population.mjs's results.
 *
 *   node tools/tsunami/bundle.mjs --risk data/Tsunami/risk.json --people data/Tsunami/people.json
 *        --scenarios tools/tsunami/scenarios.json --out data/bundles/tsunami.json
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { RAMP } from './tiles.mjs';

const doi = (d) => `https://doi.org/${d}`;

/**
 * The depth colours' legend, as the tiles draw them (tiles.mjs RAMP), in depth order: the Gradient Editor's Server
 * Bitmap stops, the scale a picked ramp recolours them on (Kaveh 2026-11-28, "Its own legend")
 */
export const DEPTH_LEGEND = Object.freeze(
    RAMP.map((mark) => ({
        color: '#' + mark.rgb.map((v) => v.toString(16).padStart(2, '0')).join(''),
        label: `${mark.depth} m`,
    }))
);

/**
 * The land roughness's calibration: the area Tohoku 2011's run alone floods inside Miyagi's coast
 * (risk.mjs --only 140.5,37.89,142.2,38.98), with roughness `n` on `ground`; Data Info quotes it
 * for a map made the same way.
 */
export const CALIBRATION = Object.freeze({ n: 0.017, ground: 'DeltaDTM', meanSea: 324, highWater: 338, measured: 327 });

/**
 * The potential map against the published studies (Kaveh 2026-11-12, "Say so in Data Info", after comparing
 * Alexandria with them): above them at Alexandria, below them on the Makran coast, and why. The shore heights
 * are the 2026-11-12 runs' (Alexandria 10.7 m from the Hellenic Arc east; the Makran coast 8.0–10.8 m from its
 * Mw 9.0); the people come from people.json.
 */
export const AGAINST_STUDIES = Object.freeze({
    text: (alexandria) =>
        `Above them at Alexandria: 10.7 m at the shore against 4–6 m for the same Mw 8.5 eastern Hellenic earthquake (Valle et al. 2014; Hassan et al. 2020; NEAMTHM18: 3.8–4.4 m once in 2,475 years)${alexandria ? `, and ${people(alexandria)} people where the water stands 2 m or more against about 11,000 in the western districts the most detailed study mapped (Pagnoni et al. 2015)` : ''}. Below them on the Makran coast: 8–11 m against 15–30 m (Heidarzadeh et al. 2009; Hoechner et al. 2016). Why: the Tsunami Recipe's large slip all along each segment at once, where the recipe tries it place by place, and linear waves on a 3.7 km grid. Take its people as an upper bound`,
    references: [
        {
            text: 'Hassan, H. M., et al. (2020). Tsunami hazard and risk assessment for Alexandria (Egypt) based on the maximum credible earthquake. J. Afr. Earth Sci. 162, 103735',
            url: doi('10.1016/j.jafrearsci.2019.103735'),
        },
        {
            text: "Pagnoni, G., Armigliato, A., & Tinti, S. (2015). Scenario-based assessment of buildings' damage and population exposure due to earthquake-induced tsunamis for the town of Alexandria, Egypt. Nat. Hazards Earth Syst. Sci. 15, 2669",
            url: doi('10.5194/nhess-15-2669-2015'),
        },
        {
            text: 'Basili, R., Brizuela, B., Herrero, A., et al. (2018). NEAM Tsunami Hazard Model 2018 (NEAMTHM18): online data of the Probabilistic Tsunami Hazard Model for the NEAM Region. INGV (CC BY 4.0)',
            url: doi('10.13127/tsunami/neamthm18'),
        },
    ],
});

/**
 * The waves rows' Data Info (Kaveh 2026-11-12, "C: real wave speed": fronts.mjs).
 * @param {string} worst - Of which tsunamis it is the worst there
 */
export function wavesDrawn(worst) {
    return `From each earthquake's moved plate (where its sea floor rose or sank a tenth of its most) to the coasts where its tsunami is ${worst} (1 m or more at the shore, within 1,500 km of its fault): the water its wave crosses to reach them, at the speed of a long wave over GEBCO 2024 (√(g h), a 2′ grid), around islands, never over land`;
}

/** How the waves move (WaveFansLayer.js). */
export const WAVES_MOVING =
    'Red crests at the wave’s own times, slowing and bunching over the shelves, from clear at the plate to 70 % at each coast, looping; the moved plate pulses as each leaves it; the arrows flash in turn';

/** The method's references (the scenarios' own come from scenarios.json). */
export const METHOD_REFERENCES = Object.freeze([
    {
        text: 'GEBCO Bathymetric Compilation Group (2024). The GEBCO_2024 Grid',
        url: doi('10.5285/1c44ce99-0a0d-5f4f-e063-7086abc0ea0f'),
        note: 'Sea floor and land: the waves on its 2′ mean; the flood on its tiles of level 9 (about 300 m) where DeltaDTM has no bare ground',
    },
    {
        text: 'Hayashi, Y. (2010). Empirical relationship of tsunami height between offshore and coastal stations. Earth Planets Space 62, 269–275',
        url: doi('10.5047/eps.2009.11.006'),
        note: "Green's law from offshore points to 1 m deep, as Japan's tsunami warnings use it",
    },
    {
        text: 'Basili, R., et al. (2021). The making of the NEAM Tsunami Hazard Model 2018 (NEAMTHM18). Front. Earth Sci. 8, 616594',
        url: doi('10.3389/feart.2020.616594'),
        note: "Green's law to 1 m from points about 50 m deep",
    },
    {
        text: 'McCowan, J. (1894). On the highest wave of permanent type. Phil. Mag. 38, 351–358',
        url: doi('10.1080/14786449408620643'),
        note: 'A wave stands at most 0.78 of the depth: where the shoaling wave breaks',
    },
    {
        text: 'Hills, J. G., & Mader, C. L. (1997). Tsunami produced by the impacts of small asteroids. Ann. N. Y. Acad. Sci. 822, 381–394',
        url: doi('10.1111/j.1749-6632.1997.tb48352.x'),
        note: 'How far a flood runs inland: 0.06 H^(4/3) / n² on flat ground',
    },
    {
        text: 'Berryman, K. (ed.) (2005). Review of tsunami hazard and risk in New Zealand. Institute of Geological & Nuclear Sciences client report 2005/104',
        note: "Hills & Mader's distance (Eq. 7.1), land roughness, and the flood depths: below 0.3 m the risk of death is negligible, about 1 m even well-built houses fail",
    },
    {
        text: 'Kawase, H. (2012). Response of GSI to the Great East Japan Earthquake. 19th UN Regional Cartographic Conference for Asia and the Pacific, E/CONF.102/IP.12',
        url: 'https://unstats.un.org/unsd/geoinfo/RCC/docs/rccap19/ip/E_Conf.102_IP12_19TH_UNRCC-AP_KAWASE_JAPAN_25%20Oct.pdf',
        note: `2011: 561 km² flooded, ${CALIBRATION.measured} km² of it in Miyagi; this map’s land roughness (${CALIBRATION.n}) makes Tohoku 2011 flood ${CALIBRATION.meanSea} km² there at mean sea level, ${CALIBRATION.highWater} km² at high water`,
    },
    {
        text: 'Pronk, M., Hooijer, A., Eilander, D., Haag, A., de Jong, T., Vousdoukas, M., Vernimmen, R., Ledoux, H., & Eleveld, M. (2024). DeltaDTM: A global coastal digital terrain model. Sci. Data 11, 273',
        url: doi('10.1038/s41597-024-03091-9'),
        note: 'The bare ground under the flood on coastal land, 30 m averaged to about 300 m; GEBCO’s above 30 m (data v1.1, 4TU.ResearchData, doi:10.4121/21997565.v4, CC BY 4.0; produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved)',
    },
    {
        text: 'Satake, K., et al. (2013). Time and space distribution of coseismic slip of the 2011 Tohoku earthquake as inferred from tsunami waveform data. Bull. Seismol. Soc. Am. 103(2B), 1473–1492',
        url: doi('10.1785/0120120122'),
        note: 'Why the USGS seismic model of 2011 gives the nearest buoy half its wave: the slip near the trench',
    },
    {
        text: 'Watada, S., Kusumoto, S., & Satake, K. (2014). Traveltime delay and initial phase reversal of distant tsunamis coupled with the self-gravitating elastic Earth. J. Geophys. Res. Solid Earth 119, 4287–4310',
        url: doi('10.1002/2013JB010841'),
        note: 'Across an ocean, real tsunamis arrive up to 15 minutes later than these waves',
    },
    {
        text: 'Hart-Davis, M. G., et al. (2021). EOT20: a global ocean tide model from multi-mission satellite altimetry. Earth Syst. Sci. Data 13, 3869–3884',
        url: doi('10.5194/essd-13-3869-2021'),
        note: 'High water: M2 + S2, or K1 + O1 where the daily tide is larger; in the Amazon’s mouth and the St. Lawrence, where its fit gives tides no sea has (S2 up to 31 m), the nearest sea’s (data: SEANOE, CC BY 4.0)',
    },
    {
        text: 'Schiavina, M., Freire, S., & MacManus, K. (2023). GHS-POP R2023A - GHS population grid multitemporal (1975-2030). European Commission, Joint Research Centre',
        url: doi('10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE'),
        note: 'People in 2025 (30″), each cell’s on its land, counted where the map floods',
    },
]);

/** A count, short: 1.2 M, 45,000. */
function people(n) {
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)} M`;
    if (n >= 1e4) return `${Math.round(n / 1000).toLocaleString('en-US')},000`;
    return Math.round(n).toLocaleString('en-US');
}

/**
 * The faults' and waves' rows (origins.mjs's files): thrusts with teeth, the other faults plain, the waves.
 * @param {{thrust: number, other: number, waves: number, years?: number[]}} origins - How many of each; the
 *   waves' first and last years
 * @param {number} n - The earthquakes
 */
export function originEntries(origins, n) {
    const group = RECORDED_GROUP;
    const drawn = [
        'Drawn',
        "Each rupture's top edge: the up-dip edge of its shallowest part, as its source gives it (USGS finite-fault models, Slab2 interfaces, published fault models, EFSM20 faults, mechanisms)",
    ];
    const fault = (kind, name, count, lineStyle, what) => ({
        type: 'vector-features',
        id: `tsunami-faults-${kind}`,
        name,
        source: {
            dataSource: { type: 'geojson', path: `data/Tsunami/faults-${kind}.geojson`, bundleKey: 'tsunami' },
            dataMetadata: {
                ...group,
                description: `The faults behind ${count} of the ${n} tsunamis: ${what}.`,
                lineStyle,
                infoRows: [['Faults', count.toLocaleString('en-US')], drawn],
            },
        },
        state: { visible: true, opacity: 1 },
    });
    return [
        fault(
            'thrust',
            'Faults (thrust)',
            origins.thrust,
            { color: '#d62020', decor: 'tooth', decorSpacing: 0.5 },
            'thrusts, their teeth on the side they dip under'
        ),
        fault(
            'other',
            'Faults (normal, strike-slip)',
            origins.other,
            { color: '#d62020' },
            'normal and strike-slip faults'
        ),
        {
            type: 'wave-fans',
            id: 'tsunami-waves',
            // Kaveh 2026-11-11: "change the title of the layer "Tsunami waves" to "Recorded Tsunamis wave""
            name: 'Recorded tsunami waves',
            source: {
                dataSource: { type: 'wave-fans', path: 'data/Tsunami/waves.json', bundleKey: 'tsunami' },
                dataMetadata: {
                    ...group,
                    // The years their earthquakes were recorded, first and last (negative: BC): its Outliner row and Data Info
                    ...(origins.years ? { years: origins.years } : {}),
                    description: `Where ${origins.waves} of the ${n} tsunamis go: from each fault's moved plate to the coasts it floods worst on the map, at the speed of a long wave.`,
                    infoRows: [
                        ['Drawn', wavesDrawn('the worst of all') + '; a tsunami the worst nowhere has none'],
                        ['Moving', WAVES_MOVING],
                    ],
                },
            },
            state: { visible: true, opacity: 1 },
        },
    ];
}

/**
 * The flood's sub-folder in the Outliner (Kaveh 2026-11-11, "One eye for both"): the depth colours and their
 * outlines, shown and hidden together by its eye, each with its own inside.
 */
export const FLOOD_FOLDER = 'Tsunami flood risk';

/**
 * The recorded set's Outliner group (Kaveh 2026-11-11, "Two parallel groups": recorded tsunamis apart from the
 * potential ones, each with its flood, faults and waves).
 */
export const RECORDED_GROUP = Object.freeze({ group: 'Recorded tsunamis', groupIcon: 'stream' });

/** The potential set's group: the largest credible earthquake per zone (scenarios-potential.json). */
export const POTENTIAL_GROUP = Object.freeze({ group: 'Potential tsunamis', groupIcon: 'stream' });

/**
 * The bands' outlines row (outlines.mjs's line tiles).
 * @param {{maxZoom: number, pixelMetres: number}} outlines - outlines.json
 * @param {{id: string, dir: string, group: Object}} [set] - Whose map: the recorded set's by default
 */
export function outlineEntry(outlines, set = { id: 'tsunami', dir: 'data/Tsunami', group: RECORDED_GROUP }) {
    const metres = Math.round(outlines.pixelMetres / 100) * 100;
    return {
        type: 'flood-outlines',
        id: `${set.id}-outlines`,
        name: 'Outlines',
        source: {
            dataSource: { type: 'flood-outlines', path: `${set.dir}/outlines`, bundleKey: 'tsunami' },
            dataMetadata: {
                ...set.group,
                subgroup: FLOOD_FOLDER,
                description: "The edges of the flood map's bands, as lines that keep their width at every zoom.",
                infoRows: [
                    [
                        'Drawn',
                        `Around each band of the map (red from 2 m, yellow from 1 m, green from 0.3 m) where its colour changes: halfway between the level-${outlines.maxZoom} pixels (about ${metres} m), simplified to half a pixel at each level, loaded for the view`,
                    ],
                ],
            },
        },
        state: { visible: true, opacity: 1 },
    };
}

/**
 * The bundle.
 * @param {Object} risk - risk.json
 * @param {Object} pop - people.json
 * @param {Object} catalogue - scenarios.json
 * @param {{thrust: number, other: number, waves: number}} [origins] - origins.mjs's counts: the faults' and waves' rows
 * @param {Object} [outlines] - outlines.json: the bands' outlines row
 * @returns {Object} prism-bundle/v1
 */
export function tsunamiBundle(risk, pop, catalogue, origins = null, outlines = null, potential = null) {
    const n = catalogue.scenarios.length;
    const kinds = kindsOf(catalogue);
    const infoRows = mapRows(risk, pop, catalogue, {
        earthquakes: [
            'Earthquakes',
            `${n}: the largest on record in each tsunami-making zone (NOAA's magnitudes and places), each run alone; the map keeps the worst at each coast`,
        ],
        sources: [
            'Sources',
            `${kinds.ffm ?? 0} USGS finite-fault models, ${kinds.slab ?? 0} ruptures on Slab2 interfaces, ${kinds.fault ?? 0} published fault models, ${kinds.efsm20 ?? 0} EFSM20 faults, ${kinds.mechanism ?? 0} measured mechanisms; the sea floor lifted by Okada's (1985) solution`,
        ],
        slip: 'uniform slip on historical ruptures',
    });
    const references = referencesOf([catalogue], risk);
    return {
        format: 'prism-bundle/v1',
        label: 'World Tsunami Risk: the flood of the largest earthquake on record per zone',
        entries: [
            floodEntry(RECORDED, risk, {
                description: `Where the tsunamis of ${n} great earthquakes would flood the land, and how deep: at each coast the worst of them.`,
                infoRows,
                references,
                withOutlines: !!outlines,
            }),
            ...(outlines ? [outlineEntry(outlines)] : []),
            ...(origins ? originEntries(origins, n) : []),
            ...(potential ? potentialEntries(potential, catalogue) : []),
        ],
    };
}

/** How many of a catalogue's sources are of each kind. */
function kindsOf(catalogue) {
    const kinds = {};
    for (const s of catalogue.scenarios) kinds[s.source.kind] = (kinds[s.source.kind] ?? 0) + 1;
    return kinds;
}

/** A map's references: its catalogues' (NOAA's note when raised to the record), then the method's. */
function referencesOf(catalogues, risk) {
    const seen = new Set();
    const out = [];
    for (const catalogue of catalogues) {
        for (const [key, r] of Object.entries(catalogue.references)) {
            if (seen.has(r.text)) continue;
            seen.add(r.text);
            out.push({
                text: r.text,
                url: r.url,
                ...(key === 'noaa' && risk.record
                    ? {
                          note: 'The events’ magnitudes and places; the heights measured at the coast, to which an event is raised where higher',
                      }
                    : {}),
            });
        }
    }
    return [...out, ...METHOD_REFERENCES.map((r) => ({ ...r }))];
}

/**
 * A flood map's Data Info rows: its earthquakes and sources (`own`), then how the waves, the coast and the land
 * were made, the flood, the people in it and its limits, the same for every map.
 * @param {Object} risk - risk.json
 * @param {Object} pop - people.json
 * @param {Object} catalogue - The catalogue whose events a record names (the recorded one)
 * @param {{earthquakes: string[], sources: string[], more?: string[][], afterSources?: string[][], slip: string}} own
 */
export function mapRows(risk, pop, catalogue, own) {
    const km = risk.floodedKm2;
    const w = pop.world;
    // The places with people where the water stands 1 m or more (places.json's order: the most first)
    const top =
        pop.places
            .filter((p) => p.people[3] + p.people[2] > 0)
            .slice(0, 12)
            .map((p) => `${p.name} ${people(p.people[3] + p.people[2])}`)
            .join(', ') || 'none';
    // The events raised to their record, the most first
    const eventName = (id) => {
        const s = catalogue.scenarios.find((x) => x.id === id);
        return s ? `${s.zone} ${s.year < 0 ? `${-s.year} BC` : s.year}` : id;
    };
    const raised = Object.entries(risk.record?.raised ?? {}).sort((a, b) => b[1].factor - a[1].factor);
    // The calibration's areas, for a map made with its roughness on its ground
    const cal =
        risk.n === CALIBRATION.n && (risk.ground ? 'DeltaDTM' : 'GEBCO') === CALIBRATION.ground ? CALIBRATION : null;
    return [
        own.earthquakes,
        ...(own.more ?? []),
        own.sources,
        ...(own.afterSources ?? []),
        [
            'Waves',
            "Linear long waves over GEBCO 2024 at 2′ (about 3.7 km), for 6 to 24 hours; checked on Tohoku 2011 at NOAA's DART buoys",
        ],
        risk.record && [
            'Against the record',
            `${risk.record.measurements.toLocaleString('en-US')} heights NOAA measured at the coast within 1,000 km of ${risk.record.events} of these tsunamis; where at least 20 stand higher than the model's, the event's waves are raised by their median${raised.length ? ` (${raised.map(([id, r]) => `${eventName(id)} ×${r.factor}`).join(', ')})` : ''}${risk.record.capKm ? `, each coast at most to the median of its ${risk.record.capNearest} nearest measurements within ${risk.record.capKm} km` : ''}; never lowered`,
        ],
        [
            'At the coast',
            `The wave about 50 m deep, carried to the shore by Green's law until it breaks (McCowan's 0.78)${risk.highWater ? ', on top of high water (EOT20)' : ''}`,
        ],
        [
            'Inland',
            `Hills & Mader's loss over ${risk.ground ? "the bare ground (DeltaDTM's 30 m averaged to about 300 m, GEBCO's above 30 m; behind a wall, a dyke or a ridge only above its crest)" : "GEBCO's ground (about 300 m)"}, land roughness ${risk.n}${cal ? `: Tohoku 2011's own run floods ${cal.meanSea} km² of Miyagi at mean sea level${risk.highWater ? (cal.highWater === cal.meanSea ? ' and at high water' : `, ${cal.highWater} km² at high water`) : ''}, where ${cal.measured} km² were flooded` : ''}`,
        ],
        ['Colours', 'Water on land: red 2 m and more, yellow 1–2 m, green 0.3–1 m; shallower, clear'],
        [
            'Flooded land',
            `${km.total.toLocaleString('en-US')} km², ${km.over2.toLocaleString('en-US')} km² of it with 2 m of water or more`,
        ],
        [
            'People in it (GHSL 2025)',
            `${people(w.reduce((s, v) => s + v, 0))}: ${people(w[3])} where the water stands 2 m or more, ${people(w[2])} 1–2 m, ${people(w[1])} 0.3–1 m, ${people(w[0])} below 0.3 m`,
        ],
        [`Most exposed cities (1 m or more, within ${pop.radiusKm} km)`, top],
        ...(own.checked ?? []),
        pop.lowLand?.people > 0 && [
            'Left out',
            `${people(pop.lowLand.people)} people live within ${pop.lowLand.withinKm} km of the flood where DeltaDTM's 30 m shows the sea at high water, with no wall, dyke or ridge between, or inland water${pop.lowLand.places?.length ? ` (near ${pop.lowLand.places.map((p) => p.name).join(', ')})` : ''}: the map leaves them out`,
        ],
        [
            'Limits',
            `A first-order map, not for evacuation planning: linear waves on a 3.7 km grid, one roughness for all land, the flood at about 300 m (sea walls and dykes only as DeltaDTM's 30 m shows them, holding until the water tops them; no rivers; lagoons and estuaries met at the open coast's height), ${own.slip}, ${risk.record ? 'landslides only where an event is raised to its record' : 'no landslide tsunamis'}; across oceans the waves arrive up to 15 minutes early`,
        ],
    ].filter(Boolean);
}

/** The two sets of the bundle: their ids, data folder and Outliner group. */
const RECORDED = Object.freeze({ id: 'tsunami', dir: 'data/Tsunami', group: RECORDED_GROUP });
const POTENTIAL = Object.freeze({ id: 'tsunami-potential', dir: 'data/Tsunami/potential', group: POTENTIAL_GROUP });

/** A set's flood map: its depth colours as a draped tile pyramid; beside its outlines, in the flood's sub-folder. */
function floodEntry(set, risk, { description, infoRows, references, withOutlines }) {
    return {
        type: 'wms',
        id: `${set.id}-risk`,
        // With its outlines: the colours, in the flood's sub-folder beside them
        name: withOutlines ? 'Depth colours' : FLOOD_FOLDER,
        source: {
            dataSource: { type: 'wms', path: `${set.dir}/risk`, format: 'tiles', bundleKey: 'tsunami' },
            dataMetadata: {
                bounds: { lon: [-180, 180], lat: [-90, 90], depth: [0, 0] },
                ...set.group,
                ...(withOutlines ? { subgroup: FLOOD_FOLDER } : {}),
                description,
                infoRows,
                references,
            },
            wmsMetadata: {
                layerName: `${set.id}-risk`,
                tiles: `${set.dir}/risk/{z}/{x}/{y}.png`,
                tileIndex: `${set.dir}/risk/index.json`,
                maxZoom: risk.z,
                transparent: true,
                tileMode: true,
                drapeOnTerrain: true,
                legend: DEPTH_LEGEND,
            },
        },
        state: { visible: true, opacity: 1 },
    };
}

/**
 * The potential tsunamis' rows (Kaveh 2026-11-11, "Two parallel groups", "Largest credible per zone"): their
 * flood (the worst of them and of the recorded ones), its outlines, their faults and waves, in their own group.
 * @param {{risk: Object, pop: Object, catalogue: Object, origins?: Object, outlines?: Object}} p - The potential
 *   set's risk.json, people.json, scenarios-potential.json, origins.mjs's counts and outlines.json
 * @param {Object} recorded - scenarios.json (the recorded catalogue its map keeps too)
 */
export function potentialEntries(p, recorded) {
    const n = p.catalogue.scenarios.length,
        nr = recorded.scenarios.length;
    const kinds = kindsOf(p.catalogue);
    const tiers = {};
    for (const s of p.catalogue.scenarios) tiers[s.tier] = (tiers[s.tier] ?? 0) + 1;
    const disputed = p.catalogue.scenarios.filter((s) => s.cautious != null).length;
    // The subduction segments laid with the Tsunami Recipe's slip (Kaveh 2026-11-12, "Recipe, potential only")
    const recipe = p.origins?.recipe ?? 0;
    const infoRows = mapRows(p.risk, p.pop, recorded, {
        earthquakes: [
            'Earthquakes',
            `${n} potential: the largest earthquake the expert hazard studies consider credible in each tsunami-making zone, each run alone; the map keeps at each coast the worst of them and of the ${nr} recorded`,
        ],
        more: [
            [
                'Chosen from',
                `${tiers.model ?? 0} national or regional hazard models, ${tiers.study ?? 0} studies of their zone, ${tiers.global ?? 0} from GEM's global subduction characterisation (Berryman et al. 2015) where nothing more specific exists; never below the recorded event`,
            ],
            disputed > 0 && [
                'Disputed',
                `${disputed} of these magnitudes; the faults' and waves' tooltips give the cautious value just below`,
            ],
        ].filter(Boolean),
        sources: [
            'Sources',
            `${kinds.slab ?? 0} whole segments on Slab2 interfaces, ${kinds.fault ?? 0} published fault models, ${kinds.efsm20 ?? 0} EFSM20 faults, ${kinds.mechanism ?? 0} mechanism; the sea floor lifted by Okada's (1985) solution`,
        ],
        afterSources: recipe
            ? [
                  [
                      'Slip',
                      `${recipe} of the ${kinds.slab ?? 0} segments in the three levels of Japan's Tsunami Recipe (HERP 2017): 4× the mean slip on the tenth of the width nearest the trench, 2× on the next fifth, 0.29× on the rest, the same moment; uniform on the ${(kinds.slab ?? 0) - recipe} whose mean is above the recipe's 10 m, and on the other faults`,
                  ],
              ]
            : [],
        slip: recipe
            ? "the Tsunami Recipe's large slip all along each segment at once, where the recipe tries it place by place"
            : 'uniform slip on whole segments',
        // Kaveh 2026-11-12, "Say so in Data Info": the map against the published studies
        checked: recipe
            ? [
                  [
                      'Against the studies',
                      AGAINST_STUDIES.text(p.pop.places.find((c) => c.name === 'Alexandria')?.people[3]),
                  ],
              ]
            : [],
    });
    const entries = [
        floodEntry(POTENTIAL, p.risk, {
            description: `Where the tsunamis of the largest credible earthquake in each of ${n} zones, and of the ${nr} recorded, would flood the land, and how deep: at each coast the worst of them.`,
            infoRows,
            references: [
                ...referencesOf([p.catalogue, recorded], p.risk),
                ...(recipe ? AGAINST_STUDIES.references.map((r) => ({ ...r })) : []),
            ],
            withOutlines: !!p.outlines,
        }),
    ];
    if (p.outlines) entries.push(outlineEntry(p.outlines, POTENTIAL));
    if (p.origins) {
        const group = POTENTIAL.group;
        const fault = (kind, name, count, lineStyle) => ({
            type: 'vector-features',
            id: `${POTENTIAL.id}-faults-${kind}`,
            name,
            source: {
                dataSource: { type: 'geojson', path: `${POTENTIAL.dir}/faults-${kind}.geojson`, bundleKey: 'tsunami' },
                dataMetadata: {
                    ...group,
                    description: `The faults of ${count} of the ${n} potential earthquakes${kind === 'thrust' ? ', their teeth on the side they dip under' : ''}.`,
                    lineStyle,
                    infoRows: [
                        ['Faults', count.toLocaleString('en-US')],
                        [
                            'Drawn',
                            "Each rupture's top edge as modelled: a whole segment on its Slab2 interface, a published fault model, an EFSM20 fault",
                        ],
                    ],
                },
            },
            state: { visible: true, opacity: 1 },
        });
        if (p.origins.thrust > 0)
            entries.push(
                fault('thrust', p.origins.other > 0 ? 'Faults (thrust)' : 'Faults', p.origins.thrust, {
                    color: '#d62020',
                    decor: 'tooth',
                    decorSpacing: 0.5,
                })
            );
        if (p.origins.other > 0)
            entries.push(fault('other', 'Faults (normal, strike-slip)', p.origins.other, { color: '#d62020' }));
        entries.push({
            type: 'wave-fans',
            id: `${POTENTIAL.id}-waves`,
            name: 'Potential tsunami waves',
            source: {
                dataSource: { type: 'wave-fans', path: `${POTENTIAL.dir}/waves.json`, bundleKey: 'tsunami' },
                dataMetadata: {
                    ...group,
                    description: `Where ${p.origins.waves} of the ${n} potential tsunamis go: from each fault's moved plate to the coasts it floods worst, recorded tsunamis included, at the speed of a long wave.`,
                    infoRows: [
                        ['Drawn', wavesDrawn(`the worst of all ${n + nr}, recorded and potential`)],
                        ['Moving', WAVES_MOVING],
                    ],
                },
            },
            state: { visible: true, opacity: 1 },
        });
    }
    return entries;
}

/** outlines.mjs's outlines.json in <dir>/outlines, null when it has not run. */
function readOutlines(dir) {
    const file = path.join(dir, 'outlines', 'outlines.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** origins.mjs's counts from its files beside risk.json, null when it has not run. */
function readOrigins(dir) {
    const file = (f) => path.join(dir, f);
    if (!['faults-thrust.geojson', 'faults-other.geojson', 'waves.json'].every((f) => fs.existsSync(file(f))))
        return null;
    const read = (f) => JSON.parse(fs.readFileSync(file(f), 'utf8'));
    const { fans } = read('waves.json');
    const years = fans.map((f) => f.year).filter(Number.isFinite);
    const thrust = read('faults-thrust.geojson').features,
        other = read('faults-other.geojson').features;
    return {
        thrust: thrust.length,
        other: other.length,
        waves: fans.length,
        years: years.length ? [Math.min(...years), Math.max(...years)] : null,
        // Laid with the Tsunami Recipe's slip (origins.mjs `_recipe`)
        recipe: [...thrust, ...other].filter((f) => f.properties?._recipe).length,
    };
}

function main() {
    const { values } = parseArgs({
        options: {
            risk: { type: 'string' },
            people: { type: 'string' },
            scenarios: { type: 'string' },
            out: { type: 'string' },
            // The potential set: its products' folder (risk.json, people.json, outlines/, faults, waves.json) and catalogue
            potential: { type: 'string' },
            'potential-scenarios': { type: 'string' },
        },
    });
    if (!values.risk || !values.people || !values.scenarios || !values.out)
        throw new Error('--risk, --people, --scenarios and --out are required');
    const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
    const origins = readOrigins(path.dirname(values.risk));
    const outlines = readOutlines(path.dirname(values.risk));
    const pdir = values.potential ?? path.join(path.dirname(values.risk), 'potential');
    const pfile =
        values['potential-scenarios'] ?? path.join(path.dirname(values.scenarios), 'scenarios-potential.json');
    const potential =
        fs.existsSync(path.join(pdir, 'risk.json')) &&
        fs.existsSync(path.join(pdir, 'people.json')) &&
        fs.existsSync(pfile)
            ? {
                  risk: read(path.join(pdir, 'risk.json')),
                  pop: read(path.join(pdir, 'people.json')),
                  catalogue: read(pfile),
                  origins: readOrigins(pdir),
                  outlines: readOutlines(pdir),
              }
            : null;
    const bundle = tsunamiBundle(
        read(values.risk),
        read(values.people),
        read(values.scenarios),
        origins,
        outlines,
        potential
    );
    fs.writeFileSync(values.out, JSON.stringify(bundle, null, 2) + '\n');
    console.log(
        `${values.out}: ${bundle.entries.length} entries, ${bundle.entries[0].source.dataMetadata.references.length} references${origins ? '' : ' (no faults or waves: run origins.mjs)'}${outlines ? '' : ' (no outlines: run outlines.mjs)'}${potential ? `; the potential set from ${pdir}` : ' (no potential set yet)'}`
    );
}

if (
    process.argv[1] &&
    path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'))
) {
    try {
        main();
    } catch (err) {
        console.error(err);
        process.exit(1);
    }
}
