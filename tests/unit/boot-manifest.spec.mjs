/**
 * The boot manifest (data/autoload.json) lists the bundles each boot mode
 * loads, and data/examples/index.json is the Examples menu (H03): every
 * bundle and example they name exists, and they say what the app did
 * before them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { BOOT_FORMAT, bootMode } from '../../src/app/Bundles.js';
import { examplesMenu } from '../../src/ui/components/MenuBar.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
const MINIMAL = ['coastlines', 'gebco'];

test('each boot mode lists the bundles it loads', () => {
    const manifest = read('data/autoload.json');
    expect(manifest.format).toBe(BOOT_FORMAT);
    // Today's sets: none and bare are minimal
    expect(bootMode(manifest, 'minimal').bundles).toEqual(MINIMAL);
    expect(bootMode(manifest, 'none').bundles).toEqual(MINIMAL);
    expect(bootMode(manifest, 'bare').bundles).toEqual(MINIMAL);
    expect(bootMode(manifest, 'full').bundles).toEqual([
        ...MINIMAL,
        'vgg',
        'yelkouan',
        'uup07',
        'iho',
        'tropicalSignals',
        'mascle',
    ]);
    expect(bootMode(manifest, 'nonsense')).toBeNull();
    for (const mode of Object.keys(manifest.modes)) {
        for (const key of bootMode(manifest, mode).bundles) {
            expect(fs.existsSync(path.join(ROOT, `data/bundles/${key}.json`)), `${mode}: ${key}`).toBe(true);
        }
    }
});

test('the examples index is the Examples menu', () => {
    const index = read('data/examples/index.json');
    const files = (items) => items.flatMap((e) => (e.file ? [e.file] : files(e.items || [])));
    for (const file of files(index.items)) {
        expect(fs.existsSync(path.join(ROOT, 'data/examples', file)), file).toBe(true);
    }
    // Not in the menu: the URL-only scenario and an orphan
    const all = fs.readdirSync(path.join(ROOT, 'data/examples')).filter((f) => f.endsWith('.prism'));
    expect(all.filter((f) => !files(index.items).includes(f)).sort()).toEqual(['hycom-uv3z.prism', 'malo-gsa.prism']);

    const leaf = (id, label, file) => ({ id, label, action: 'examples:load', file: `data/examples/${file}` });
    expect(examplesMenu(index, 'data/examples/')).toEqual({
        id: 'examples',
        label: 'Examples',
        items: [
            leaf('examples-all-datasets', 'All dataset types', 'all-datasets.prism'),
            leaf('examples-med-showcase', 'Mediterranean — CIESM Multi-Layer Showcase', 'med-showcase.prism'),
            { type: 'separator' },
            {
                id: 'examples-c1',
                label: 'Marine Geosciences (C1)',
                hasSubmenu: true,
                items: [
                    leaf('examples-c1-geotectonic', 'Prof. Jean Mascle Geo-tectonics layers', 'ciesm-c1.prism'),
                    leaf('examples-c1-earthquakes', 'Earthquakes vs UU-P07', 'earthquakes-uup07.prism'),
                    leaf('examples-c1-bathymetry-mosaic', 'Multi-source Bathymetry Mosaic', 'bathymetry-mosaic.prism'),
                ],
            },
            {
                id: 'examples-c2',
                label: 'Physics & Climate of the Ocean (C2)',
                hasSubmenu: true,
                items: [
                    leaf('examples-c2-s111', 'IHO S-111', 'iho-s111.prism'),
                    leaf('examples-c2-medsea-temp', 'MEDSEA Temperature (1987–2026)', 'medsea-temperature.prism'),
                    leaf('examples-c2-medsea-sal', 'MEDSEA Daily Salinity (2024–2025)', 'medsea-salinity.prism'),
                    leaf(
                        'examples-c2-tropical-signals',
                        'Tropical Signals Program (Dr. P. Moschella)',
                        'tropical-signals-moschella.prism'
                    ),
                ],
            },
            {
                id: 'examples-c3',
                label: 'Marine Biogeochemistry (C3)',
                hasSubmenu: true,
                items: [
                    leaf(
                        'examples-c3-geotraces',
                        'GEOTRACES GA04N - MedBlack 2013 (Dr. M. Rijkenberg)',
                        'geotraces-ga04n.prism'
                    ),
                    leaf('examples-c3-litter', 'Marine Litter Drift 2025', 'marine-litter.prism'),
                ],
            },
            {
                id: 'examples-c4',
                label: 'Marine Microbiology & Biotechnology (C4)',
                hasSubmenu: true,
                // MetaCube's Examples while the plugin is on (below); here no plugin is on
                items: [
                    {
                        id: 'examples-c4-metagenomic',
                        label: 'Metagenomic samples',
                        disabled: true,
                        hint: 'MetaCube plugin off (logo > Plugin Manager…)',
                    },
                ],
            },
            {
                id: 'examples-c5',
                label: 'Living Resources & Marine Ecosystems (C5)',
                hasSubmenu: true,
                items: [
                    leaf('examples-c5-hms', 'CIESM Highly Migratory Species (Dr. L. Mendez)', 'ciesm-hms.prism'),
                    leaf(
                        'examples-c5-jellywatch',
                        'Jellywatch - Simulation (Dr. C. Barrier)',
                        'jellywatch-simulation.prism'
                    ),
                ],
            },
            {
                id: 'examples-c6',
                label: 'Coastal Systems & Marine Policies (C6)',
                hasSubmenu: true,
                items: [leaf('examples-c6-tsunami', 'World Tsunami Risk', 'tsunami-world.prism')],
            },
        ],
    });
});

// Kaveh 2026-12-04: "dégrise C4 dans les examples et mets le menu "Examples" de MetaCube dedans. Pas grave si c'est un
// doublon. Renome le "Metagenomic samples""
test('C4 holds a plugin’s submenu while the plugin is on: Metagenomic samples, MetaCube’s Examples as its menu has them', () => {
    const index = read('data/examples/index.json');
    const examples = [
        { id: 'mc-example-0', label: 'Legionella', action: 'mc:example:load', type: 'venn' },
        {
            id: 'mc-kegg',
            label: 'KEGG Reference Maps',
            hasSubmenu: true,
            items: [{ id: 'k', label: 'Carbon', action: 'mc:example:load' }],
        },
    ];
    const metacube = {
        id: 'metacube',
        menu: {
            id: 'metacube',
            label: 'MetaCube',
            items: [
                { id: 'mc-project', label: 'Project', hasSubmenu: true, items: [] },
                { id: 'mc-examples', label: 'Examples', hasSubmenu: true, items: examples },
            ],
        },
    };
    const c4 = (plugins) => examplesMenu(index, 'data/examples/', plugins).items.find((e) => e.id === 'examples-c4');
    expect(c4([metacube]).items).toEqual([
        { id: 'examples-c4-metagenomic', label: 'Metagenomic samples', hasSubmenu: true, items: examples },
    ]);
    // The very items of the plugin's menu: their actions go to the plugin
    expect(c4([metacube]).items[0].items).toBe(examples);
    // Another plugin on, MetaCube off: greyed with its hint
    expect(c4([{ id: 'hello-world', menu: { id: 'hello', items: [] } }]).items[0]).toMatchObject({ disabled: true });
});
