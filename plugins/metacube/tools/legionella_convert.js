#!/usr/bin/env node
/**
 * legionella_convert.js — Preprocessing: 5 Legionella BRITE JSONs → deterministic MetaCube asset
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
 * Output: plugins/metacube/data/legionella_venn.json
 *
 * Provenance: derived from read-only originals at C:\xampp\htdocs\three.js\Giuseppe\Venn\
 */

import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

const STRAIN_FILES = [
    { file: 'lpa00001.json', name: 'Alcoy',        code: 'lpa' },
    { file: 'lpc00001.json', name: 'Corby',        code: 'lpc' },
    { file: 'lpn00001.json', name: 'Philadelphia',  code: 'lpn' },
    { file: 'lpp00001.json', name: 'Paris',         code: 'lpp' },
    { file: 'lpf00001.json', name: 'Lens',          code: 'lpf' },
];

const SRC_DIR = resolve('C:/xampp/htdocs/three.js/Giuseppe/Venn');
const OUT_FILE = fileURLToPath(new URL('../data/legionella_venn.json', import.meta.url));
const KEGG_KO_REACTION_URL = 'https://rest.kegg.jp/link/reaction/ko';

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

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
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
        const filePath = resolve(SRC_DIR, strain.file);
        const json = JSON.parse(readFileSync(filePath, 'utf8'));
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

    let allFive = 0;
    const nonUniversal = [];
    for (const [pwId, count] of pwPresence) {
        if (count === 5) allFive++;
        else {
            const present = strainData.filter(s => s.pathwayIds.includes(pwId)).map(s => s.name);
            const absent = strainData.filter(s => !s.pathwayIds.includes(pwId)).map(s => s.name);
            nonUniversal.push({ pwId, count, present, absent, name: pathwayDescs[pwId] || '?' });
        }
    }
    console.log(`Present in all 5: ${allFive}`);
    console.log('Non-universal pathways:');
    for (const nup of nonUniversal) {
        console.log(`  ${nup.pwId} "${nup.name}" — in ${nup.count}/5: [${nup.present.join(', ')}], absent: [${nup.absent.join(', ')}]`);
    }

    // ── Build output ─────────────────────────────────────────────────────
    const output = {
        format: 'metacube-venn/v1',
        generatedAt: new Date().toISOString(),
        provenance: {
            source: 'C:\\xampp\\htdocs\\three.js\\Giuseppe\\Venn\\',
            files: STRAIN_FILES.map(s => s.file),
            koReactionSource: KEGG_KO_REACTION_URL,
            mappingRule: 'KO (primary) → KEGG Reaction via link/reaction/ko. 1:N KO→R retained. EC from BRITE as annotation. Membership = unique R per strain.',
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
        strains: strainData.map(sd => ({
            name: sd.name,
            code: sd.code,
            sourceFile: sd.file,
            pathwayCount: sd.pathwayCount,
            reactionCount: sd.reactionCount,
            uniqueReactions: sd.uniqueReactions,
            rows: sd.rows,
        })),
    };

    // Include descriptions for all reactions that appear
    const allRx = new Set();
    for (const sd of strainData) for (const rx of sd.uniqueReactions) allRx.add(rx);
    for (const rx of allRx) {
        if (reactionDescs[rx]) output.reactionDescriptions[rx] = reactionDescs[rx];
    }

    writeFileSync(OUT_FILE, JSON.stringify(output, null, 2));
    console.log(`\nWrote ${OUT_FILE} (${(JSON.stringify(output).length / 1024).toFixed(1)} KB)`);
}

main().catch(err => { console.error(err); process.exit(1); });
