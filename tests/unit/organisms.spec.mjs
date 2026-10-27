/**
 * MetaCube's organisms (plugins/metacube/mc-kegg-metabolism.js,
 * mc-occurrences.js, mc-organism-sources.js), the sources stood in: a KEGG
 * genome's metabolism as sample rows; OBIS and GBIF records as points at
 * their depth or elevation (absences none), GBIF's without what OBIS holds,
 * read page after page up to their limit and kept a week; one search over
 * KEGG, NCBI, OBIS and GBIF; an organism's record across them.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { biosample, standInNcbi } from '../helpers/ncbi.mjs';
import { gbifRecord, obisRecord, WORLD, standInOrganismSources } from '../helpers/organisms.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__organisms-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
});

test("a KEGG genome's metabolism: a row per pathway and reaction, its KO's reactions, its EC numbers", async ({
    page,
}) => {
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async (world) => {
        const m = await import('../../plugins/metacube/mc-kegg-metabolism.js');
        const pathways = m.parseMetabolismPathways(world.kegg.pmm.brite);
        return {
            pathways: pathways.map((p) => [p.pathwayId, p.pathwayName, p.genes.map((g) => [g.ko, g.ec])]),
            ...m.metabolismRows(pathways, m.parseKOReactions(world.koReactions)),
            taxon: [m.genomeTaxon('ENTRY       T00142\nTAXONOMY    TAX:59919\n'), m.genomeTaxon('ENTRY x')],
        };
    }, WORLD);
    expect(r).toEqual({
        pathways: [
            [
                '00010',
                '00010 Glycolysis / Gluconeogenesis',
                [
                    ['K00845', ['2.7.1.2']],
                    ['K01810', ['5.3.1.9']],
                ],
            ],
        ],
        rows: [
            ['00010 Glycolysis / Gluconeogenesis', '2.7.1.2', 'R00299'],
            ['00010 Glycolysis / Gluconeogenesis', '2.7.1.2', 'R01600'],
            ['00010 Glycolysis / Gluconeogenesis', '5.3.1.9', 'R02740'],
        ],
        pathwayIds: ['00010'],
        uniqueReactions: ['R00299', 'R01600', 'R02740'],
        koCount: 2,
        taxon: [59919, null],
    });
});

test('OBIS and GBIF records as points: at their depth or elevation, absences none, their fields kept', async ({
    page,
}) => {
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(
        async ({ records }) => {
            const { obisFeature, gbifFeature } = await import('../../plugins/metacube/mc-occurrences.js');
            const [sea, absent, gbifSea, lake, land, flat] = records;
            const at = (f) => f?.geometry.coordinates ?? null;
            return {
                obis: [at(obisFeature(sea)), at(obisFeature(absent)), at(obisFeature({ ...sea, decimalLatitude: 95 }))],
                gbif: [at(gbifFeature(gbifSea)), at(gbifFeature(lake)), at(gbifFeature(land)), at(gbifFeature(flat))],
                obisFields: obisFeature(sea).properties,
                gbifFields: gbifFeature(gbifSea).properties,
            };
        },
        {
            records: [
                obisRecord('a1', 6.52, 43.12, { depth: 5 }),
                obisRecord('a3', 10, 40, { depth: 20, absence: true }),
                gbifRecord(14, 4, 41, { depth: 30 }),
                gbifRecord(13, 6.6, 45.9, { elevation: 372, depth: 30 }),
                gbifRecord(15, 7, 46, { elevation: 1200 }),
                gbifRecord(16, 8, 47),
            ],
        }
    );
    expect(r.obis).toEqual([[6.52, 43.12, -5], null, null]);
    expect(r.gbif).toEqual([
        [4, 41, -30],
        [6.6, 45.9, 342],
        [7, 46, 1200],
        [8, 47],
    ]);
    expect(r.obisFields).toEqual({
        Organism: 'Prochlorococcus marinus',
        Dataset: 'A survey',
        Institution: 'IFREMER',
        Observed: '2020-05-01',
        Kind: 'Material sample',
        OBIS: 'https://obis.org/dataset/ds-a1',
    });
    expect(r.gbifFields).toEqual({
        Organism: 'Prochlorococcus marinus',
        Dataset: 'Observations',
        Institution: 'iNaturalist',
        Observed: '2021-06-02',
        Kind: 'Human observation',
        Country: 'France',
        Licence: 'CC BY-NC 4.0',
        GBIF: 'https://www.gbif.org/occurrence/14',
    });
});

test("GBIF's points leave out OBIS's; records read page after page up to the limit, kept a week", async ({ page }) => {
    // 301 GBIF records past the four of the world: two pages of 300
    const many = Array.from({ length: 301 }, (_, i) => gbifRecord(100 + i, -30 + i * 0.01, 10, { depth: 1 }));
    const world = {
        ...WORLD,
        gbif: {
            'Prochlorococcus marinus': {
                key: 3215941,
                records: [...WORLD.gbif['Prochlorococcus marinus'].records, ...many],
            },
        },
    };
    const asked = await standInOrganismSources(page, world);
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const o = await import('../../plugins/metacube/mc-occurrences.js');
        const obis = await o.obisOf({ id: 345516 });
        const gbif = await o.gbifOf({ key: 3215941 }, obis);
        const limited = await o.gbifRecords({ key: 3215941 }, { limit: 3 });
        const again = await o.gbifOf({ key: 3215941 }, obis);
        return {
            obis: obis.map((f) => f.geometry.coordinates),
            gbif: gbif.length,
            first: gbif.slice(0, 2).map((f) => f.properties.GBIF),
            limited: limited.map((f) => f.properties.GBIF),
            again: again.length,
            taxa: [
                await o.obisTaxon('Prochlorococcus marinus'),
                await o.gbifTaxon('Prochlorococcus marinus'),
                await o.gbifTaxon('Nothing here'),
            ],
        };
    });
    expect(r.obis).toEqual([
        [6.52, 43.12, -5],
        [-158, 22.75, -150],
    ]);
    // Records 11 (OBIS's place and day) and 12 (the OBIS network) left out: 2 + 301
    expect(r.gbif).toBe(303);
    expect(r.first).toEqual(['https://www.gbif.org/occurrence/13', 'https://www.gbif.org/occurrence/14']);
    // The limit counts the records read, those left out too (12, the OBIS network's); nothing else skipped there
    expect(r.limited).toEqual(['https://www.gbif.org/occurrence/11', 'https://www.gbif.org/occurrence/13']);
    expect(r.taxa).toEqual([
        { id: 345516, name: 'Prochlorococcus marinus' },
        { key: 3215941, name: 'Prochlorococcus marinus' },
        null,
    ]);
    const pages = asked.filter((a) => a.startsWith('api.gbif.org/v1/occurrence/search'));
    // Two pages for the species, one for the limited read; the second gbifOf kept (no request)
    expect(pages.map((a) => new URL(`https://${a}`).searchParams.get('offset'))).toEqual(['0', '300', '0']);
    expect(asked.filter((a) => a.startsWith('api.obis.org/v3/occurrence'))).toHaveLength(1);
});

test('one search over KEGG, NCBI, OBIS and GBIF; a pick resolved across them, with its metabolism', async ({
    page,
}) => {
    const asked = await standInOrganismSources(page, WORLD);
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const s = await import('../../plugins/metacube/mc-organism-sources.js');
        const hits = await s.suggest('prochlorococcus marinus');
        const byCode = await s.suggest('pmm');
        const genome = (await s.keggGenomes()).find((g) => g.code === 'pmm');
        const fromKegg = await s.resolveOrganism({ name: genome.name, kegg: genome });
        // A pick of GBIF's: NCBI's taxon of that name
        const fromGbif = await s.resolveOrganism({ name: 'Prochlorococcus marinus', gbif: { key: 3215941 } });
        return {
            hits: hits.map((h) => [h.name, h.rank, ['kegg', 'ncbi', 'obis', 'gbif'].filter((k) => h[k])]),
            byCode: byCode[0].name,
            fromKegg,
            fromGbif,
            species: [
                s.speciesName(fromKegg.organism),
                s.speciesName({ gbif: { name: 'Pelagia noctiluca' } }),
                s.speciesName(null),
            ],
            children: (await s.ncbiChildren({ id: 1218 })).taxa.map((t) => t.name),
            ofSpecies: s.genomesOfSpecies(await s.keggGenomes(), 'Prochlorococcus marinus').map((g) => g.code),
        };
    });
    expect(r.hits).toEqual([
        ['Prochlorococcus marinus', 'species', ['ncbi', 'obis', 'gbif']],
        ['Prochlorococcus marinus subsp. pastoris str. CCMP1986', 'strain', ['ncbi']],
        ['Prochlorococcus marinus subsp. pastoris CCMP1986', 'genome', ['kegg']],
    ]);
    expect(r.byCode).toBe('Prochlorococcus marinus subsp. pastoris CCMP1986');
    expect(r.fromKegg).toEqual({
        name: 'Prochlorococcus marinus subsp. pastoris CCMP1986',
        organism: {
            kegg: 'pmm',
            ncbiTaxon: { id: 59919, name: 'Prochlorococcus marinus subsp. pastoris str. CCMP1986' },
            ncbiSpecies: { id: 1219, name: 'Prochlorococcus marinus' },
            gbif: { key: 3215941, name: 'Prochlorococcus marinus' },
            obis: { id: 345516, name: 'Prochlorococcus marinus' },
        },
        rows: [
            ['00010 Glycolysis / Gluconeogenesis', '2.7.1.2', 'R00299'],
            ['00010 Glycolysis / Gluconeogenesis', '2.7.1.2', 'R01600'],
            ['00010 Glycolysis / Gluconeogenesis', '5.3.1.9', 'R02740'],
        ],
    });
    expect(r.fromGbif).toEqual({
        name: 'Prochlorococcus marinus',
        organism: {
            ncbiTaxon: { id: 1219, name: 'Prochlorococcus marinus' },
            ncbiSpecies: { id: 1219, name: 'Prochlorococcus marinus' },
            gbif: { key: 3215941, name: 'Prochlorococcus marinus' },
            obis: { id: 345516, name: 'Prochlorococcus marinus' },
        },
        rows: [],
    });
    expect(r.species).toEqual(['Prochlorococcus marinus', 'Pelagia noctiluca', null]);
    expect(r.children).toEqual(['Prochlorococcus marinus']);
    expect(r.ofSpecies).toEqual(['pmm']);
    // KEGG's genome list and KO table read once (kept a week)
    expect(asked.filter((a) => a.endsWith('rest.kegg.jp/list/genome'))).toHaveLength(1);
    expect(asked.filter((a) => a.endsWith('rest.kegg.jp/link/reaction/ko'))).toHaveLength(1);
});

test('a species KEGG has no genome of: its nearest relatives up its lineage; what each source holds of one', async ({
    page,
}) => {
    await standInNcbi(page, { 1219: [biosample(1, { lat_lon: '43.12 N 6.52 E' })] });
    await standInOrganismSources(page, WORLD);
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const s = await import('../../plugins/metacube/mc-organism-sources.js');
        const benthobacter = await s.ncbiOrganism(3350161);
        const marinus = await s.ncbiOrganism(1219);
        return {
            classification: Object.fromEntries(
                Object.entries(benthobacter.classification).map(([rank, t]) => [rank, t.name])
            ),
            benthobacter: await s.nearestRelatives(benthobacter.classification),
            marinus: await s.nearestRelatives(marinus.classification),
            none: await s.nearestRelatives({ genus: { name: 'Nothing here' } }),
            counts: [
                await s.recordCounts({ ncbiSpeciesId: 1219, name: 'Prochlorococcus marinus' }),
                await s.recordCounts({ ncbiSpeciesId: 3350161, name: 'Candidatus Benthobacter isfjordensis' }),
            ],
            // Added, it keeps its nearest relative's reactions (the SON view's light)
            relative: (await s.resolveOrganism({ name: 'Candidatus Benthobacter isfjordensis', ncbi: { id: 3350161 } }))
                .organism.relative,
            // Without "Candidatus": NCBI's higher taxa found too
            byGenus: (await s.suggest('Benthobacter')).map((h) => [h.name, h.rank]),
        };
    });
    expect(r.classification).toEqual({
        domain: 'Bacteria',
        phylum: 'Actinomycetota',
        class: 'Acidimicrobiia',
        order: 'Candidatus Benthobacterales',
        family: 'Candidatus Benthobacteraceae',
        genus: 'Candidatus Benthobacter',
        species: 'Candidatus Benthobacter isfjordensis',
    });
    expect(r.benthobacter).toEqual({
        rank: 'class',
        name: 'Acidimicrobiia',
        genomes: [{ code: 'afo', name: 'Acidimicrobium ferrooxidans' }],
    });
    expect(r.marinus).toEqual({
        rank: 'genus',
        name: 'Prochlorococcus',
        genomes: [{ code: 'pmm', name: 'Prochlorococcus marinus subsp. pastoris CCMP1986' }],
    });
    expect(r.none).toBeNull();
    expect(r.relative).toEqual({
        kegg: 'afo',
        name: 'Acidimicrobium ferrooxidans',
        rank: 'class',
        group: 'Acidimicrobiia',
        reactions: ['R02740'],
    });
    // OBIS's absence and GBIF's records of the OBIS network counted too: counts, not points
    expect(r.counts).toEqual([
        { ncbi: 1, obis: 3, gbif: 4 },
        { ncbi: 0, obis: 0, gbif: 0 },
    ]);
    expect(r.byGenus).toEqual([
        ['Candidatus Benthobacterales', 'order'],
        ['Candidatus Benthobacteraceae', 'family'],
        ['Candidatus Benthobacter', 'genus'],
        ['Candidatus Benthobacter isfjordensis', 'species'],
    ]);
});

test("a species' picture: Wikipedia's when Commons holds it, its author and licence; a GBIF record's own photo", async ({
    page,
}) => {
    await standInOrganismSources(page, {
        wikipedia: {
            ...WORLD.wikipedia,
            'Nonfree example': { file: 'Nonfree.jpg', artist: 'X', licence: 'Fair use', local: true },
        },
    });
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(
        async (record) => {
            const { speciesPicture } = await import('../../plugins/metacube/mc-pictures.js');
            const { gbifFeature } = await import('../../plugins/metacube/mc-occurrences.js');
            return {
                commons: await speciesPicture('Prochlorococcus marinus'),
                nonfree: await speciesPicture('Nonfree example'),
                none: await speciesPicture('Candidatus Benthobacter isfjordensis'),
                photo: gbifFeature(record).properties._picture,
            };
        },
        gbifRecord(14, 4, 41, {
            depth: 30,
            photo: 'https://inaturalist-open-data.s3.amazonaws.com/photos/14/original.jpg',
        })
    );
    expect(r.commons).toEqual({
        url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Prochlorococcus_marinus.jpg/330px-Prochlorococcus_marinus.jpg',
        page: 'https://commons.wikimedia.org/wiki/File:Prochlorococcus_marinus.jpg',
        credit: 'A. Micrographer',
        licence: 'CC BY-SA 4.0',
        source: 'Wikimedia Commons',
    });
    expect(r.nonfree).toBeNull();
    expect(r.none).toBeNull();
    // iNaturalist's medium size rather than its original
    expect(r.photo).toEqual({
        url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/14/medium.jpg',
        page: 'https://www.gbif.org/occurrence/14',
        credit: 'A. Diver',
        licence: 'CC BY-NC 4.0',
        source: 'iNaturalist via GBIF',
    });
});

test("a point's tooltip: its fields as text, web addresses as links, its own photo before its layer's picture", async ({
    page,
}) => {
    await page.goto(HARNESS_URL);
    const r = await page.evaluate(async () => {
        const { featureTooltipHTML } = await import('../../src/ui/providers/GeoTectonicTooltipProvider.js');
        const photo = {
            url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/14/medium.jpg',
            page: 'https://www.gbif.org/occurrence/14',
            credit: 'A <b>Diver</b>',
            licence: 'CC BY-NC 4.0',
            source: 'iNaturalist via GBIF',
        };
        const feature = {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [6.5, 43.1, -5] },
            properties: {
                Dataset: '<img src=x onerror="window.hacked=1">',
                GBIF: 'https://www.gbif.org/occurrence/14',
                Note: 'javascript:alert(1)',
                _picture: photo,
            },
        };
        const style = {
            label: 'Row <i>x</i>',
            color: 0x00e5ff,
            ownHeights: true,
            picture: { url: 'https://thumb.wikimedia.org/a.jpg' },
        };
        const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
        const doc = parse(featureTooltipHTML(null, { name: 'Row' }, feature, style));
        const plain = parse(
            featureTooltipHTML(null, { name: 'Row' }, { ...feature, properties: { Dataset: 'A survey' } }, style)
        );
        return {
            images: [...doc.images].map((i) => i.getAttribute('src')),
            layerPicture: [...plain.images].map((i) => i.getAttribute('src')),
            tags: doc.body.querySelectorAll('b, i, script').length,
            title: doc.body.firstElementChild.firstElementChild.textContent,
            cells: [...doc.querySelectorAll('td')].map((td) => td.textContent),
            links: [...doc.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent]),
        };
    });
    expect(r.images).toEqual(['https://inaturalist-open-data.s3.amazonaws.com/photos/14/medium.jpg']);
    expect(r.layerPicture).toEqual(['https://thumb.wikimedia.org/a.jpg']);
    expect(r.tags).toBe(0);
    expect(r.title).toBe('Row <i>x</i>');
    expect(r.cells).toEqual([
        'Dataset',
        '<img src=x onerror="window.hacked=1">',
        'GBIF',
        'https://www.gbif.org/occurrence/14',
        'Note',
        'javascript:alert(1)',
    ]);
    expect(r.links).toEqual([
        ['https://www.gbif.org/occurrence/14', 'A <b>Diver</b> · CC BY-NC 4.0 · iNaturalist via GBIF'],
        ['https://www.gbif.org/occurrence/14', 'https://www.gbif.org/occurrence/14'],
    ]);
});
