#!/usr/bin/env node
/**
 * venn_convert.js — Preprocessing: the KEGG BRITE hierarchies (ko00001) of an
 * example's strains → a deterministic MetaCube Venn asset (metacube-venn/v1),
 * each strain with its organism (KEGG code, NCBI taxon and species).
 *
 *   node plugins/metacube/tools/venn_convert.js legionella              (Giuseppe's BRITE files)
 *   node plugins/metacube/tools/venn_convert.js prochlorococcus         (BRITE from KEGG REST)
 *   node plugins/metacube/tools/venn_convert.js legionella --organisms  (adds each strain's organism
 *                                                                        to the existing asset, nothing else)
 *
 * Mapping rule:
 *   1. Parse each BRITE JSON under "09100 Metabolism"
 *   2. Extract KO numbers from leaf nodes (primary identity)
 *   3. Download KEGG KO→Reaction link table (one-time)
 *   4. Map each KO to its KEGG reaction(s) — retaining 1:N where legitimate
 *   5. EC numbers from leaves serve as cross-check / annotation
 *   6. One reaction appearing via multiple KOs in the same strain still counts once for membership
 *   7. One reaction in multiple pathways = one membership, multiple pathway annotations
 *
 * Organism: the strain's KEGG genome entry (TAXONOMY TAX:n) → NCBI's taxonomy
 * report of that taxon (its species).
 *
 * Output: plugins/metacube/data/<preset>_venn.json
 */

import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

const KEGG_REST = 'https://rest.kegg.jp';
const KEGG_KO_REACTION_URL = `${KEGG_REST}/link/reaction/ko`;
const NCBI_TAXONOMY = 'https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy/taxon';

const PRESETS = {
    // Read-only originals of Prof. Giuseppe d'Auria's Legionella Venn
    legionella: {
        out: '../data/legionella_venn.json',
        dir: 'C:/xampp/htdocs/three.js/Giuseppe/Venn',
        provenanceSource: 'C:\\xampp\\htdocs\\three.js\\Giuseppe\\Venn\\',
        strains: [
            { name: 'Alcoy', code: 'lpa' },
            { name: 'Corby', code: 'lpc' },
            { name: 'Philadelphia', code: 'lpn' },
            { name: 'Paris', code: 'lpp' },
            { name: 'Lens', code: 'lpf' },
        ],
    },
    // Five ecotypes: high-light MED4 (Mediterranean) and MIT 9312, low-light NATL2A, SS120 and MIT 9313
    prochlorococcus: {
        out: '../data/prochlorococcus_venn.json',
        dir: null,
        provenanceSource: `${KEGG_REST}/get/br:<code>00001/json`,
        strains: [
            { name: 'MED4', code: 'pmm' },
            { name: 'MIT 9312', code: 'pmi' },
            { name: 'NATL2A', code: 'pmn' },
            { name: 'SS120', code: 'pma' },
            { name: 'MIT 9313', code: 'pmt' },
        ],
    },
};

const ORGANISM_SOURCE = `KEGG genome TAXONOMY (${KEGG_REST}/get/gn:<code>) → NCBI taxonomy species (${NCBI_TAXONOMY}/<id>/dataset_report)`;

// ── Parse BRITE JSON ────────────────────────────────────────────────────────
function parseMetabolismPathways(root) {
    const metabolism = root.children?.find(c => c.name?.startsWith('09100'));
    if (!metabolism) return [];

    const pathways = [];
    // Iterate metabolism sub-categories (09101, 09102, ...)
    for (const subCat of (metabolism.children || [])) {
        const subCatName = subCat.name || '';
        for (const pw of (subCat.children || [])) {
            const pwName = pw.name || '';
            // Extract pathway ID: "00010 Glycolysis / Gluconeogenesis [PATH:lpa00010]"
            const idMatch = pwName.match(/^(\d{5})\s/);
            if (!idMatch) continue;
            const pathwayId = idMatch[1];
            // Extract clean name (without [PATH:...])
            const cleanName = pwName.replace(/\s*\[PATH:[^\]]+\]/, '').trim();

            // Parse leaf nodes (genes) — skip empty pathways (listed but no genes)
            const leafChildren = pw.children || [];
            if (leafChildren.length === 0) continue;

            const genes = [];
            for (const leaf of leafChildren) {
                const text = leaf.name || '';
                // Format: "lpa_00654 glk; glucokinase\tK00845 glk; glucokinase [EC:2.7.1.2]"
                const koMatch = text.match(/\t(K\d{5})/);
                const ecMatches = [...text.matchAll(/EC:([\d.]+(?:\s+[\d.]+)*)/g)];
                const ecNumbers = ecMatches.flatMap(m => m[1].split(/\s+/));
                const locusMatch = text.match(/^(\S+)/);

                if (koMatch) {
                    genes.push({
                        locus: locusMatch ? locusMatch[1] : null,
                        ko: koMatch[1],
                        ec: ecNumbers,
                    });
                }
            }

            pathways.push({
                pathwayId,
                pathwayName: cleanName,
                subCategory: subCatName,
                genes,
            });
        }
    }
    return pathways;
}

// ── Download KO→Reaction mapping ────────────────────────────────────────────
async function fetchKOReactionMap() {
    console.log('Fetching KEGG KO→Reaction mapping...');
    const resp = await fetch(KEGG_KO_REACTION_URL);
    if (!resp.ok) throw new Error(`KEGG API error: ${resp.status}`);
    const text = await resp.text();
    const map = new Map(); // KO → Set<R-number>
    for (const line of text.trim().split('\n')) {
        const [koRaw, rnRaw] = line.split('\t');
        if (!koRaw || !rnRaw) continue;
        const ko = koRaw.replace('ko:', '');
        const rn = rnRaw.replace('rn:', '');
        if (!map.has(ko)) map.set(ko, new Set());
        map.get(ko).add(rn);
    }
    console.log(`  ${map.size} KOs → reactions loaded`);
    return map;
}

// ── A strain's BRITE hierarchy: from the preset's folder, else KEGG REST ────
async function readBrite(preset, code) {
    if (preset.dir) return JSON.parse(readFileSync(resolve(preset.dir, `${code}00001.json`), 'utf8'));
    const resp = await fetch(`${KEGG_REST}/get/br:${code}00001/json`);
    if (!resp.ok) throw new Error(`KEGG BRITE ${code}00001: HTTP ${resp.status}`);
    return resp.json();
}

// ── Each strain's organism: KEGG code, NCBI taxon, NCBI species ─────────────
async function fetchOrganisms(codes) {
    const taxa = new Map(); // code → NCBI taxon id
    for (const code of codes) {
        const resp = await fetch(`${KEGG_REST}/get/gn:${code}`);
        if (!resp.ok) throw new Error(`KEGG genome ${code}: HTTP ${resp.status}`);
        const m = (await resp.text()).match(/^TAXONOMY\s+TAX:(\d+)/m);
        if (!m) throw new Error(`KEGG genome ${code}: no TAXONOMY line`);
        taxa.set(code, Number(m[1]));
    }
    const resp = await fetch(`${NCBI_TAXONOMY}/${[...new Set(taxa.values())].join(',')}/dataset_report`);
    if (!resp.ok) throw new Error(`NCBI taxonomy: HTTP ${resp.status}`);
    const byId = new Map(((await resp.json()).reports || []).map(r => [r.taxonomy?.tax_id, r.taxonomy]));
    const organisms = new Map();
    for (const code of codes) {
        const t = byId.get(taxa.get(code));
        const species = t?.classification?.species;
        if (!species) throw new Error(`NCBI taxon ${taxa.get(code)} (${code}): no species`);
        organisms.set(code, {
            kegg: code,
            ncbiTaxon: { id: t.tax_id, name: t.current_scientific_name?.name },
            ncbiSpecies: { id: species.id, name: species.name },
        });
        console.log(`  ${code}: ${t.current_scientific_name?.name} (${t.tax_id}) → ${species.name} (${species.id})`);
    }
    return organisms;
}

/** A strain's entry with its organism after its code (the asset's field order) */
function withOrganism(strain, organism) {
    const { name, code, ...rest } = strain;
    return { name, code, organism, ...rest };
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
    const [presetName, flag] = process.argv.slice(2);
    const preset = PRESETS[presetName];
    if (!preset) throw new Error(`Preset: ${Object.keys(PRESETS).join(' | ')}`);
    const outFile = fileURLToPath(new URL(preset.out, import.meta.url));
    const STRAIN_FILES = preset.strains.map(s => ({ ...s, file: `${s.code}00001.json` }));

    console.log('Fetching each strain\'s organism...');
    const organisms = await fetchOrganisms(STRAIN_FILES.map(s => s.code));

    // Only the organisms added to the existing asset: nothing else changes
    if (flag === '--organisms') {
        const asset = JSON.parse(readFileSync(outFile, 'utf8'));
        asset.provenance.organismSource = ORGANISM_SOURCE;
        asset.strains = asset.strains.map(s => withOrganism(s, organisms.get(s.code)));
        writeFileSync(outFile, JSON.stringify(asset, null, 2));
        console.log(`\nAdded ${asset.strains.length} organisms to ${outFile}`);
        return;
    }

    const koReactionMap = await fetchKOReactionMap();

    // Load kegg_reactions.json for reaction descriptions
    const reactionsPath = fileURLToPath(new URL('../data/kegg_reactions.json', import.meta.url));
    const reactionDescs = JSON.parse(readFileSync(reactionsPath, 'utf8'));

    // Load kegg_pathways.json for pathway descriptions
    const pathwaysPath = fileURLToPath(new URL('../data/kegg_pathways.json', import.meta.url));
    const pathwayDescs = JSON.parse(readFileSync(pathwaysPath, 'utf8'));

    const allPathwayIds = new Set();
    const strainData = [];

    for (const strain of STRAIN_FILES) {
        const json = await readBrite(preset, strain.code);
        const pathways = parseMetabolismPathways(json);

        // Map genes → reactions per pathway
        const reactionRows = []; // [pathwayName, ecString, reactionId]
        const reactionSet = new Set(); // unique reactions in this strain
        const pathwaySet = new Set();
        const koSet = new Set();

        for (const pw of pathways) {
            pathwaySet.add(pw.pathwayId);
            allPathwayIds.add(pw.pathwayId);

            for (const gene of pw.genes) {
                koSet.add(gene.ko);
                const reactions = koReactionMap.get(gene.ko);
                if (!reactions) continue;

                for (const rxId of reactions) {
                    reactionSet.add(rxId);
                    const ecStr = gene.ec.length > 0 ? gene.ec.join(' ') : '';
                    reactionRows.push([pw.pathwayName, ecStr, rxId]);
                }
            }
        }

        // Deduplicate rows: same [pathway, reaction] = keep first occurrence
        const seen = new Set();
        const dedupedRows = [];
        for (const row of reactionRows) {
            const key = `${row[0]}|${row[2]}`;
            if (!seen.has(key)) {
                seen.add(key);
                dedupedRows.push(row);
            }
        }

        console.log(`${strain.name}: ${pathwaySet.size} pathways, ${koSet.size} KOs, ${reactionSet.size} unique reactions, ${dedupedRows.length} rows`);

        strainData.push({
            name: strain.name,
            code: strain.code,
            file: strain.file,
            pathwayCount: pathwaySet.size,
            pathwayIds: [...pathwaySet].sort(),
            reactionCount: reactionSet.size,
            uniqueReactions: [...reactionSet].sort(),
            rows: dedupedRows,
        });
    }

    // ── Pathway oracle validation ────────────────────────────────────────
    console.log('\n=== Pathway Oracle ===');
    console.log(`Total pathways in at least one strain: ${allPathwayIds.size}`);

    // Count pathway presence across strains
    const pwPresence = new Map();
    for (const sd of strainData) {
        for (const pwId of sd.pathwayIds) {
            pwPresence.set(pwId, (pwPresence.get(pwId) || 0) + 1);
        }
    }

    // In every strain (the format's field says five: both presets have five)
    let allFive = 0;
    const nonUniversal = [];
    for (const [pwId, count] of pwPresence) {
        if (count === strainData.length) allFive++;
        else {
            const present = strainData.filter(s => s.pathwayIds.includes(pwId)).map(s => s.name);
            const absent = strainData.filter(s => !s.pathwayIds.includes(pwId)).map(s => s.name);
            nonUniversal.push({ pwId, count, present, absent, name: pathwayDescs[pwId] || '?' });
        }
    }
    console.log(`Present in all ${strainData.length}: ${allFive}`);
    console.log('Non-universal pathways:');
    for (const nup of nonUniversal) {
        console.log(`  ${nup.pwId} "${nup.name}" — in ${nup.count}/${strainData.length}: [${nup.present.join(', ')}], absent: [${nup.absent.join(', ')}]`);
    }

    // ── Build output ─────────────────────────────────────────────────────
    const output = {
        format: 'metacube-venn/v1',
        generatedAt: new Date().toISOString(),
        provenance: {
            source: preset.provenanceSource,
            files: STRAIN_FILES.map(s => s.file),
            koReactionSource: KEGG_KO_REACTION_URL,
            mappingRule: 'KO (primary) → KEGG Reaction via link/reaction/ko. 1:N KO→R retained. EC from BRITE as annotation. Membership = unique R per strain.',
            organismSource: ORGANISM_SOURCE,
        },
        pathwayOracle: {
            totalPathways: allPathwayIds.size,
            inAllFive: allFive,
            nonUniversal: nonUniversal.map(n => ({
                pathwayId: n.pwId,
                name: n.name,
                count: n.count,
                present: n.present,
                absent: n.absent,
            })),
        },
        reactionDescriptions: {},
        strains: strainData.map(sd => withOrganism({
            name: sd.name,
            code: sd.code,
            sourceFile: sd.file,
            pathwayCount: sd.pathwayCount,
            reactionCount: sd.reactionCount,
            uniqueReactions: sd.uniqueReactions,
            rows: sd.rows,
        }, organisms.get(sd.code))),
    };

    // Include descriptions for all reactions that appear
    const allRx = new Set();
    for (const sd of strainData) for (const rx of sd.uniqueReactions) allRx.add(rx);
    for (const rx of allRx) {
        if (reactionDescs[rx]) output.reactionDescriptions[rx] = reactionDescs[rx];
    }

    writeFileSync(outFile, JSON.stringify(output, null, 2));
    console.log(`\nWrote ${outFile} (${(JSON.stringify(output).length / 1024).toFixed(1)} KB)`);
}

main().catch(err => { console.error(err); process.exit(1); });
