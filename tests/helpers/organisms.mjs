import { Buffer } from 'node:buffer';

const CORS = { 'Access-Control-Allow-Origin': '*' };
// A 1-pixel PNG
const PIXEL = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
);
// The ranks of an NCBI classification
const RANKS = ['domain', 'kingdom', 'phylum', 'class', 'order', 'family', 'genus', 'species'];

/**
 * MetaCube's organism sources stood in (plugins/metacube/mc-organism-sources.js,
 * mc-occurrences.js): NCBI's taxonomy (Datasets), OBIS, GBIF and KEGG (through
 * PRISM's proxy) answer from `world`; a test page never reaches them. Without
 * a world nothing is found: no suggestion, no taxon, no record (no OBIS or
 * GBIF row). KEGG requests other than the organisms' (maps, the mega-graph's
 * categories) fall back to the routes set before this one.
 * @param {import('@playwright/test').Page} page
 * @param {Object} [world]
 * @param {Object<number, {name: string, rank: string, children?: number[], parents?: number[], species?: number}>} [world.ncbi]
 *   NCBI taxa by id (species: the id of its species, its own for a species)
 * @param {Object<string, {name: string, taxon: number, brite: Object}>} [world.kegg] - KEGG genomes by code
 * @param {Object} [world.keggTaxonomy] - KEGG's organisms in NCBI's taxonomy (br:br08610's tree)
 * @param {string} [world.keggMap] - KEGG's global metabolic map (map01100's conf)
 * @param {string} [world.koReactions] - KEGG's link/reaction/ko table
 * @param {Object<string, {id: number, records: Object[]}>} [world.obis] - OBIS species by name
 * @param {Object<string, {key: number, records: Object[]}>} [world.gbif] - GBIF species by name
 * @param {Object<string, {file: string, artist: string, licence: string, local?: boolean}>} [world.wikipedia] - pictures of
 *   species' Wikipedia pages (Commons' files), by name; pictures themselves: a 1-pixel PNG
 * @returns {Promise<string[]>} The requests answered (host, path and query), filled as they come
 */
export async function standInOrganismSources(page, world = {}) {
    const asked = [];
    const ncbi = world.ncbi || {};
    const kegg = world.kegg || {};
    const obis = world.obis || {};
    const gbif = world.gbif || {};
    const note = (route) => {
        const url = new URL(route.request().url());
        asked.push(`${url.hostname}${decodeURIComponent(url.pathname)}${url.search}`);
        return url;
    };
    const json = (route, body) => route.fulfill({ json: body, headers: { 'Access-Control-Allow-Origin': '*' } });
    const missing = (route) =>
        route.fulfill({ status: 404, body: '', headers: { 'Access-Control-Allow-Origin': '*' } });
    const idOf = (key) =>
        /^\d+$/.test(key) ? key : Object.keys(ncbi).find((id) => ncbi[id].name.toLowerCase() === key.toLowerCase());

    await page.route('https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy/**', (route) => {
        const path = decodeURIComponent(note(route).pathname.replace('/datasets/v2/taxonomy/', ''));
        if (path.startsWith('taxon_suggest/')) {
            const q = path.slice('taxon_suggest/'.length).toLowerCase();
            const hits = Object.entries(ncbi)
                .filter(([, t]) => t.name.toLowerCase().includes(q))
                .map(([id, t]) => ({ sci_name: t.name, tax_id: id, rank: t.rank.toUpperCase() }));
            return json(route, hits.length ? { sci_name_and_ids: hits } : {});
        }
        const m = path.match(/^taxon\/([^/]+)(\/dataset_report)?$/);
        if (!m) return missing(route);
        const ids = m[1].split(',').map(idOf);
        if (m[2]) {
            const t = ncbi[ids[0]];
            if (!t) return json(route, { reports: [] });
            // Its classification: the names of its lineage's ranks, its species
            const classification = {};
            for (const id of [...(t.parents || []), Number(ids[0])]) {
                const u = ncbi[id];
                if (u && RANKS.includes(u.rank)) classification[u.rank] = { id: Number(id), name: u.name };
            }
            if (t.species && ncbi[t.species]) classification.species = { id: t.species, name: ncbi[t.species].name };
            return json(route, {
                reports: [
                    {
                        taxonomy: {
                            tax_id: Number(ids[0]),
                            rank: t.rank.toUpperCase(),
                            current_scientific_name: { name: t.name },
                            classification,
                            parents: t.parents || [],
                        },
                    },
                ],
            });
        }
        return json(route, {
            taxonomy_nodes: ids.map((id) =>
                ncbi[id]
                    ? {
                          taxonomy: {
                              tax_id: Number(id),
                              organism_name: ncbi[id].name,
                              rank: ncbi[id].rank.toUpperCase(),
                              children: ncbi[id].children || [],
                          },
                      }
                    : { errors: [{ reason: 'not a recognized NCBI Taxonomy name' }] }
            ),
        });
    });

    await page.route('https://api.obis.org/v3/**', (route) => {
        const url = note(route);
        if (url.pathname.startsWith('/v3/taxon/complete/verbose/')) {
            const q = decodeURIComponent(url.pathname.split('/').pop()).toLowerCase();
            return json(
                route,
                Object.entries(obis)
                    .filter(([name]) => name.toLowerCase().includes(q))
                    .map(([name, s]) => ({
                        id: s.id,
                        scientificName: name,
                        acceptedNameUsageID: String(s.id),
                        rank: 'Species',
                    }))
            );
        }
        if (url.pathname === '/v3/occurrence') {
            const id = Number(url.searchParams.get('taxonid'));
            const records = Object.values(obis).find((s) => s.id === id)?.records || [];
            const after = url.searchParams.get('after');
            const start = after ? records.findIndex((r) => r.id === after) + 1 : 0;
            const size = Number(url.searchParams.get('size')) || 10000;
            return json(route, { total: records.length, results: records.slice(start, start + size) });
        }
        return missing(route);
    });

    await page.route('https://api.gbif.org/v1/**', (route) => {
        const url = note(route);
        if (url.pathname === '/v1/species/suggest') {
            const q = (url.searchParams.get('q') || '').toLowerCase();
            return json(
                route,
                Object.entries(gbif)
                    .filter(([name]) => name.toLowerCase().includes(q))
                    .map(([name, s]) => ({ key: s.key, canonicalName: name, rank: 'SPECIES' }))
            );
        }
        if (url.pathname === '/v1/species/match') {
            const name = url.searchParams.get('name') || '';
            const s = gbif[name];
            return json(
                route,
                s ? { usageKey: s.key, matchType: 'EXACT', canonicalName: name } : { matchType: 'NONE' }
            );
        }
        if (url.pathname === '/v1/occurrence/search') {
            const key = Number(url.searchParams.get('taxonKey'));
            const records = Object.values(gbif).find((s) => s.key === key)?.records || [];
            const offset = Number(url.searchParams.get('offset')) || 0;
            const limit = Number(url.searchParams.get('limit')) || 300;
            return json(route, {
                count: records.length,
                endOfRecords: offset + limit >= records.length,
                results: records.slice(offset, offset + limit),
            });
        }
        return missing(route);
    });

    await page.route('**/api/cors-proxy.php/rest.kegg.jp/**', (route) => {
        const path = decodeURIComponent(new URL(route.request().url()).pathname.split('/rest.kegg.jp/')[1] || '');
        const text = (body) => route.fulfill({ contentType: 'text/plain', body });
        if (path === 'list/genome') {
            note(route);
            const lines = Object.entries(kegg).map(
                ([code, g], i) => `T9${String(i).padStart(4, '0')}\t${code}; ${g.name}`
            );
            return text(lines.map((l) => `${l}\n`).join(''));
        }
        if (path === 'link/reaction/ko') {
            note(route);
            return text(world.koReactions || '');
        }
        if (path === 'get/br:br08610/json') {
            note(route);
            return route.fulfill({ json: world.keggTaxonomy || { name: 'br08610', children: [] } });
        }
        // KEGG's global metabolic map (the SON view of added organisms), when the world draws one
        if (path === 'get/map01100/conf' && world.keggMap) {
            note(route);
            return text(world.keggMap);
        }
        let m = path.match(/^get\/br:([a-z0-9]+)00001\/json$/);
        if (m) {
            note(route);
            return kegg[m[1]] ? route.fulfill({ json: kegg[m[1]].brite }) : route.fulfill({ status: 404, body: '' });
        }
        m = path.match(/^get\/gn:([a-z0-9]+)$/);
        if (m) {
            note(route);
            const g = kegg[m[1]];
            return g
                ? text(`ENTRY       T99999            Complete  Genome\nTAXONOMY    TAX:${g.taxon}\n`)
                : route.fulfill({ status: 404, body: '' });
        }
        return route.fallback();
    });
    await page.route('https://en.wikipedia.org/w/api.php**', (route) => {
        const name = note(route).searchParams.get('titles') || '';
        const w = (world.wikipedia || {})[name];
        if (!w) return json(route, { query: { pages: [{ title: name, missing: true }] } });
        const file = encodeURIComponent(w.file);
        // A picture Commons does not hold (a file of Wikipedia's own)
        const where = w.local ? 'en' : 'commons';
        return json(route, {
            query: {
                pages: [
                    {
                        title: name,
                        pageimage: w.file,
                        thumbnail: {
                            source: `https://thumb.wikimedia.org/wikipedia/${where}/thumb/a/ab/${file}/330px-${file}`,
                        },
                    },
                ],
            },
        });
    });
    await page.route('https://commons.wikimedia.org/w/api.php**', (route) => {
        const title = note(route).searchParams.get('titles') || '';
        const w = Object.values(world.wikipedia || {}).find((x) => !x.local && `File:${x.file}` === title);
        const imageinfo = w && [
            {
                descriptionurl: `https://commons.wikimedia.org/wiki/File:${w.file}`,
                extmetadata: { Artist: { value: w.artist }, LicenseShortName: { value: w.licence } },
            },
        ];
        return json(route, { query: { pages: { 1: imageinfo ? { title, imageinfo } : { title, missing: '' } } } });
    });
    // The pictures themselves
    for (const host of ['thumb.wikimedia.org', 'upload.wikimedia.org', 'inaturalist-open-data.s3.amazonaws.com']) {
        await page.route(`https://${host}/**`, (route) =>
            route.fulfill({ contentType: 'image/png', body: PIXEL, headers: CORS })
        );
    }
    return asked;
}

/** An OBIS record */
export function obisRecord(id, lon, lat, { depth, date = '2020-05-01', absence = false, dataset = 'A survey' } = {}) {
    return {
        id,
        decimalLongitude: lon,
        decimalLatitude: lat,
        ...(depth !== undefined && { depth }),
        eventDate: date,
        scientificName: 'Prochlorococcus marinus',
        basisOfRecord: 'MaterialSample',
        datasetName: dataset,
        dataset_id: `ds-${id}`,
        institutionCode: 'IFREMER',
        absence,
    };
}

/** A GBIF record */
export function gbifRecord(key, lon, lat, { depth, elevation, date = '2021-06-02', obisNetwork = false, photo } = {}) {
    return {
        key,
        decimalLongitude: lon,
        decimalLatitude: lat,
        ...(depth !== undefined && { depth }),
        ...(elevation !== undefined && { elevation }),
        eventDate: date,
        scientificName: 'Prochlorococcus marinus',
        basisOfRecord: 'HUMAN_OBSERVATION',
        datasetName: 'Observations',
        institutionCode: 'iNaturalist',
        country: 'France',
        license: 'http://creativecommons.org/licenses/by-nc/4.0/legalcode',
        networkKeys: obisNetwork ? ['2b7c7b4f-4d4f-40d3-94de-c28b6fa054a6'] : [],
        // Its own photo (an iNaturalist observation's)
        ...(photo && {
            media: [
                {
                    type: 'StillImage',
                    identifier: photo,
                    license: 'http://creativecommons.org/licenses/by-nc/4.0/',
                    creator: 'A. Diver',
                    publisher: 'iNaturalist',
                },
            ],
        }),
    };
}

/**
 * A small world: Prochlorococcus marinus MED4 in NCBI's tree, KEGG's genome
 * pmm (two genes, three reactions), OBIS and GBIF records of its species;
 * Candidatus Benthobacter isfjordensis, of which KEGG has no genome, its
 * class's genome afo (Acidimicrobium ferrooxidans) the nearest; KEGG's
 * taxonomy of the two.
 */
export const WORLD = {
    ncbi: {
        2: { name: 'Bacteria', rank: 'domain', children: [1117, 201174], parents: [1, 131567] },
        1117: { name: 'Cyanobacteriota', rank: 'phylum', children: [1218], parents: [1, 131567, 2] },
        1218: { name: 'Prochlorococcus', rank: 'genus', children: [1219], parents: [1, 131567, 2, 1117] },
        1219: {
            name: 'Prochlorococcus marinus',
            rank: 'species',
            children: [59919],
            parents: [1, 131567, 2, 1117, 1218],
            species: 1219,
        },
        59919: {
            name: 'Prochlorococcus marinus subsp. pastoris str. CCMP1986',
            rank: 'strain',
            children: [],
            parents: [1, 131567, 2, 1117, 1218, 1219],
            species: 1219,
        },
        201174: { name: 'Actinomycetota', rank: 'phylum', children: [84992], parents: [1, 131567, 2] },
        84992: { name: 'Acidimicrobiia', rank: 'class', children: [3350157], parents: [1, 131567, 2, 201174] },
        3350157: {
            name: 'Candidatus Benthobacterales',
            rank: 'order',
            children: [3350158],
            parents: [1, 131567, 2, 201174, 84992],
        },
        3350158: {
            name: 'Candidatus Benthobacteraceae',
            rank: 'family',
            children: [3350159],
            parents: [1, 131567, 2, 201174, 84992, 3350157],
        },
        3350159: {
            name: 'Candidatus Benthobacter',
            rank: 'genus',
            children: [3350161],
            parents: [1, 131567, 2, 201174, 84992, 3350157, 3350158],
        },
        3350161: {
            name: 'Candidatus Benthobacter isfjordensis',
            rank: 'species',
            children: [],
            parents: [1, 131567, 2, 201174, 84992, 3350157, 3350158, 3350159],
        },
    },
    kegg: {
        afo: {
            name: 'Acidimicrobium ferrooxidans',
            taxon: 525909,
            brite: {
                name: 'ko00001',
                children: [
                    {
                        name: '09100 Metabolism',
                        children: [
                            {
                                name: '09101 Carbohydrate metabolism',
                                children: [
                                    {
                                        name: '00010 Glycolysis / Gluconeogenesis [PATH:afo00010]',
                                        children: [
                                            {
                                                name: 'Afer_0001 pgi; isomerase\tK01810 GPI; glucose-6-phosphate isomerase [EC:5.3.1.9]',
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                ],
            },
        },
        pmm: {
            name: 'Prochlorococcus marinus subsp. pastoris CCMP1986',
            taxon: 59919,
            brite: {
                name: 'ko00001',
                children: [
                    {
                        name: '09100 Metabolism',
                        children: [
                            {
                                name: '09101 Carbohydrate metabolism',
                                children: [
                                    {
                                        name: '00010 Glycolysis / Gluconeogenesis [PATH:pmm00010]',
                                        children: [
                                            { name: 'PMM0001 glk; glucokinase\tK00845 glk; glucokinase [EC:2.7.1.2]' },
                                            {
                                                name: 'PMM0002 pgi; isomerase\tK01810 GPI; glucose-6-phosphate isomerase [EC:5.3.1.9]',
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                ],
            },
        },
    },
    koReactions: 'ko:K00845\trn:R00299\nko:K00845\trn:R01600\nko:K01810\trn:R02740\n',
    // KEGG's global map: glucose to fructose 6-phosphate (pmm's three reactions, afo's last), and a compound none reaches
    keggMap: [
        'rect (0,0) (500,300)\t/kegg-bin/show_pathway?map00010\tmap00010: Glycolysis / Gluconeogenesis',
        'filled_circ (100,100) 4\t/dbget-bin/www_bget?C00031\tC00031 (D-Glucose)',
        'filled_circ (200,100) 4\t/dbget-bin/www_bget?C00092\tC00092 (D-Glucose 6-phosphate)',
        'filled_circ (100,200) 4\t/dbget-bin/www_bget?C00267\tC00267 (alpha-D-Glucose)',
        'filled_circ (200,200) 4\t/dbget-bin/www_bget?C00668\tC00668 (alpha-D-Glucose 6-phosphate)',
        'filled_circ (300,200) 4\t/dbget-bin/www_bget?C05345\tC05345 (beta-D-Fructose 6-phosphate)',
        'filled_circ (400,100) 4\t/dbget-bin/www_bget?C00118\tC00118 (D-Glyceraldehyde 3-phosphate)',
        'line (100,100,200,100) 1\t/dbget-bin/www_bget?K00845+R00299\tK00845, R00299',
        'line (100,200,200,200) 1\t/dbget-bin/www_bget?K00845+R01600\tK00845, R01600',
        'line (200,200,300,200) 1\t/dbget-bin/www_bget?K01810+R02740\tK01810, R02740',
    ].join('\n'),
    wikipedia: {
        'Prochlorococcus marinus': {
            file: 'Prochlorococcus_marinus.jpg',
            artist: '<div class="fn value">\nA. <b>Micrographer</b></div>',
            licence: 'CC BY-SA 4.0',
        },
    },
    keggTaxonomy: {
        name: 'br08610',
        children: [
            {
                name: 'Bacteria',
                children: [
                    {
                        name: 'Bacillati',
                        children: [
                            {
                                name: 'Cyanobacteriota',
                                children: [
                                    {
                                        name: 'Prochlorococcus',
                                        children: [{ name: 'pmm  Prochlorococcus marinus subsp. pastoris CCMP1986' }],
                                    },
                                ],
                            },
                            {
                                name: 'Actinomycetota',
                                children: [
                                    {
                                        name: 'Acidimicrobiia',
                                        children: [
                                            {
                                                name: 'Acidimicrobium',
                                                children: [{ name: 'afo  Acidimicrobium ferrooxidans' }],
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                ],
            },
        ],
    },
    obis: {
        'Prochlorococcus marinus': {
            id: 345516,
            records: [
                obisRecord('a1', 6.52, 43.12, { depth: 5 }),
                obisRecord('a2', -158, 22.75, { depth: 150 }),
                obisRecord('a3', 10, 40, { depth: 20, absence: true }),
            ],
        },
    },
    gbif: {
        'Prochlorococcus marinus': {
            key: 3215941,
            records: [
                // OBIS's own (same place and day): left out
                gbifRecord(11, 6.52, 43.12, { depth: 5, date: '2020-05-01T10:00' }),
                // Published through the OBIS network: left out
                gbifRecord(12, 5, 42, { depth: 10, obisNetwork: true }),
                // A lake's floor on land, and one at sea
                gbifRecord(13, 6.6, 45.9, { elevation: 372, depth: 30 }),
                gbifRecord(14, 4, 41, {
                    depth: 30,
                    photo: 'https://inaturalist-open-data.s3.amazonaws.com/photos/14/original.jpg',
                }),
            ],
        },
    },
};
