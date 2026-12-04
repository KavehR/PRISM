/**
 * Group metadata (H11): a group's Outliner icon and fold travel with its
 * datasets (dataMetadata.groupIcon, groupFlatten; a sub-folder: subgroup), set by the bundle files,
 * import profiles, importers, streams and modules; the Outliner holds no
 * group names (an unknown or missing icon is a plain folder). The full boot
 * shows the groups as before, and projects saved before keep their icons.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS_URL = `${APP_BASE}/tests/unit/__group-icons-harness.html`;
const IMPORTS = importsFor('../../');

/** The full boot's groups as the Outliner showed them before H11: [group, icon class, folded into its dataset]. */
const BOOT_GROUPS = [
    ['CNES / NASA', 'dataspec-group-satellite', false],
    ['CIESM HMS', 'dataspec-group-bird', false],
    ['IHO S-111', 'dataspec-group-anchor', true],
    ['CIESM C1', 'dataspec-group-globe', false],
    ['IHO S-102', 'dataspec-group-anchor', true],
    ['IHO S-104', 'dataspec-group-anchor', true],
    ['CIESM Geosciences', 'dataspec-group-globe', false],
    ['CIESM Tropical Signals', 'dataspec-group-palm', false],
];

/** The icons groups had before H11, by name (the Outliner's former table). */
const ICON_BEFORE = {
    'CNES / NASA': 'satellite',
    'NASA GIBS (Global Imagery)': 'satellite',
    'CIESM C1': 'globe',
    'CIESM C2': 'globe',
    'CIESM HMS': 'bird',
    'IHO S-111': 'anchor',
    'IHO S-102': 'anchor',
    'IHO S-104': 'anchor',
    'CIESM Tropical Signals': 'palm',
    'CIESM Geosciences': 'globe',
    'Imported Shapefiles': 'globe',
    'Imported GeoPackages': 'globe',
    'CIESM Malo Rio': 'globe',
    'USGS Earthquake Hazards': 'globe',
    'Remote Streams': 'stream',
    'CIESM JellyWatch': 'globe',
    // Names layers (2026-11-10)
    Places: 'globe',
    'Seafloor features': 'anchor',
    // World Tsunami Risk's layers (2026-11-10; recorded apart from potential 2026-11-11)
    'Recorded tsunamis': 'stream',
    'Potential tsunamis': 'stream',
    // The Multi-source Bathymetry Mosaic's sources (2026-11-24)
    'Bathymetry sources': 'globe',
    // Examples > C3, Marine Litter Drift 2025 (2026-12-03)
    'Marine litter': 'stream',
};
const FOLDED_BEFORE = ['IHO S-111', 'IHO S-102', 'IHO S-104'];

/** In the page: the Outliner's group folders [group, icon class, folded]. */
const GROUP_NODES = () =>
    (APP.outlinerPanel.fancytree.getRootNode().children || [])
        .filter((n) => n.data.isGroup)
        .map((n) => {
            const icon = n.span?.querySelector('.fancytree-icon, .fancytree-custom-icon');
            const cls = icon ? [...icon.classList].find((c) => c.startsWith('dataspec-group')) || null : null;
            return [n.data.groupKey, cls, !!n.data.datasetId];
        });

/** In the page: every bundle of the full boot has loaded. */
const BOOT_LOADED = () => {
    const count = {};
    for (const d of projectManager.getAllDatasets()) {
        const g = d.dataMetadata?.group;
        if (g) count[g] = (count[g] || 0) + 1;
    }
    return count['CIESM Geosciences'] >= 36 && count['CIESM Tropical Signals'] >= 10 && count['CNES / NASA'] >= 1;
};

test('the full boot shows its groups with the icons and folds they had', async ({ prismPage: page }) => {
    test.setTimeout(240000);
    await page.waitForFunction(BOOT_LOADED, null, { timeout: 180000 });
    await page.waitForTimeout(1000);
    expect(await page.evaluate(GROUP_NODES)).toEqual(BOOT_GROUPS);
});

test("a group's icon and fold come from its datasets, not its name", async ({ prismPage: page }) => {
    await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const add = (name, dataMetadata) =>
            projectManager.addDataset(new Dataset({ name, dataSpec: 'vector-features', dataMetadata }));
        add('With icon', { group: 'Test: palm group', groupIcon: 'palm' });
        add('Unknown icon', { group: 'Test: odd icon', groupIcon: 'no-such-icon' });
        // A former table name without an icon of its own: a plain folder now
        add('Named only', { group: 'CIESM C2' });
        add('Folded', { group: 'Test: folded', groupIcon: 'anchor', groupFlatten: true });
        await new Promise((resolve) => setTimeout(resolve, 500));
    });
    const nodes = await page.evaluate(GROUP_NODES);
    const shown = Object.fromEntries(nodes.map(([g, icon, folded]) => [g, [icon, folded]]));
    expect(shown).toMatchObject({
        'Test: palm group': ['dataspec-group-palm', false],
        'Test: odd icon': ['dataspec-group', false],
        'CIESM C2': ['dataspec-group', false],
        'Test: folded': ['dataspec-group-anchor', true],
    });
});

test("a dataset's own sub-folder (dataMetadata.subgroup): its rows inside, one eye for them all", async ({
    prismPage: page,
}) => {
    const r = await page.evaluate(async () => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const add = (name, dataMetadata) =>
            projectManager.addDataset(new Dataset({ name, dataSpec: 'vector-features', dataMetadata }));
        add('Colours', { group: 'Test: flood', subgroup: 'Flood risk' });
        add('Edges', { group: 'Test: flood', subgroup: 'Flood risk' });
        add('Apart', { group: 'Test: flood' });
        await new Promise((resolve) => setTimeout(resolve, 500));
        const group = APP.outlinerPanel.fancytree.getRootNode().children.find((n) => n.data.groupKey === 'Test: flood');
        const tree = group.children.map((n) => [n.title, n.data.isSubgroup ? n.children.map((c) => c.title) : null]);
        // The sub-folder's eye
        group.children
            .find((n) => n.data.isSubgroup)
            .span.querySelector('.outliner-visibility-toggle')
            .click();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const shown = (name) => projectManager.getAllDatasets().find((d) => d.name === name).visualization.visible;
        return { tree, shown: ['Colours', 'Edges', 'Apart'].map(shown) };
    });
    expect(new Map(r.tree)).toEqual(
        new Map([
            ['Apart', null],
            ['Flood risk', ['Colours', 'Edges']],
        ])
    );
    expect(r.shown).toEqual([false, false, true]);
});

test('projects saved before keep the icons and folds of their groups', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const older = {
            format: 'prism-project/v1',
            datasets: [
                // A type that saves itself becomes an entry
                {
                    id: 'older-s111',
                    name: 'Older S-111',
                    dataSpec: 'vector-field',
                    dataSource: { type: 'grid-files', format: 's111', files: [] },
                    dataMetadata: { group: 'IHO S-111' },
                },
                { id: 'older-c2', name: 'Older C2', dataSpec: 'No Such Type', dataMetadata: { group: 'CIESM C2' } },
                { id: 'older-own', name: 'Older own', dataSpec: 'No Such Type', dataMetadata: { group: 'My group' } },
            ],
        };
        const file = new File([JSON.stringify(older)], 'older.prism');
        const { entries } = await projectManager.mergeProject(file);
        const md = (id) => {
            const m = projectManager.getDataset(id)?.dataMetadata || {};
            return [m.groupIcon ?? null, m.groupFlatten ?? null];
        };
        const s111 = entries.find((e) => e.id === 'older-s111')?.source?.dataMetadata || {};
        return {
            s111: [s111.groupIcon ?? null, s111.groupFlatten ?? null],
            c2: md('older-c2'),
            own: md('older-own'),
        };
    });
    expect(r).toEqual({ s111: ['anchor', true], c2: ['globe', null], own: [null, null] });
});

test('bundles, import profiles, importers and streams give each group its icon', async ({ page }) => {
    // Bundle files and import profiles: the icon each group had, the fold only for IHO
    const declared = [];
    const read = (dir) =>
        fs
            .readdirSync(path.join(ROOT, dir))
            .filter((f) => f.endsWith('.json'))
            .map((f) => [f, JSON.parse(fs.readFileSync(path.join(ROOT, dir, f), 'utf8'))]);
    for (const [file, bundle] of read('data/bundles')) {
        for (const e of bundle.entries || []) {
            const md = e.source?.dataMetadata || {};
            if (md.group) declared.push([file, md.group, md.groupIcon ?? null, md.groupFlatten ?? false]);
        }
    }
    for (const [file, profile] of read('data/import-profiles')) {
        if (profile.group) declared.push([file, profile.group, profile.groupIcon ?? null, false]);
    }
    expect(declared.length).toBeGreaterThan(50);
    for (const [file, group, icon, folded] of declared) {
        expect([file, group, icon, folded]).toEqual([file, group, ICON_BEFORE[group], FOLDED_BEFORE.includes(group)]);
    }

    // Streams: every dataset the Remote Data Stream panel makes takes one group
    const panel = fs.readFileSync(path.join(ROOT, 'src/ui/panels/RemoteDataPanel.js'), 'utf8');
    expect(panel).toContain(
        "export const STREAMS_GROUP = Object.freeze({ group: 'Remote Streams', groupIcon: 'stream' });"
    );
    expect(panel.match(/\.\.\.STREAMS_GROUP,/g)?.length).toBe(9);
    expect(panel.match(/group: 'Remote Streams'/g)?.length).toBe(1);

    // Code that makes datasets: IHO products, imported vector layers
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    const made = await page.evaluate(async () => {
        const { s111Dataset } = await import('../../src/modules/iho/s111.js');
        const { s102Dataset, s104Dataset } = await import('../../src/modules/iho/surfaces.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        await import('../../src/types/vector-features.js');
        const group = (o) => [o.dataMetadata.group, o.dataMetadata.groupIcon, !!o.dataMetadata.groupFlatten];
        const file = (name) => ({ name, size: 0, arrayBuffer: async () => new ArrayBuffer(0), text: async () => '' });
        const shp = typeRegistry.importer('shapefile');
        const imported = await shp.load({ name: 'faults', files: { shp: file('faults.shp'), dbf: null, prj: null } });
        return {
            s111: group(s111Dataset([], { dataSource: {} })),
            s102: group(s102Dataset({ dataSource: {} })),
            s104: group(s104Dataset([], { dataSource: {} })),
            shapefile: group(imported.dataset),
        };
    });
    expect(made).toEqual({
        s111: ['IHO S-111', 'anchor', true],
        s102: ['IHO S-102', 'anchor', true],
        s104: ['IHO S-104', 'anchor', true],
        shapefile: ['Imported Shapefiles', 'globe', false],
    });
});
