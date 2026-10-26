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
 * @param {string} [world.koReactions] - KEGG's link/reaction/ko table
 * @param {Object<string, {id: number, records: Object[]}>} [world.obis] - OBIS species by name
 * @param {Object<string, {key: number, records: Object[]}>} [world.gbif] - GBIF species by name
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
            const species = t.species && ncbi[t.species] ? { id: t.species, name: ncbi[t.species].name } : undefined;
            return json(route, {
                reports: [
                    {
                        taxonomy: {
                            tax_id: Number(ids[0]),
                            rank: t.rank.toUpperCase(),
                            current_scientific_name: { name: t.name },
                            classification: species ? { species } : {},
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
export function gbifRecord(key, lon, lat, { depth, elevation, date = '2021-06-02', obisNetwork = false } = {}) {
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
    };
}

/**
 * A small world: Prochlorococcus marinus MED4 in NCBI's tree, KEGG's genome
 * pmm (two genes, three reactions), OBIS and GBIF records of its species.
 */
export const PROCHLOROCOCCUS = {
    ncbi: {
        2: { name: 'Bacteria', rank: 'domain', children: [1117], parents: [1, 131567] },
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
    },
    kegg: {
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
                gbifRecord(14, 4, 41, { depth: 30 }),
            ],
        },
    },
};
