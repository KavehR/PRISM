/**
 * KEGGRenderer — KEGG-specific subclass of NetworkRenderer.
 *
 * Provides official KEGG metabolic category colors (BRITE br08901).
 * All rendering, layout, overlay, and interaction logic lives in
 * the generic NetworkRenderer base class.
 */
import { NetworkRenderer } from './NetworkRenderer.js';

// Official KEGG metabolic category colors (from BRITE br08901)
const KEGG_CATEGORY_COLORS = {
    'Carbohydrate metabolism':                      0x6C8EBF, // blue
    'Energy metabolism':                            0x82B366, // green
    'Lipid metabolism':                             0xD6B656, // amber
    'Nucleotide metabolism':                        0x9673A6, // purple
    'Amino acid metabolism':                        0xD97B6C, // salmon
    'Metabolism of other amino acids':              0xE6977E, // coral
    'Glycan biosynthesis and metabolism':            0xD4A76A, // tan
    'Metabolism of cofactors and vitamins':          0x5FB5B0, // teal
    'Metabolism of terpenoids and polyketides':      0xC87FAD, // rose
    'Biosynthesis of other secondary metabolites':   0xE8A848, // orange
    'Xenobiotics biodegradation and metabolism':     0x8C9AA0, // slate
    'Chemical structure transformation maps':        0x7DA4C4, // steel blue
    'Global and overview maps':                     0x888888, // gray
};

export class KEGGRenderer extends NetworkRenderer {
    constructor() {
        super(KEGG_CATEGORY_COLORS, 0xB0C4DE);
    }
}
