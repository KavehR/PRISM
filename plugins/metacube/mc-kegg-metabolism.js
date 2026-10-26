/**
 * A KEGG genome's metabolism as MetaCube's sample rows: its BRITE hierarchy
 * (br:<code>00001, its genes' KO assignments) under "09100 Metabolism", each
 * gene's KO mapped to its KEGG reactions (link/reaction/ko, 1:N kept), one
 * row [pathway, EC numbers, reaction] per pathway and reaction. Read by
 * tools/venn_convert.js (the Venn examples) and MetaCube > Create > Organism
 * (mc-organism-sources.js), in Node and in the browser alike.
 */

/**
 * The metabolic pathways of a BRITE hierarchy, each with its genes (KO, EC
 * numbers); pathways listed without genes left out.
 * @param {Object} root - KEGG BRITE JSON (br:<code>00001/json)
 * @returns {{pathwayId: string, pathwayName: string, subCategory: string, genes: Object[]}[]}
 */
export function parseMetabolismPathways(root) {
    const metabolism = root.children?.find((c) => c.name?.startsWith('09100'));
    if (!metabolism) return [];

    const pathways = [];
    // Its sub-categories (09101, 09102, ...)
    for (const subCat of metabolism.children || []) {
        const subCatName = subCat.name || '';
        for (const pw of subCat.children || []) {
            const pwName = pw.name || '';
            // "00010 Glycolysis / Gluconeogenesis [PATH:lpa00010]"
            const idMatch = pwName.match(/^(\d{5})\s/);
            if (!idMatch) continue;
            const pathwayId = idMatch[1];
            const cleanName = pwName.replace(/\s*\[PATH:[^\]]+\]/, '').trim();

            const leafChildren = pw.children || [];
            if (leafChildren.length === 0) continue;

            const genes = [];
            for (const leaf of leafChildren) {
                const text = leaf.name || '';
                // "lpa_00654 glk; glucokinase\tK00845 glk; glucokinase [EC:2.7.1.2]"
                const koMatch = text.match(/\t(K\d{5})/);
                const ecMatches = [...text.matchAll(/EC:([\d.]+(?:\s+[\d.]+)*)/g)];
                const ecNumbers = ecMatches.flatMap((m) => m[1].split(/\s+/));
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

/**
 * KEGG's KO → reaction table.
 * @param {string} text - link/reaction/ko ("ko:K00001\trn:R00623" lines)
 * @returns {Map<string, Set<string>>} KO → its reactions
 */
export function parseKOReactions(text) {
    const map = new Map();
    for (const line of text.trim().split('\n')) {
        const [koRaw, rnRaw] = line.split('\t');
        if (!koRaw || !rnRaw) continue;
        const ko = koRaw.replace('ko:', '');
        const rn = rnRaw.replace('rn:', '');
        if (!map.has(ko)) map.set(ko, new Set());
        map.get(ko).add(rn);
    }
    return map;
}

/**
 * A genome's rows: each gene's reactions in each of its pathways, a
 * [pathway, reaction] pair once (its first EC numbers).
 * @param {Object[]} pathways - parseMetabolismPathways
 * @param {Map<string, Set<string>>} koReactions - parseKOReactions
 * @returns {{rows: string[][], pathwayIds: string[], uniqueReactions: string[], koCount: number}}
 */
export function metabolismRows(pathways, koReactions) {
    const reactionRows = [];
    const reactionSet = new Set();
    const pathwaySet = new Set();
    const koSet = new Set();

    for (const pw of pathways) {
        pathwaySet.add(pw.pathwayId);
        for (const gene of pw.genes) {
            koSet.add(gene.ko);
            const reactions = koReactions.get(gene.ko);
            if (!reactions) continue;
            for (const rxId of reactions) {
                reactionSet.add(rxId);
                reactionRows.push([pw.pathwayName, gene.ec.join(' '), rxId]);
            }
        }
    }

    const seen = new Set();
    const rows = [];
    for (const row of reactionRows) {
        const key = `${row[0]}|${row[2]}`;
        if (!seen.has(key)) {
            seen.add(key);
            rows.push(row);
        }
    }
    return {
        rows,
        pathwayIds: [...pathwaySet].sort(),
        uniqueReactions: [...reactionSet].sort(),
        koCount: koSet.size,
    };
}

/**
 * A KEGG genome entry's NCBI taxon.
 * @param {string} text - get/gn:<code> ("TAXONOMY    TAX:59919")
 * @returns {number|null}
 */
export function genomeTaxon(text) {
    const m = text.match(/^TAXONOMY\s+TAX:(\d+)/m);
    return m ? Number(m[1]) : null;
}
