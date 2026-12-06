/**
 * MetaCube's light entry: its types for PRISM (metabolic network and
 * metagenome views), how PRISM's project files keep their rows, its
 * Visualization Controls section, its menu items and their actions, its load
 * (PRISM's scope) and its unload.
 * Imports nothing of MetaCube itself: the rest loads when MetaCube opens
 * (start.js).
 */
import { typeRegistry } from '../../src/types/TypeRegistry.js';
import { GROUP_FIELDS, pick } from '../../src/types/common.js';
import { eventBus } from '../../src/utils/EventBus.js';

// The .mgp a project file keeps for MetaCube's project row (its entry's asset)
const MGP = 'project.mgp';

typeRegistry.register({
    id: 'kegg-network',
    label: 'KEGG Network',
    aliases: ['KEGG Network'],
    bridge: createKEGGBridge,
    // In a project file: where the network comes from (its source and id),
    // fetched again on opening
    save: (ds) => ({ dataSource: { ...ds.dataSource }, dataMetadata: pick(ds.dataMetadata, GROUP_FIELDS) }),
    restore: ({ id, name, type, source }) => ({ id, name, dataSpec: type, ...source }),
    reopen,
    outliner: {
        icon: { char: '⬡', color: '#80cbc4' },
        tree: (ds) => (ds.keggMetadata?.hierarchy ? { children: keggChildren(ds), expanded: true } : null),
        // A network node clicked — the MetaSON view locks on it
        activate(d, node) {
            eventBus.emit('kegg:node:selected', {
                datasetId: d.datasetId,
                keggId: d.keggId,
                keggType: d.isKEGGCategory ? 'category' : d.isKEGGPathway ? 'pathway' : 'compound',
                categoryId: d.categoryId,
                name: node.title,
            });
        },
        // A network node hovered — the MetaSON view lights it (Kaveh 2026-11-02)
        hover(d, node, entering) {
            eventBus.emit('kegg:node:hover', {
                datasetId: d.datasetId,
                keggId: d.keggId,
                keggType: d.isKEGGCategory ? 'category' : d.isKEGGPathway ? 'pathway' : 'compound',
                categoryId: d.categoryId,
                entering,
            });
        },
    },
    controls: () => [
        {
            id: 'compound_opacity',
            label: 'Node opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.opacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'pipe_opacity',
            label: 'Link opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.pipeOpacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: false,
            default: 0.5,
        },
        {
            id: 'grid_opacity',
            label: 'Grid opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.gridOpacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: false,
            default: 0.08,
        },
        {
            id: 'scale_x',
            label: 'Scale X',
            type: 'slider',
            group: 'Layout',
            valueKey: 'visualization.scaleX',
            options: { min: 0.01, max: 20, step: 0.01 },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'scale_y',
            label: 'Scale Y',
            type: 'slider',
            group: 'Layout',
            valueKey: 'visualization.scaleY',
            options: { min: 0.01, max: 20, step: 0.01 },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'scale_z',
            label: 'Scale Z',
            type: 'slider',
            group: 'Layout',
            valueKey: 'visualization.scaleZ',
            options: { min: 0.01, max: 20, step: 0.01 },
            lockable: false,
            default: 1.0,
        },
    ],
});

typeRegistry.register({
    id: 'metagenome',
    label: 'Metagenome',
    aliases: ['Metagenome'],
    bridge: createMetaDAGBridge,
    rawData: metaCubeRawData,
    // In a project file: the .mgp of MetaCube's project (MetaCube's own writer:
    // project, selection, settings), read again on opening
    save(ds, embed) {
        const mgp = metaCube?.projectFile(ds);
        if (mgp) embed(MGP, mgp);
        return { dataMetadata: pick(ds.dataMetadata, GROUP_FIELDS) };
    },
    restore: ({ id, name, type, source, assets }) => ({
        id,
        name,
        dataSpec: type,
        ...source,
        localData: assets?.[MGP] ? { mgp: assets[MGP] } : null,
    }),
    reopen,
    outliner: {
        icon: { char: '\u{1F30C}', color: '#ce93d8' },
        tree: (ds) => (ds.metadagMetadata?.hierarchy ? { children: metaDAGChildren(ds), expanded: true } : null),
        // MetaDAG node clicked — emit selection event (Shift adds, Alt removes, else it replaces); MetaCube's own
        // nodes are in no view: selected in the Outliner only (where MetaCube > Create puts the next one)
        activate(d, node, event) {
            if (d.mcNode) return;
            const e = event?.originalEvent;
            eventBus.emit('metadag:node:selected', {
                datasetId: d.datasetId,
                nodeKey: d.metadagKey,
                nodeType: d.metadagType,
                name: node.title,
                mode: e?.shiftKey ? 'add' : e?.altKey ? 'remove' : 'replace',
            });
        },
        // MetaDAG node hovered — the MetaDAG view highlights it
        hover(d, node, entering) {
            if (d.mcNode) return;
            eventBus.emit('metadag:node:hover', {
                datasetId: d.datasetId,
                nodeKey: d.metadagKey,
                nodeType: d.metadagType,
                entering,
            });
        },
        // MetaCube's own nodes move by drag and drop in the biological order, rename and delete by right click
        // (mc-outline.js, through MetaCube once opened: its project holds them)
        drag: (d) => !!d.mcNode,
        dropModes: (d, target) => metaCube?.outlineDropModes(d.metadagKey, target.data) || false,
        drop: (d, target, mode) => metaCube?.outlineDrop(d.metadagKey, target.data, mode),
        menu: (d) => (d.mcNode && metaCube ? metaCube.outlineMenu(d.metadagKey) : []),
    },
    controls: () => [
        {
            id: 'reactions_opacity',
            label: 'Reactions opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.reactionsOpacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'links_opacity',
            label: 'Links opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.linksOpacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: false,
            default: 0.07,
        },
        {
            id: 'pathways_opacity',
            label: 'Pathways opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.pathwaysOpacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'grid_opacity',
            label: 'Grid opacity',
            type: 'slider',
            group: 'Rendering',
            valueKey: 'visualization.gridOpacity',
            options: { min: 0, max: 1, step: 0.01, unit: '%' },
            lockable: false,
            default: 0.08,
        },
        {
            id: 'labels',
            label: 'Labels',
            type: 'checkbox',
            group: 'Rendering',
            valueKey: 'visualization.labels',
            lockable: false,
            default: true,
        },
        {
            id: 'scale_x',
            label: 'Scale X',
            type: 'slider',
            group: 'Layout',
            valueKey: 'visualization.scaleX',
            options: { min: 0.01, max: 20, step: 0.01 },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'scale_y',
            label: 'Scale Y',
            type: 'slider',
            group: 'Layout',
            valueKey: 'visualization.scaleY',
            options: { min: 0.01, max: 20, step: 0.01 },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'scale_z',
            label: 'Scale Z',
            type: 'slider',
            group: 'Layout',
            valueKey: 'visualization.scaleZ',
            options: { min: 0.01, max: 20, step: 0.01 },
            lockable: false,
            default: 1.0,
        },
        {
            id: 'sort_reactions',
            label: 'Sort reactions by',
            type: 'dropdown',
            group: 'Sort',
            folderOpen: true,
            valueKey: 'visualization.sortReactions',
            options: {
                choices: [
                    { value: 'reaction', label: 'Reaction Name' },
                    { value: 'pathway', label: 'Pathway Name' },
                    { value: 'occurrence', label: 'Occurrences' },
                    { value: 'primaryPathway', label: 'Primary Pathway' },
                    { value: 'medianPathway', label: 'Median Pathway' },
                ],
            },
            lockable: false,
            default: 'reaction',
        },
        {
            id: 'sort_pathways',
            label: 'Sort pathways by',
            type: 'dropdown',
            group: 'Sort',
            folderOpen: true,
            valueKey: 'visualization.sortPathways',
            options: {
                choices: [
                    { value: 'reaction', label: 'Reaction Name' },
                    { value: 'pathway', label: 'Pathway Name' },
                    { value: 'occurrence', label: 'Occurrences' },
                    { value: 'topEnzyme', label: 'Top Enzyme' },
                    { value: 'medianReaction', label: 'Median Reaction' },
                ],
            },
            lockable: false,
            default: 'pathway',
        },
    ],
});

// Boolean operations + Venn / Multi-sample (made by MGS.2.GUI.js createSettingsGUI once
// MetaCube runs) under a selected metagenome's folders in Visualization Controls
typeRegistry.registerControlSection({
    id: 'metacube-operations',
    applies: (datasets) => datasets.length === 1 && datasets[0].dataSpec === 'metagenome',
    build: () => ({ element: document.createElement('div') }),
    refresh(section, _datasets, app) {
        const operations = app.mcState?.ui?._booleanOpsElement;
        if (operations && operations.parentNode !== section.element) section.element.appendChild(operations);
    },
});

/** Raw Data table: one row per sample reaction of the loaded MetaDAG project. */
/**
 * A reaction's keys in PRISM's Raw Data table, from the most exact to the
 * broadest: a cube's (its pathway, sample and reaction), a link's (its sample
 * and reaction), a reaction's wherever it is (a Venn or Boolean group's cube,
 * a MetaSON node).
 * @param {string} [pathway]
 * @param {string} [sample]
 * @param {string} reaction
 * @returns {string[]}
 */
export function rowKeys(pathway, sample, reaction) {
    return [`${pathway}|${sample}|${reaction}`, `${sample}|${reaction}`, reaction];
}

function metaCubeRawData(APP) {
    const mc = APP.mcState;
    const proj = mc?.data?.currentProject;
    if (!proj?.children?.length) return null;

    const rxDesc = mc.data.reactionsDescription || {};

    const columns = [
        { key: 'sample', label: 'Sample' },
        { key: 'pathway', label: 'Pathway' },
        { key: 'reaction', label: 'Reaction' },
        { key: 'ec', label: 'EC' },
        { key: 'description', label: 'Description' },
    ];

    const rows = [];
    let id = 0;

    for (const metagenome of proj.children) {
        if (!metagenome?.children?.length) continue;
        for (const sample of metagenome.children) {
            const sampleName = sample.name || sample.title || metagenome.title || metagenome.name || 'Unknown';
            const data = sample.data;
            if (!Array.isArray(data)) continue;
            for (const row of data) {
                const pathwayName = row[0] || '';
                const ec = row[1] || '';
                const reactionId = row[2] || '';
                const cleanId = reactionId.match?.(/^(R\d{5})/)?.[1] || reactionId.slice(0, 6);
                const desc = rxDesc[cleanId] || '';
                rows.push({
                    id,
                    _key: id++,
                    // What the views' hover asks for (rowKeys, mc-raw-hover.js): the first row answering
                    _aliases: [...rowKeys(pathwayName, metagenome.key, reactionId), cleanId],
                    sample: sampleName,
                    pathway: pathwayName,
                    reaction: reactionId,
                    ec: ec,
                    description: desc,
                });
            }
        }
    }

    if (!rows.length) return null;
    return { columns, rows, threshold: null };
}

/** KEGG hierarchy: Category → Pathway → Compound (keggMetadata.hierarchy). */
function keggChildren(dataset) {
    const hierarchy = dataset.keggMetadata.hierarchy;
    const catNodes = [];

    for (const cat of hierarchy) {
        const pwNodes = [];
        for (const pw of cat.pathways) {
            const compNodes = pw.compounds.map((c) => ({
                title: `${c.id} ${c.name}`,
                key: `${dataset.id}_kegg_${c.id}`,
                data: {
                    datasetId: dataset.id,
                    isKEGGCompound: true,
                    keggId: c.id,
                    treeIcon: { char: '⬢', color: '#a5d6a7' },
                },
            }));
            pwNodes.push({
                title: `${pw.name} (${pw.compounds.length})`,
                key: `${dataset.id}_kegg_pw_${pw.id}`,
                expanded: false,
                folder: true,
                data: {
                    datasetId: dataset.id,
                    isKEGGPathway: true,
                    keggId: pw.id,
                    categoryId: cat.id,
                    visible: pw.visible !== false,
                    treeIcon: { char: '\u{1F6E4}', color: '#b0bec5' },
                },
                children: compNodes,
            });
        }
        catNodes.push({
            title: `${cat.name} (${cat.pathways.length})`,
            key: `${dataset.id}_kegg_cat_${cat.id}`,
            expanded: false,
            folder: true,
            data: {
                datasetId: dataset.id,
                isKEGGCategory: true,
                keggId: cat.id,
                visible: cat.visible !== false,
                treeIcon: { char: '\u{1F5C2}', color: '#80cbc4' },
            },
            children: pwNodes,
        });
    }

    return catNodes;
}

/**
 * MetaDAG project hierarchy: sample → pathway → reaction (metadagMetadata.hierarchy), and MetaCube's own
 * nodes (MetaCube > Create, `user`: mc-outline.js), which drag and drop in the biological order.
 */
function metaDAGChildren(dataset) {
    const hierarchy = dataset.metadagMetadata.hierarchy;
    const TYPE_FLAGS = {
        sample: 'isMetaDAGSample',
        pathway: 'isMetaDAGPathway',
        reaction: 'isMetaDAGReaction',
    };
    const TYPE_ICONS = {
        sample: { char: '\u{1F9EA}', color: '#a5d6a7' },
        metagenome: { char: '\u{1F310}', color: '#80deea' },
        metabolism: { char: '♻', color: '#c5e1a5' },
        pathway: { char: '\u{1F6E4}', color: '#90caf9' },
        reaction: { char: '⚗', color: '#ffcc80' },
        enzyme: { char: '⚙', color: '#f48fb1' },
        'enzyme-sub': { char: '⚙', color: '#ce93d8' },
    };
    const ITEM_ICON = { char: '•', color: '#b0bec5' };

    const buildNodes = (items, dsId) => {
        return items.map((item) => {
            // MetaCube's own nodes carry no view's flag: no eye, no view to select in
            const flag = item.user ? 'mcNode' : TYPE_FLAGS[item.type] || 'isMetaDAGItem';
            const hasChildren = item.children && item.children.length > 0;
            const childCount = hasChildren ? ` (${item.children.length})` : '';
            return {
                title: `${item.name}${childCount}`,
                key: `${dsId}_md_${item.id}`,
                expanded: !!item.expanded,
                folder: hasChildren || (!!item.user && item.type !== 'enzyme-sub'),
                data: {
                    datasetId: dsId,
                    [flag]: true,
                    // Rows without an eye of their own (MetaCube's nodes, reactions) carry no buttons: the
                    // dataset row's trash and eye, which the Outliner gives an unmarked row, act on the whole project
                    noButtons: flag !== 'isMetaDAGSample' && flag !== 'isMetaDAGPathway',
                    metadagKey: item.id,
                    metadagType: item.type,
                    visible: item.visible !== false,
                    treeIcon: TYPE_ICONS[item.type] || ITEM_ICON,
                },
                children: hasChildren ? buildNodes(item.children, dsId) : undefined,
            };
        });
    };

    return buildNodes(hierarchy, dataset.id);
}

/**
 * Create a bridge for METAGENOME datasets (Metacube MetaDAG pathway view).
 * Reads/writes APP.mcSettings (settingsGUIParameters) and calls APP.mcUpdateRender.
 */
function createMetaDAGBridge(app, _datasetId) {
    const bridge = {
        applyValue(controlId, value) {
            const s = app.mcSettings;
            const u = app.mcUpdateRender;
            if (!s || !u) return;
            // What MetaCube shows already is not applied again: PRISM replays
            // the row's kept values each time it is selected (sort rebuilds)
            if (bridge.getInitialValue(controlId) === value) return;
            // MC state object (optional — only present in Metacube context)
            const mc = app.mcState;

            switch (controlId) {
                case 'reactions_opacity':
                    s.reactions_opacity = value;
                    u.updateReactionsOpacity();
                    break;
                case 'links_opacity':
                    s.links_opacity = value;
                    u.updateLinksOpacity();
                    break;
                case 'pathways_opacity':
                    s.pathways_opacity = value;
                    u.updatePathwaysOpacity();
                    break;
                case 'grid_opacity':
                    s.grid_opacity = value;
                    u.updateGridOpacity();
                    break;
                case 'labels':
                    s.display_all_reactions_labels = value;
                    if (mc) mc.animation.MC_LABELS_OFF = !value;
                    break;
                case 'scale_x':
                    s.reactions_X_scale = value;
                    u.updateReactionsScale();
                    break;
                case 'scale_y':
                    s.reactions_Y_scale = value;
                    u.updateReactionsScale();
                    break;
                case 'scale_z':
                    s.reactions_Z_scale = value;
                    u.updateReactionsScale();
                    break;
                case 'sort_reactions':
                    if (mc) mc.settings.sortReactionsBy = value;
                    u.rebuildGeometry();
                    break;
                case 'sort_pathways':
                    if (mc) mc.settings.sortPathwaysBy = value;
                    u.rebuildGeometry();
                    break;
            }
        },
        getInitialValue(controlId) {
            const s = app.mcSettings;
            const mc = app.mcState;
            if (!s) return undefined;
            switch (controlId) {
                case 'reactions_opacity':
                    return s.reactions_opacity;
                case 'links_opacity':
                    return s.links_opacity;
                case 'pathways_opacity':
                    return s.pathways_opacity;
                case 'grid_opacity':
                    return s.grid_opacity;
                case 'labels':
                    return s.display_all_reactions_labels;
                case 'scale_x':
                    return s.reactions_X_scale;
                case 'scale_y':
                    return s.reactions_Y_scale;
                case 'scale_z':
                    return s.reactions_Z_scale;
                case 'sort_reactions':
                    return mc?.settings?.sortReactionsBy ?? 'reaction';
                case 'sort_pathways':
                    return mc?.settings?.sortPathwaysBy ?? 'pathway';
                default:
                    return undefined;
            }
        },
    };
    return bridge;
}

/**
 * Create a bridge for KEGG_NETWORK datasets (Metacube metabolic map).
 */
function createKEGGBridge(app, _datasetId) {
    const bridge = {
        applyValue(controlId, value) {
            const kr = app.keggRenderer;
            if (!kr) return;
            // What the network shows already is not applied again (PRISM replays
            // the row's kept values each time it is selected)
            if (bridge.getInitialValue(controlId) === value) return;

            switch (controlId) {
                case 'compound_opacity':
                    kr.setCompoundOpacity(value);
                    break;
                case 'pipe_opacity':
                    kr.setPipeOpacity(value);
                    break;
                case 'grid_opacity':
                    kr.setGridOpacity(value);
                    break;
                case 'scale_x': {
                    const s = kr.getScale();
                    kr.setScale(value, s.y, s.z);
                    break;
                }
                case 'scale_y': {
                    const s = kr.getScale();
                    kr.setScale(s.x, value, s.z);
                    break;
                }
                case 'scale_z': {
                    const s = kr.getScale();
                    kr.setScale(s.x, s.y, value);
                    break;
                }
            }
        },
        getInitialValue(controlId) {
            const kr = app.keggRenderer;
            if (!kr) return undefined;
            switch (controlId) {
                case 'compound_opacity':
                    return kr.getCompoundOpacity();
                case 'pipe_opacity':
                    return kr.getPipeOpacity();
                case 'grid_opacity':
                    return kr.getGridOpacity();
                case 'scale_x':
                    return kr.getScale().x;
                case 'scale_y':
                    return kr.getScale().y;
                case 'scale_z':
                    return kr.getScale().z;
                default:
                    return undefined;
            }
        },
    };
    return bridge;
}

// ── Menu ─────────────────────────────────────────────────────────────────────
// MetaCube's menu items: its page's menu bar shows them (MGS.2.GUI.js handles
// their actions).

const EXAMPLES = [
    { label: 'Korean vs Western diet', url: 'data/metacube/LastKoreanWestern.mgp' },
    // Venn examples: one sample per strain, with its organism (its species' sampling sites on the map)
    {
        label: 'Legionella \u2014 5-Strain Venn Analysis',
        type: 'venn',
        asset: 'data/legionella_venn.json',
        title: 'Legionella pneumophila',
        action: 'mc:example:load',
    },
    {
        label: 'Prochlorococcus \u2014 5 Ecotypes Venn',
        type: 'venn',
        asset: 'data/prochlorococcus_venn.json',
        title: 'Prochlorococcus marinus',
        action: 'mc:example:load',
    },
    { type: 'separator' },
    {
        label: 'KEGG Reference Maps',
        hasSubmenu: true,
        items: [
            { label: 'Metabolic pathways', type: 'kegg', mapId: 'map01100', action: 'mc:example:load' },
            {
                label: 'Biosynthesis of secondary metabolites',
                type: 'kegg',
                mapId: 'map01110',
                action: 'mc:example:load',
            },
            {
                label: 'Microbial metabolism in diverse env.',
                type: 'kegg',
                mapId: 'map01120',
                action: 'mc:example:load',
            },
            { label: 'Carbon metabolism', type: 'kegg', mapId: 'map01200', action: 'mc:example:load' },
            { label: '2-Oxocarboxylic acid metabolism', type: 'kegg', mapId: 'map01210', action: 'mc:example:load' },
            { label: 'Fatty acid metabolism', type: 'kegg', mapId: 'map01212', action: 'mc:example:load' },
            { label: 'Degradation of aromatic compounds', type: 'kegg', mapId: 'map01220', action: 'mc:example:load' },
            { label: 'Biosynthesis of amino acids', type: 'kegg', mapId: 'map01230', action: 'mc:example:load' },
            { label: 'Nucleotide metabolism', type: 'kegg', mapId: 'map01232', action: 'mc:example:load' },
            { label: 'Biosynthesis of cofactors', type: 'kegg', mapId: 'map01240', action: 'mc:example:load' },
            { label: 'Biosynthesis of nucleotide sugars', type: 'kegg', mapId: 'map01250', action: 'mc:example:load' },
        ],
    },
    {
        label: 'Reactome Pathways',
        hasSubmenu: true,
        items: [
            { label: 'Metabolism', type: 'reactome', pathwayId: 'R-HSA-1430728', action: 'mc:example:load' },
            { label: 'Signal Transduction', type: 'reactome', pathwayId: 'R-HSA-162582', action: 'mc:example:load' },
            { label: 'Immune System', type: 'reactome', pathwayId: 'R-HSA-168256', action: 'mc:example:load' },
            { label: 'Cell Cycle', type: 'reactome', pathwayId: 'R-HSA-1640170', action: 'mc:example:load' },
            { label: 'Gene Expression', type: 'reactome', pathwayId: 'R-HSA-74160', action: 'mc:example:load' },
            { label: 'DNA Repair', type: 'reactome', pathwayId: 'R-HSA-73894', action: 'mc:example:load' },
            { label: 'Programmed Cell Death', type: 'reactome', pathwayId: 'R-HSA-5357801', action: 'mc:example:load' },
        ],
    },
    {
        label: 'STRING Networks',
        hasSubmenu: true,
        items: [
            {
                label: 'TP53 DNA Damage Response',
                type: 'string',
                proteins: ['TP53', 'BRCA1', 'BRCA2', 'ATM', 'ATR', 'CHEK1', 'CHEK2'],
                action: 'mc:example:load',
            },
            {
                label: 'EGFR Signaling Cascade',
                type: 'string',
                proteins: ['EGFR', 'ERBB2', 'KRAS', 'BRAF', 'MAP2K1', 'MAPK1', 'PIK3CA', 'AKT1'],
                action: 'mc:example:load',
            },
            {
                label: 'Cell Cycle Regulators',
                type: 'string',
                proteins: ['MYC', 'MAX', 'CDK4', 'CDK6', 'CCND1', 'RB1', 'E2F1', 'CDKN2A'],
                action: 'mc:example:load',
            },
            {
                label: 'Wnt Signaling Pathway',
                type: 'string',
                proteins: ['WNT1', 'FZD1', 'CTNNB1', 'APC', 'AXIN1', 'GSK3B', 'TCF7', 'LEF1'],
                action: 'mc:example:load',
            },
        ],
    },
];

export const menuItems = {
    project: [
        { id: 'mc-new', label: 'New project...', action: 'mc:file:new' },
        { id: 'mc-load', label: 'Load project...', action: 'mc:file:load' },
        { id: 'mc-save', label: 'Save project as...', action: 'mc:file:save' },
        { type: 'separator' },
        { id: 'mc-import', label: 'Import (MetaDAG) zip...', action: 'mc:file:import' },
        { id: 'mc-export', label: 'Export (MetaDAG) zip...', action: 'mc:file:export' },
    ],
    // Organism: its window (mc-organism-panel.js); the others: a blank node of their kind in the Outliner, inside the
    // selected one when the biological order allows it (MGS.2.GUI.js _createBlank, mc-outline.js)
    create: [
        { id: 'mc-metagenome', label: 'Metagenome', action: 'mc:create:metagenome' },
        { id: 'mc-organism', label: 'Organism', action: 'mc:create:organism' },
        { id: 'mc-metabolism', label: 'Metabolism', action: 'mc:create:metabolism' },
        { id: 'mc-pathway', label: 'Pathway', action: 'mc:create:pathway' },
        { id: 'mc-reaction', label: 'Reaction', action: 'mc:create:reaction' },
        { id: 'mc-enzyme', label: 'Enzyme', action: 'mc:create:enzyme' },
        { id: 'mc-enzyme-sub', label: 'Custom Enzyme SubType', action: 'mc:create:enzyme-sub' },
    ],
    examples: EXAMPLES.map((ex, i) => ({ id: `mc-example-${i}`, action: 'mc:example:load', ...ex })),
    megaGraph: [
        { id: 'mc-megagraph-update', label: 'Update Mega-Graph...', action: 'mc:megagraph:update' },
        { id: 'mc-megagraph-save', label: 'Save Mega-Graph', action: 'mc:megagraph:save' },
        { id: 'mc-megagraph-load', label: 'Load Mega-Graph...', action: 'mc:megagraph:load' },
    ],
};

/** PRISM's top-level MetaCube menu, shown before About (src/app/Plugins.js) */
export const menu = {
    id: 'metacube',
    label: 'MetaCube',
    items: [
        { id: 'mc-project', label: 'Project', hasSubmenu: true, items: menuItems.project },
        { id: 'mc-create', label: 'Create', hasSubmenu: true, items: menuItems.create },
        { id: 'mc-examples', label: 'Examples', hasSubmenu: true, items: menuItems.examples },
        { id: 'mc-megagraph', label: 'Mega-Graph', hasSubmenu: true, items: menuItems.megaGraph },
        { type: 'separator' },
        { id: 'mc-show-windows', label: 'Show MetaCube windows', action: 'mc:windows:show' },
    ],
};

// MetaCube opened in this page (on its first menu action or saved row)
let opened = false;
// Its module once opened (plugin.js): writes the .mgp a project file keeps
let metaCube = null;
// PRISM's scope for this load: what MetaCube follows there comes off at switch-off
let pluginScope = null;
// A project file's saved rows, brought back one after another
let reopening = Promise.resolve(false);

/** Loaded in PRISM (src/app/Plugins.js), its scope handed over */
export function load(scope) {
    pluginScope = scope;
}

/** MetaCube open in PRISM (plugin.js), following PRISM through this load's scope */
async function openMetaCube(app) {
    opened = true;
    metaCube = await import('./plugin.js');
    await metaCube.openInPrism(app, pluginScope);
    return metaCube;
}

/** PRISM's MetaCube menu actions: MetaCube opens on the first one (plugin.js) */
export async function onAction(action, item, app) {
    (await openMetaCube(app)).runMenuAction(action, item);
}

/**
 * A project file's saved row back (Bundles, registration `reopen`): MetaCube
 * opened, its project or network loaded into the row, in the file's order.
 * Switched off in this page: not back.
 * @returns {Promise<boolean>} Whether it came back
 */
function reopen(dataset) {
    reopening = reopening.then(async () => {
        if (!pluginScope) return false;
        try {
            return await (await openMetaCube(window.APP)).reopenRow(dataset);
        } catch (err) {
            console.warn(`MetaCube: ${dataset.name} not reopened (${err.message})`);
            return false;
        }
    });
    return reopening;
}

/** Switched off in PRISM's Plugin Manager: once opened, its windows close and its datasets leave (plugin.js) */
export async function unload(app) {
    if (opened && !(await (await import('./plugin.js')).closeInPrism(app))) return false;
    pluginScope = null;
    return true;
}
