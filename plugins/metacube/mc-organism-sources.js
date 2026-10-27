/**
 * Where MetaCube > Create > Organism finds organisms (mc-organism-panel.js):
 * one search over KEGG's genomes (organisms with a metabolism: their
 * pathways and reactions), NCBI's taxonomy (every named organism, and its
 * tree level by level), OBIS's and GBIF's taxa (their records hold
 * positions); an organism's record across them (sample.organism,
 * docs/metacube-model-contract.md §8); a KEGG genome's metabolism as sample
 * rows (mc-kegg-metabolism.js); a species' nearest relatives with a KEGG
 * genome (KEGG's organisms in NCBI's taxonomy) and what each source holds of
 * it. NCBI, OBIS and GBIF answer browsers directly; KEGG through PRISM's
 * proxy (api/cors-proxy.php). KEGG's genome list, its taxonomy and its KO →
 * reaction table are kept a week (mc-kept.js).
 */
import { dataUrl } from '../../src/utils/appUrls.js';
import { getJson, getText } from './mc-fetch.js';
import { keptOr } from './mc-kept.js';
import { genomeTaxon, metabolismRows, parseKOReactions, parseMetabolismPathways } from './mc-kegg-metabolism.js';
import { siteCount } from './mc-ncbi-sites.js';
import { gbifCount, gbifTaxon, obisCount, obisTaxon } from './mc-occurrences.js';

const NCBI = 'https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy';
const OBIS = 'https://api.obis.org/v3';
const GBIF = 'https://api.gbif.org/v1';
const KEGG = 'api/cors-proxy.php/rest.kegg.jp';
const KEPT_KEGG = 'metacube-kegg';
const SUGGESTIONS = 10; // per source
const BATCH = 200; // NCBI taxa per request
const CHILDREN_MAX = 1000; // a level of the tree shown at most (the search finds the others)
// A species' relatives looked for in KEGG, nearest first (not past its class)
const RELATIVE_RANKS = ['genus', 'family', 'order', 'class'];

/** The tree's first level: NCBI's domains (and the viruses) */
export const ROOTS = [
    { id: 2, name: 'Bacteria', rank: 'domain' },
    { id: 2157, name: 'Archaea', rank: 'domain' },
    { id: 2759, name: 'Eukaryota', rank: 'domain' },
    { id: 10239, name: 'Viruses', rank: 'acellular root' },
];

/**
 * Organisms whose name holds the term, from the four sources at once (one
 * failing leaves the others), one entry per name with its sources.
 * @param {string} term
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<{name: string, rank: string, ncbi?: Object, kegg?: Object, obis?: Object, gbif?: Object}[]>}
 */
export async function suggest(term, { signal } = {}) {
    const q = term.trim();
    if (q.length < 2) return [];
    const [ncbi, kegg, obis, gbif] = await Promise.all(
        [suggestNcbi, suggestKegg, suggestObis, suggestGbif].map((source) =>
            source(q, signal).catch((err) => {
                if (!signal?.aborted) console.warn(`[Organisms] ${source.name}: ${err.message}`);
                return [];
            })
        )
    );
    const byName = new Map();
    for (const hit of [...ncbi, ...kegg, ...obis, ...gbif]) {
        const key = hit.name.toLowerCase();
        const entry = byName.get(key) ?? { name: hit.name, rank: hit.rank };
        Object.assign(entry, { [hit.source]: hit.ref }, entry.rank ? {} : { rank: hit.rank });
        byName.set(key, entry);
    }
    // A KEGG code typed first, then the names starting with the term
    const lower = q.toLowerCase();
    const order = (e) => (e.kegg?.code === lower ? 0 : e.name.toLowerCase().startsWith(lower) ? 1 : 2);
    return [...byName.values()].sort((a, b) => order(a) - order(b));
}

async function suggestNcbi(q, signal) {
    const url = (filter) => `${NCBI}/taxon_suggest/${encodeURIComponent(q)}?limit=${SUGGESTIONS}${filter}`;
    // Species (NCBI's default), higher taxa (a genus, an order...), the exact name typed (a "Candidatus ..." one)
    const [species, higher, exact] = await Promise.all([
        getJson(url(''), signal, 'NCBI'),
        getJson(url('&tax_rank_filter=higher_taxon'), signal, 'NCBI').catch(() => ({})),
        ncbiByName(q, signal).catch(() => null),
    ]);
    const hits = [...(species.sci_name_and_ids || []), ...(higher.sci_name_and_ids || [])].map((s) => ({
        name: s.sci_name,
        rank: s.rank,
        id: s.tax_id,
    }));
    if (exact) hits.unshift(exact);
    return hits.map((s) => ({
        source: 'ncbi',
        name: s.name,
        rank: (s.rank || '').toLowerCase().replace(/_/g, ' '),
        ref: { id: Number(s.id) },
    }));
}

async function suggestKegg(q) {
    const lower = q.toLowerCase();
    const hits = (await keggGenomes()).filter((g) => g.code === lower || g.name.toLowerCase().includes(lower));
    hits.sort(
        (a, b) => Number(!a.name.toLowerCase().startsWith(lower)) - Number(!b.name.toLowerCase().startsWith(lower))
    );
    return hits.slice(0, SUGGESTIONS).map((g) => ({ source: 'kegg', name: g.name, rank: 'genome', ref: g }));
}

async function suggestObis(q, signal) {
    const list = await getJson(`${OBIS}/taxon/complete/verbose/${encodeURIComponent(q)}`, signal, 'OBIS');
    return (Array.isArray(list) ? list : []).slice(0, SUGGESTIONS).map((t) => ({
        source: 'obis',
        name: t.scientificName,
        rank: (t.rank || '').toLowerCase(),
        ref: { id: Number(t.acceptedNameUsageID) || Number(t.id), name: t.scientificName },
    }));
}

async function suggestGbif(q, signal) {
    const list = await getJson(
        `${GBIF}/species/suggest?limit=${SUGGESTIONS}&q=${encodeURIComponent(q)}`,
        signal,
        'GBIF'
    );
    return (Array.isArray(list) ? list : []).map((s) => ({
        source: 'gbif',
        name: s.canonicalName || s.scientificName,
        rank: (s.rank || '').toLowerCase(),
        ref: { key: s.key, name: s.canonicalName || s.scientificName },
    }));
}

/**
 * KEGG's genomes (list/genome), kept a week.
 * @returns {Promise<{code: string, entry: string, name: string}[]>}
 */
export function keggGenomes() {
    return keptOr(KEPT_KEGG, 'genomes', async () => {
        const text = await getText(dataUrl(`${KEGG}/list/genome`), null, 'KEGG');
        const genomes = [];
        for (const line of text.split('\n')) {
            const m = line.match(/^(T\d+)\t([a-z0-9]+); (.+)$/);
            if (m) genomes.push({ entry: m[1], code: m[2], name: m[3].trim() });
        }
        return genomes;
    });
}

/** @returns {Object[]} The KEGG genomes of a species: their names start with its own */
export function genomesOfSpecies(genomes, species) {
    const lower = species.toLowerCase();
    return genomes.filter((g) => {
        const name = g.name.toLowerCase();
        return name === lower || name.startsWith(`${lower} `);
    });
}

/**
 * NCBI taxa by id: their name, rank and children.
 * @param {number[]} ids
 * @returns {Promise<{id: number, name: string, rank: string, children: number[]}[]>}
 */
export async function ncbiTaxa(ids, signal) {
    const taxa = [];
    for (let i = 0; i < ids.length; i += BATCH) {
        const data = await getJson(`${NCBI}/taxon/${ids.slice(i, i + BATCH).join(',')}`, signal, 'NCBI');
        for (const node of data.taxonomy_nodes || []) {
            const t = node.taxonomy;
            if (!t?.tax_id) continue;
            taxa.push({
                id: t.tax_id,
                name: t.organism_name,
                rank: (t.rank || 'no rank').toLowerCase().replace(/_/g, ' '),
                children: t.children || [],
            });
        }
    }
    return taxa;
}

/**
 * A taxon's children in NCBI's tree, by name (the first CHILDREN_MAX).
 * @returns {Promise<{taxa: Object[], more: number}>} more: those not shown
 */
export async function ncbiChildren(taxon, signal) {
    const ids = taxon.children ?? (await ncbiTaxa([taxon.id], signal))[0]?.children ?? [];
    const taxa = await ncbiTaxa(ids.slice(0, CHILDREN_MAX), signal);
    taxa.sort((a, b) => a.name.localeCompare(b.name));
    return { taxa, more: Math.max(0, ids.length - CHILDREN_MAX) };
}

/**
 * An NCBI taxon's report: its name, rank, lineage, classification (the
 * names of its genus, family, order, …) and species (none above species: it
 * is not an organism to add).
 * @returns {Promise<{taxon: {id, name, rank}, species: {id, name}|null, lineage: number[], classification: Object}>}
 */
export async function ncbiOrganism(id, signal) {
    const data = await getJson(`${NCBI}/taxon/${id}/dataset_report`, signal, 'NCBI');
    const t = data.reports?.[0]?.taxonomy;
    if (!t) throw new Error(`NCBI: no taxon ${id}`);
    const species = t.classification?.species;
    return {
        taxon: { id: t.tax_id, name: t.current_scientific_name?.name, rank: (t.rank || '').toLowerCase() },
        species: species?.id ? { id: species.id, name: species.name } : null,
        lineage: t.parents || [],
        classification: t.classification || {},
    };
}

/**
 * The KEGG genomes nearest a species, up its NCBI lineage to its class:
 * those of the first of its genus, family, order and class KEGG has any of.
 * @param {Object} classification - NCBI's names by rank (ncbiOrganism)
 * @returns {Promise<{rank: string, name: string, genomes: {code, name}[]}|null>} null: none within its class
 */
export async function nearestRelatives(classification) {
    const index = await keggTaxonomy();
    for (const rank of RELATIVE_RANKS) {
        const name = classification?.[rank]?.name;
        const genomes = name ? index.get(name.toLowerCase()) : null;
        if (genomes?.length) return { rank, name, genomes };
    }
    return null;
}

let taxonomy = null;

/**
 * KEGG's organisms in NCBI's taxonomy (br:br08610, by NCBI's names), kept a
 * week: each taxon's name → the KEGG genomes below it.
 * @returns {Promise<Map<string, {code: string, name: string}[]>>}
 */
export function keggTaxonomy() {
    taxonomy ??= keptOr(KEPT_KEGG, 'br08610', () => getJson(dataUrl(`${KEGG}/get/br:br08610/json`), null, 'KEGG'))
        .then(indexTaxonomy)
        .catch((err) => {
            taxonomy = null;
            throw err;
        });
    return taxonomy;
}

/** br08610's tree → each taxon's name (lower case) → its genomes ("pmm  Prochlorococcus marinus …" leaves) */
function indexTaxonomy(root) {
    const index = new Map();
    const walk = (node, above) => {
        if (!node.children) {
            const m = (node.name || '').match(/^([a-z0-9]+)\s{2}(.+)$/);
            if (m) for (const list of above) list.push({ code: m[1], name: m[2].trim() });
            return;
        }
        const key = (node.name || '').toLowerCase();
        // Homonyms (a genus of plants and one of animals): their genomes together
        if (!index.has(key)) index.set(key, []);
        for (const child of node.children) walk(child, [...above, index.get(key)]);
    };
    for (const child of root.children || []) walk(child, []);
    return index;
}

/**
 * What NCBI, OBIS and GBIF hold of a species: its sample records with a
 * position field, its records; none fetched.
 * @param {{ncbiSpeciesId?: number, name: string}} species
 * @returns {Promise<{ncbi: number|null, obis: number|null, gbif: number|null}>} null: no answer
 */
export async function recordCounts({ ncbiSpeciesId, name }, signal) {
    const answer = (promise) => promise.catch(() => null);
    const [ncbi, obis, gbif] = await Promise.all([
        answer(ncbiSpeciesId ? siteCount({ id: ncbiSpeciesId }, signal) : Promise.resolve(0)),
        answer(obisTaxon(name, signal).then((t) => (t ? obisCount(t, signal) : 0))),
        answer(gbifTaxon(name, signal).then((t) => (t ? gbifCount(t, signal) : 0))),
    ]);
    return { ncbi, obis, gbif };
}

/**
 * An NCBI taxon by its scientific name (that exact name only).
 * @returns {Promise<{id: number, name: string, rank: string}|null>}
 */
export async function ncbiByName(name, signal) {
    const data = await getJson(`${NCBI}/taxon/${encodeURIComponent(name)}`, signal, 'NCBI');
    const t = data.taxonomy_nodes?.[0]?.taxonomy;
    return t?.tax_id && t.organism_name?.toLowerCase() === name.toLowerCase()
        ? { id: t.tax_id, name: t.organism_name, rank: t.rank }
        : null;
}

/** A KEGG genome's NCBI taxon (its entry's TAXONOMY line) */
export async function keggTaxon(code, signal) {
    const taxon = genomeTaxon(await getText(dataUrl(`${KEGG}/get/gn:${code}`), signal, 'KEGG'));
    if (!taxon) throw new Error(`KEGG: genome ${code} names no NCBI taxon`);
    return taxon;
}

/**
 * A KEGG genome's metabolism: its sample rows [pathway, EC numbers, reaction].
 * @returns {Promise<string[][]>}
 */
export async function keggMetabolism(code, signal) {
    const [brite, koReactions] = await Promise.all([
        getJson(dataUrl(`${KEGG}/get/br:${code}00001/json`), signal, 'KEGG'),
        keptOr(KEPT_KEGG, 'ko-reactions', async () =>
            Object.fromEntries(
                [...parseKOReactions(await getText(dataUrl(`${KEGG}/link/reaction/ko`), signal, 'KEGG'))].map(
                    ([ko, rs]) => [ko, [...rs]]
                )
            )
        ),
    ]);
    const map = new Map(Object.entries(koReactions).map(([ko, rs]) => [ko, new Set(rs)]));
    return metabolismRows(parseMetabolismPathways(brite), map).rows;
}

/**
 * The organism a pick names, across the sources, with its metabolism when it
 * is a KEGG genome: its NCBI taxon and species (through the genome's entry
 * for a KEGG pick), its species' OBIS and GBIF ids by the species' name; a
 * species KEGG has no genome of keeps its nearest relative's reactions
 * (`relative`: the first genome at its nearest rank) to light the SON view,
 * named as its relative's — it keeps no metabolism of its own. A source not
 * answering leaves its part out.
 * @param {{name: string, kegg?: Object, ncbi?: {id}, obis?: Object, gbif?: Object}} pick
 * @returns {Promise<{name: string, organism: Object, rows: string[][]}>}
 */
export async function resolveOrganism(pick, { signal } = {}) {
    const organism = {};
    let rows = [];
    let ncbiId = pick.ncbi?.id;
    let classification = null;
    if (pick.kegg) {
        organism.kegg = pick.kegg.code;
        rows = await keggMetabolism(pick.kegg.code, signal);
        ncbiId ??= await keggTaxon(pick.kegg.code, signal).catch(warn('KEGG'));
    }
    // A pick of OBIS or GBIF: NCBI's taxon of that name, when there is one
    ncbiId ??= (await ncbiByName(pick.name, signal).catch(warn('NCBI')))?.id;
    if (ncbiId) {
        const ncbi = await ncbiOrganism(ncbiId, signal).catch(warn('NCBI'));
        if (ncbi) {
            organism.ncbiTaxon = { id: ncbi.taxon.id, name: ncbi.taxon.name };
            if (ncbi.species) organism.ncbiSpecies = ncbi.species;
            classification = ncbi.classification;
        }
    }
    const species = organism.ncbiSpecies?.name ?? pick.gbif?.name ?? pick.obis?.name ?? pick.name;
    const [gbif, obis] = await Promise.all([
        gbifTaxon(species, signal).catch(warn('GBIF')),
        obisTaxon(species, signal).catch(warn('OBIS')),
    ]);
    if (gbif) organism.gbif = gbif;
    if (obis) organism.obis = obis;
    if (!pick.kegg && classification) {
        const relative = await relativeOf(species, classification, signal).catch(warn('KEGG'));
        if (relative) organism.relative = relative;
    }
    return { name: pick.kegg?.name ?? organism.ncbiTaxon?.name ?? pick.name, organism, rows };
}

/**
 * A species KEGG has no genome of: its nearest relative there, with its
 * reactions (a species with genomes of its own, added without one: none).
 * @returns {Promise<{kegg, name, rank, group, reactions: string[]}|null>}
 */
async function relativeOf(species, classification, signal) {
    if (genomesOfSpecies(await keggGenomes(), species).length) return null;
    const near = await nearestRelatives(classification);
    const genome = near?.genomes[0];
    if (!genome) return null;
    const rows = await keggMetabolism(genome.code, signal);
    const reactions = [...new Set(rows.map((row) => row[2]))].sort();
    return reactions.length
        ? { kegg: genome.code, name: genome.name, rank: near.rank, group: near.name, reactions }
        : null;
}

/** @returns {string} An organism's species name: what its point rows and samples share */
export function speciesName(organism) {
    return organism?.ncbiSpecies?.name ?? organism?.gbif?.name ?? organism?.obis?.name ?? null;
}

function warn(source) {
    return (err) => {
        console.warn(`[Organisms] ${source}: ${err.message}`);
        return null;
    };
}
