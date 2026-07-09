import * as MC_UI from './MGS.2.GUI.js';
import * as updateRender from './MGS.2.geometry.js';
import { MC } from './MGS.2.state.js';

const NODE_ICONS = {
    sceneRoot: "🧊",
    metagenome: "🌐",
    organism: "🦠",
    metabolism: "♻️",
    pathway: "🛤️",
    reaction: "⚗️",
    enzyme: "⚙️",
    gene: "🧬",
    sample: "🧪"
};

export const LEVEL_TO_TYPE = [
    null,
    "sceneRoot",
    "MCProject",
    "metagenome",
    "organism",
    "metabolism",
    "pathway",
    "reaction",
    "enzyme",
    "gene",
    "sample"
];


// debounce helper
function debounce(fn, ms) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), ms);
    };
}

// ... (rest of the file)

// Helper: always return title case ("Clade", "Family", ...)
function formatRankDisplay(rank) {
    if (!rank) return "";
    return rank.charAt(0).toUpperCase() + rank.slice(1).toLowerCase();
}

export let sceneGraphTree;

const RANK_EMOJI = {
    superkingdom: "🌐",
    kingdom: "👑",
    phylum: "🌿",
    subphylum: "🌿",
    class: "🏷️",
    superclass: "🏷️",
    infraclass: "🏷️",
    order: "📑",
    family: "👪",
    genus: "🍃",
    species: "🌱",
    subspecies: "🌱",
    clade: "🌳", // <<-- add new as needed!
    group: "🔹", // some NCBI lineages
    // add more ranks as you encounter them!
};

function buildNodeTitle(obj) {
    let rk = (obj.rank || "").toLowerCase();
    let emoji = RANK_EMOJI[rk] || "";
    let rankDisplay = formatRankDisplay(rk);
    return `${emoji} ${obj.organism_name} (${rankDisplay})`;
}

export class UI {
    constructor(canvas, renderer, camera) {
        this.$dialog = null;
        this.$dockIndicator = $('<div class="dock-highlight"></div>').appendTo('body').hide();
        this.$undockIndicator = $('<div class="undock-highlight"></div>').appendTo('body').hide();
        this.isMinimized = false;
        this.isMaximized = false;
        this.previousSize = {};
        this.previousPosition = {};
        this.isDocked = false;
        this.dockEdge = null;
        this.canvas = canvas;
        this.renderer = renderer;
        this.camera = camera;
    }



    /* ---------- dialog initialiser ---------- */
    initTaxonomyGraphDialog() {
        const API_KEY = "***REMOVED***";
        const BASE = "https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy/";
        const TAXON_BASE = BASE + "taxon/";
        const SUGGEST = BASE + "taxon_suggest/";
        const RANK_ORDER = [
            "superkingdom", "kingdom", "phylum", "subphylum", "superclass", "class", "infraclass",
            "order", "family", "genus", "species", "subspecies"
        ];
        let currentSpecies = "";

        const roots = [
            {
                title: buildNodeTitle({ organism_name: "Bacteria", rank: "superkingdom" }),
                key: "2",
                folder: true, lazy: true, icon: false, data: { rank: "superkingdom" }
            },
            {
                title: buildNodeTitle({ organism_name: "Archaea", rank: "superkingdom" }),
                key: "2157",
                folder: true, lazy: true, icon: false, data: { rank: "superkingdom" }
            },
            {
                title: buildNodeTitle({ organism_name: "Eukaryota", rank: "superkingdom" }),
                key: "2759",
                folder: true, lazy: true, icon: false, data: { rank: "superkingdom" }
            },
            {
                title: buildNodeTitle({ organism_name: "Viruses", rank: "superkingdom" }),
                key: "10239",
                folder: true, lazy: true, icon: false, data: { rank: "superkingdom" }
            }
        ];

        // debounce helper
        function debounce(fn, ms) {
            let timer;
            return (...args) => {
                clearTimeout(timer);
                timer = setTimeout(() => fn(...args), ms);
            };
        }


        $("#TaxonomyGraphDialog").dialog({
            width: 450,
            height: 600,
            resizable: { handles: 'n,e,s,w,ne,se,sw,nw' },
            draggable: true,
            open: () => {




                const $content = $("#TaxonomyGraphDialog");
                // Create a container for search bar and checkbox
                const $searchContainer = $("<div>").css({ display: 'flex', alignItems: 'center', gap: '1em', margin: '4px 0' });
                const $showSiblingsContainer = $("<div>").css({ display: 'flex', alignItems: 'center', gap: '1em', margin: '4px 0' });

                // Create the search input
                const $search = $("<input>")
                    .attr({ id: 'taxonomy-search', placeholder: 'search...' })
                    .css({ width: 'calc(100% - 10px)' });

                // Create the checkbox and label
                const $showSiblingsCheckbox = $("<input>")
                    .attr({ type: 'checkbox', id: 'show-siblings-checkbox', checked: true })
                    .css({ marginLeft: '1em' });

                const $showSiblingsLabel = $("<label>")
                    .attr('for', 'show-siblings-checkbox')
                    .text('Show siblings')
                    .css({ fontWeight: 'normal', marginLeft: '270px', userSelect: 'none' });

                // Build the UI

                $searchContainer.prepend($search);
                $showSiblingsContainer.append($showSiblingsLabel);
                $showSiblingsLabel.append($showSiblingsCheckbox);
                //$searchContainer.append( + $showSiblingsLabel);

                // Only add search container once
                if ($content.find('#taxonomy-search').length === 0) {
                    $content.prepend($searchContainer);
                }

                $searchContainer.append($showSiblingsContainer);




                const $treeEl = $("#TaxonomyGraphTree");
                let tree = $treeEl.fancytree("instance");


                if (!tree) {
                    async function expandToTaxid(taxid, callback) {
                        // Note: This function relies on the `tree` variable being available from its parent scope.
                        // Do NOT add a line like `const tree = $("#TaxonomyGraphTree").fancytree("getTree");` here.
                        const endpoint = `https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy/taxon/${encodeURIComponent(taxid)}?api_key=${API_KEY}`;

                        //return;

                        //console.log("taxid: ", taxid);

                        currentSpecies = taxid;


                        let lineageObjects = [];
                        if (!showSiblings)
                            try {
                                // 1. Fetch the leaf node info
                                const response = await fetch(endpoint);
                                if (!response.ok) throw new Error(`Failed to get taxonomy for taxid(s) ${taxid}`);
                                const json = await response.json();

                                if (!json.taxonomy_nodes || !Array.isArray(json.taxonomy_nodes)) {
                                    throw new Error('No taxonomy_nodes array found');
                                }

                                // 2. Get the leaf node (the node corresponding to the taxid you looked up)
                                const leafTax = json.taxonomy_nodes[0]?.taxonomy;
                                if (!leafTax) {
                                    alert("Leaf node not found in taxonomy nodes for taxid: " + taxid);
                                    return;
                                }

                                // 3. Build the full lineage taxid path (root...species)
                                const fullPath = (leafTax.lineage || []).concat([leafTax.tax_id]);
                                console.log("fullPath:", fullPath);

                                // 4. Fetch all metadata for the full lineage (critical!)
                                const batchEndpoint = `https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy/taxon/${fullPath.join(",")}?api_key=${API_KEY}`;
                                const response2 = await fetch(batchEndpoint);
                                if (!response2.ok) throw new Error("Failed to fetch lineage metadata");
                                const json2 = await response2.json();

                                // 5. Build taxid → taxonomy object map
                                const taxById = {};
                                json2.taxonomy_nodes.forEach(node => {
                                    if (node.taxonomy && node.taxonomy.tax_id) {
                                        taxById[node.taxonomy.tax_id] = node.taxonomy;
                                    }
                                });
                                console.log("Available taxById keys:", Object.keys(taxById));
                                const missing = fullPath.filter(tid => !taxById[tid] && !taxById[String(tid)]);
                                if (missing.length) {
                                    alert("Missing taxonomy data for taxids: " + missing.join(","));
                                    return;
                                }

                                const lineageObjects = fullPath
                                    .map(tid => taxById[tid])
                                    .filter(obj => {
                                        if (!obj) return false;
                                        const rk = (obj.rank || "").toLowerCase();
                                        // Skipping these ranks makes for a cleaner, more traditional hierarchy
                                        if (rk === "clade" || rk === "unranked" || rk === "no rank") {
                                            return false;
                                        }
                                        return true;
                                    });

                                // 7. Find superkingdom/root in lineage
                                const rootKeys = ["2", "2157", "2759", "10239"];
                                let startIdx = lineageObjects.findIndex(obj => rootKeys.includes(String(obj.tax_id)));
                                if (startIdx === -1) {
                                    alert("No matching superkingdom found in lineage!");
                                    return;
                                }

                                // 8. Get Fancytree instance and root node
                                const tree = $("#TaxonomyGraphTree").fancytree("getTree");
                                let parentNode = tree.getNodeByKey(String(lineageObjects[startIdx].tax_id));
                                if (!parentNode) {
                                    alert("Superkingdom not found in tree: " + String(lineageObjects[startIdx].tax_id));
                                    return;
                                }

                                // 9. Expand/build nodes downward from superkingdom/root
                                let lastNode = parentNode;
                                for (let i = startIdx + 1; i < lineageObjects.length; ++i) {
                                    const obj = lineageObjects[i];
                                    let rk = (obj.rank || "").toLowerCase();
                                    if (rk === "domain") rk = "superkingdom";
                                    if (rk === "clade" || rk === "unranked" || rk === "no rank") continue;
                                    const emoji = RANK_EMOJI[rk] || "❔";
                                    let node = lastNode.getChildren()?.find(n => n.key === String(obj.tax_id));
                                    if (!node) {
                                        node = lastNode.addChildren({
                                            title: `${emoji} ${obj.organism_name} (${rk})`,
                                            key: String(obj.tax_id),
                                            folder: i !== lineageObjects.length - 1, // only the last node is not a folder
                                            lazy: false, // always eager, since you already have the lineage
                                            icon: false,
                                            data: { tax_id: obj.tax_id, rank: rk }
                                        });
                                    }
                                    node.setExpanded(true);
                                    lastNode = node;
                                }

                                // 10. Focus/select last node (the species)
                                if (lastNode && lastNode.data.rank === "species") {
                                    lastNode.setActive(true);
                                    lastNode.scrollIntoView();
                                }

                                if (callback) callback(null, lastNode);

                            } catch (err) {
                                console.error('Error fetching lineage:', err);
                                if (callback) callback(err);
                                return;
                            }
                        else
                            try {
                                const API_KEY = "***REMOVED***";
                                const BASE = "https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy/";

                                // 1. Fetch the leaf node's full lineage information first
                                const lineageEndpoint = `${BASE}taxon/${encodeURIComponent(taxid)}?api_key=${API_KEY}`;
                                const lineageResp = await fetch(lineageEndpoint);
                                if (!lineageResp.ok) throw new Error(`Failed to get taxonomy for taxid ${taxid}`);
                                const lineageJson = await lineageResp.json();

                                const leafTaxNode = lineageJson.taxonomy_nodes?.[0]?.taxonomy;
                                if (!leafTaxNode) {
                                    alert("Taxonomy data not found for taxid: " + taxid);
                                    return;
                                }

                                // 2. Build the full path of tax_ids from the lineage
                                const fullPath = (leafTaxNode.lineage || []).concat([leafTaxNode.tax_id]);

                                // 3. Batch-fetch metadata for every node in the lineage path
                                const batchEndpoint = `${BASE}taxon/${fullPath.join(",")}?api_key=${API_KEY}`;
                                const batchResp = await fetch(batchEndpoint);
                                if (!batchResp.ok) throw new Error("Failed to fetch lineage metadata");
                                const batchJson = await batchResp.json();

                                // 4. Create a quick-lookup map of tax_id -> taxonomy object
                                const taxById = {};
                                batchJson.taxonomy_nodes.forEach(node => {
                                    if (node.taxonomy?.tax_id) {
                                        taxById[node.taxonomy.tax_id] = node.taxonomy;
                                    }
                                });

                                console.log("fullPath", fullPath);
                                // 5. Build the ordered array of lineage objects, filtering out ranks we don't want to show
                                const lineageObjects = fullPath
                                    .map(tid => taxById[tid])
                                    .filter(obj => {
                                        if (!obj) return false;
                                        const rk = (obj.rank || "").toLowerCase(); console.log("rank: ", rk);
                                        // Skipping these ranks makes for a cleaner, more traditional hierarchy
                                        if (rk === "clade" || rk === "unranked" || rk === "no rank") {
                                            //console.log("skipped: ", rk);
                                            return false;
                                        }
                                        return true;
                                    });

                                console.log("lineageObjects: ", lineageObjects);

                                // 6. Find the superkingdom to start from (the root of our visible tree)
                                const rootKeys = ["2", "2157", "2759", "10239"]; // Bacteria, Archaea, Eukaryota, Viruses
                                let startIdx = lineageObjects.findIndex(obj => rootKeys.includes(String(obj.tax_id)));
                                if (startIdx === -1) {
                                    alert("No matching superkingdom found in the lineage!");
                                    return;
                                }

                                // 7. Get the Fancytree node for that superkingdom
                                let lastNode = tree.getNodeByKey(String(lineageObjects[startIdx].tax_id));
                                if (!lastNode) {
                                    alert("Superkingdom node not found in tree: " + String(lineageObjects[startIdx].tax_id));
                                    return;
                                }

                                // 8. Loop down the lineage, expanding and adding siblings at each level

                                for (let i = startIdx; i < lineageObjects.length - 1; i++) {
                                    // This is the parent node for this iteration
                                    const parent = lineageObjects[i];

                                    // This is the specific child node we want to find and expand next
                                    const targetChild = lineageObjects[i + 1];

                                    // 8.1. Ensure the parent node's children have been loaded
                                    if (!lastNode.isLoaded()) {
                                        await lastNode.load();
                                    }

                                    //if (lastNode.isExpanded() && !lastNode.hasChildren()) {
                                    //if (lastNode.isExpanded()) {
                                    if (1 == 1) {


                                        // Fetch and add all children (siblings) from NCBI
                                        const childIdsEndpoint = `${BASE}taxon/${parent.tax_id}/related_ids?relation_types=child&api_key=${API_KEY}`;
                                        const childIdsResp = await fetch(childIdsEndpoint);
                                        if (!childIdsResp.ok) continue; // or throw error
                                        const childIdsJson = await childIdsResp.json();
                                        const childIds = childIdsJson.tax_ids || [];
                                        //const childIds = childIdsJson.related_ids?.[parent.tax_id]?.child_ids || [];

                                        if (childIds.length > 0) {
                                            const childrenMetaEndpoint = `${BASE}taxon/${childIds.join(',')}?api_key=${API_KEY}`;
                                            //const childrenMetaEndpoint = `${BASE}taxon/${childIds.join(',')}/?api_key=${API_KEY}`;
                                            const childrenMetaResp = await fetch(childrenMetaEndpoint);
                                            if (!childrenMetaResp.ok) continue;
                                            const childrenMetaJson = await childrenMetaResp.json();
                                            const childrenNodes = (childrenMetaJson.taxonomy_nodes || [])
                                                .map(n => n.taxonomy)
                                                .filter(Boolean)
                                                .map(childTax => {
                                                    const rk = (childTax.rank || "").toLowerCase();//console.log("rank: ", rank);
                                                    if (rk === "clade" || rk === "unranked" || rk === "no rank") { console.log("skipped: ", rk); return null; }
                                                    return {
                                                        title: buildNodeTitle(childTax),
                                                        key: String(childTax.tax_id),
                                                        folder: rk !== "species",
                                                        lazy: rk !== "species",
                                                        icon: false,
                                                        data: { rank: rk }
                                                    };
                                                }).filter(Boolean);
                                            lastNode.addChildren(childrenNodes);

                                        }
                                    }

                                    // 8.2. Expand the parent and find the next node in our direct lineage
                                    await lastNode.setExpanded(true);

                                    let nextNode = lastNode.getChildren()?.find(n => n.key === String(targetChild.tax_id));

                                    if (!nextNode) {

                                        //console.log("fullpath: ", fullpath);
                                        console.warn("Direct descendant not found, breaking expansion.", targetChild);
                                        break;
                                    }
                                    lastNode = nextNode;
                                }


                                // 9. Final step: Activate and scroll to the target species/node
                                if (lastNode) {
                                    lastNode.setActive(true);
                                    lastNode.scrollIntoView({ topNode: lastNode, bottomNode: lastNode });
                                }

                                if (callback) callback(null, lastNode);

                            } catch (err) {
                                console.error('Error during taxonomy expansion:', err);
                                if (callback) callback(err);
                            }
                    }

                    let showSiblings = $("#show-siblings-checkbox").is(':checked');
                    $("#show-siblings-checkbox").on('change', function () {
                        showSiblings = this.checked;
                        if (currentSpecies !== "") {

                            debouncedExpandToTaxid(currentSpecies);

                        }

                    });


                    const debouncedExpandToTaxid = debounce(expandToTaxid, 500);

                    tree = $treeEl.fancytree({
                        source: roots,
                        checkbox: false,
                        icon: false,
                        titlesTabbable: true,
                        lazyLoad: (evt, data) => {
                            const parentRank = (data.node.data.rank || "").toLowerCase();
                            const idx = RANK_ORDER.indexOf(parentRank);
                            const nextRank = (idx >= 0 && idx < RANK_ORDER.length - 1)
                                ? RANK_ORDER[idx + 1]
                                : null;
                            if (!nextRank) {
                                data.result = [];
                                return;
                            }
                            const urlIds = `${TAXON_BASE}${data.node.key}/related_ids`
                                + `?api_key=${API_KEY}`
                                + `&page_size=1000`
                                + `&ranks=${encodeURIComponent(nextRank)}`;
                            data.result = fetch(urlIds)
                                .then(r => r.ok ? r.json() : { tax_ids: [] })
                                .then(j => j.tax_ids || [])
                                .then(ids => {
                                    if (!ids.length) return [];
                                    // Batch and fetch all in parallel
                                    const batchSize = 200;
                                    const idBatches = [];
                                    for (let i = 0; i < ids.length; i += batchSize) {
                                        idBatches.push(ids.slice(i, i + batchSize));
                                    }
                                    return Promise.all(idBatches.map(batch => {
                                        const idParam = batch.join(',');
                                        return fetch(`${TAXON_BASE}${idParam}?api_key=${API_KEY}`)
                                            .then(r => r.ok ? r.json() : { taxonomy_nodes: [] })
                                            .then(js => js.taxonomy_nodes || []);
                                    }))
                                        .then(batchResults => batchResults.flat())
                                        .then(raw => raw.map(i => i.taxonomy || i));
                                })
                                .then(nodes => nodes
                                    .filter(n => n.rank?.toLowerCase() === nextRank)
                                    .map(n => {
                                        const rk = (n.rank || "").toLowerCase();
                                        return {
                                            title: buildNodeTitle(n),
                                            key: String(n.tax_id),
                                            folder: rk !== "species",
                                            lazy: rk !== "species",
                                            icon: false,
                                            data: { rank: rk }
                                        };
                                    })
                                );

                        },
                        activate: (e, d) => {
                            const n = d.node;
                            if (n.data.rank === "species") {
                                console.log("Selected species:", n.title, "NCBI taxid:", n.key);
                            }
                        }
                    }).fancytree("instance");

                    // Autocomplete
                    $search.autocomplete({
                        minLength: 2,
                        delay: 300,
                        appendTo: "#TaxonomyGraphDialog",
                        source(request, response) {
                            $.ajax({
                                url: `${SUGGEST}${encodeURIComponent(request.term)}`,
                                data: { limit: 10, api_key: API_KEY },
                                dataType: 'json',
                                success(data) {
                                    const hits = data.sci_name_and_ids || [];
                                    const list = hits.map(s => ({
                                        label: s.common_name
                                            ? `${s.common_name} (${s.sci_name})`
                                            : s.sci_name,
                                        value: s.sci_name,
                                        taxid: s.tax_id
                                    }));
                                    response(list);
                                },
                                error() {
                                    response([]);
                                }
                            });
                        },
                        /*focus(event, ui) {
                            event.preventDefault();
                            $(this).val(ui.item.value);
                            debouncedExpandToTaxid(ui.item.taxid);
                        },*/
                        select(event, ui) {
                            (tree.rootNode || tree.getRootNode()).visit(n => n.setActive(false));
                            debouncedExpandToTaxid(ui.item.taxid);
                        }
                    });

                    // Highlight as you type
                    $search.on("input", debounce(e => {
                        const term = e.target.value.trim().toLowerCase();
                        const root = tree.rootNode || tree.getRootNode();
                        (root.children || []).forEach(r => {
                            r.visit(n => {
                                n.span.classList[n.title.toLowerCase().includes(term) ? 'add' : 'remove']('fancytree-match');
                            });
                        });
                    }, 200));
                    /*
                                        $("#TaxonomyGraphTree").on("fancytreecollapse", function (event, data) {
                                            let node = data.node;
                                            
                                            if (node) {
                                                node.removeChildren();
                                                node.lazy = true;
                                                node.folder = true;
                                                node.render();
                                            }
                                        });
                    */
                }
            }
        });
    }


    initSceneGraphDialog() {
        // Menu bar now created by PRISM MenuBar in GUI.js createMenuBar()
        // this.initMenu();
        this.$dialog = $("#sceneGraphDialog");
        if (this.$dialog.length === 0) {
            console.error("Dialog element with ID #dialog not found.");
            return;
        }

        this.$dialog.dialog({
            resizable: {
                handles: 'n, e, s, w, ne, se, sw, nw'
            },
            draggable: true,

            open: (event, ui) => {
                // Call existing onDialogOpen logic (if any)
                this.onDialogOpen(event, ui);

                const $content = $("#sceneGraphDialog");
                // Only add the search bar once
                if ($content.find('#scene-search').length === 0) {
                    // Create a container and search input similar to taxonomy dialog
                    const $searchContainer = $("<div>").css({
                        display: 'flex', alignItems: 'center', gap: '1em', margin: '4px 0'
                    });
                    const $search = $("<input>")
                        .attr({ id: 'scene-search', placeholder: 'search...' })
                        .css({ width: 'calc(100% - 37px)' });
                    $searchContainer.append($search);
                    $content.prepend($searchContainer);
                    // (No "Show siblings" checkbox needed for scene graph)
                }

                // continuing inside the open: handler
                const $search = $content.find('#scene-search');

                let previousFocusedItem = null;
                let currentFocusedItem = null;


                $search.autocomplete({
                    minLength: 2,
                    delay: 300,
                    appendTo: "#sceneGraphDialog",
                    focus: function (event, ui) {
                        // Store previous focused item
                        previousFocusedItem = currentFocusedItem;
                        currentFocusedItem = ui.item;

                        // Unfocus previous item
                        if (previousFocusedItem && previousFocusedItem !== currentFocusedItem) {
                            //console.log("Item unfocused:", previousFocusedItem.label);
                            updateRender.highlightElement(previousFocusedItem.nodeKey, previousFocusedItem.nodeType, false);
                        }

                        // Focus new item
                        //console.log("Item focused:", currentFocusedItem.label);
                        updateRender.highlightElement(currentFocusedItem.nodeKey, currentFocusedItem.nodeType, true);

                        $(this).data('focused-item', currentFocusedItem);
                        return false;
                    },
                    open: function () {
                        previousFocusedItem = null;
                        currentFocusedItem = null;
                        $(this).data('dropdown-open', true);
                    },
                    close: function () {
                        // Unfocus the last focused item when dropdown closes
                        if (currentFocusedItem) {
                            //console.log("Dropdown closed - unfocusing:", currentFocusedItem.label);
                            updateRender.highlightElement(currentFocusedItem.nodeKey, currentFocusedItem.nodeType, false);
                        }
                        previousFocusedItem = null;
                        currentFocusedItem = null;
                        $(this).removeData('focused-item');
                        $(this).data('dropdown-open', false);
                    }
                ,
                    source: function (request, response) {
                        const term = request.term.trim().toLowerCase();
                        if (!term) {
                            return response([]); // no suggestions for empty query
                        }

                        // Get the FancyTree instance for the scene graph
                        const tree = $.ui.fancytree.getTree("#sceneGraphTree");
                        const rootNode = tree.rootNode || tree.getRootNode();
                        let matches = [];

                        // Traverse all nodes in the scene graph (depth-first)
                        (rootNode.children || []).forEach(child => {
                            child.visit(node => {
                                // Gather node text fields
                                const title = (node.title || "").toLowerCase();
                                // Some nodes might store custom fields in node.data
                                const name = node.data && node.data.name
                                    ? node.data.name.toLowerCase()
                                    : (node.name || "").toLowerCase();
                                const descr = node.data && node.data.description
                                    ? node.data.description.toLowerCase()
                                    : (node.description || "").toLowerCase();
                                // Check if any field contains the search term
                                if (title.includes(term) || name.includes(term) || descr.includes(term)) {
                                    matches.push({
                                        label: node.title,      // what to show in autocomplete list
                                        value: node.title,      // what to put in the input if selected
                                        nodeKey: node.key,   // store node’s key for selection action
                                        nodeType: node.type || node.data?.type || 'unknown' // Fallback
                                    });
                                }
                            });
                        });

                        // Limit to, say, 10 suggestions to keep the list manageable
                        if (matches.length > 10) {
                            matches = matches.slice(0, 10);
                        }
                        response(matches);
                    },
                    select: function (event, ui) {
                        const tree = $.ui.fancytree.getTree("#sceneGraphTree");
                        const node = tree.getNodeByKey(ui.item.nodeKey);
                        if (node) {
                            // Deactivate any previously active node to clear old highlight
                            (tree.rootNode || tree.getRootNode()).visit(n => n.setActive(false));
                            // Activate (focus) the found node
                            node.setActive(true);
                            // Ensure the node is visible (expand parents if collapsed)
                            node.makeVisible();  // expands ancestors
                            node.scrollIntoView(true);  // scrolls the tree container to show the node
                            node.setSelected(true);
                            //updateRender.selectElement(ui.item.nodeKey, ui.item.nodeType, null, true);
                        }
                        // (Optionally, you might also want to close the autocomplete dropdown here)
                    }
                });



                $search.on("input", debounce(e => {
                    const $treeEl = $("#sceneGraphTree");
                    let tree = $treeEl.fancytree("instance");
                    const term = e.target.value.trim().toLowerCase();
                    const root = tree.rootNode || tree.getRootNode();
                    (root.children || []).forEach(r => {
                        r.visit(n => {
                            if (n.span)
                                n.span.classList[n.title.toLowerCase().includes(term) ? 'add' : 'remove']('fancytree-match');
                        });
                    });
                }, 200));


            },
            dragStart: (event, ui) => this.onDragStart(event, ui),
            drag: (event, ui) => this.checkDock(ui),
            dragStop: (event, ui) => this.onDragStop(event, ui),
            resizeStop: (event, ui) => this.updateCanvasSize(),
            close: () => this.updateCanvasSize()
        });

        $(window).on('resize', () => this.onWindowResize());
        var CLIPBOARD = null;

        // Store the original FancytreeNode renderTitle method
        const originalFancytreeRenderTitle = $.ui.fancytree._FancytreeNodeClass.prototype.renderTitle;

        // Override the renderTitle prototype method
        $.ui.fancytree._FancytreeNodeClass.prototype.renderTitle = function () {
            // 1. Call the original renderTitle method first.
            originalFancytreeRenderTitle.apply(this, arguments);

            // 2. Now, after Fancytree has done its work, inject your custom button.
            const node = this;
            const $span = $(node.span);
            const $title = $span.find(".fancytree-title");

            // --- USE GLOBALLY ACCESSIBLE ICON MAP ---
            const emoji = NODE_ICONS[node.type];
            if (emoji) { // Only prepend if emoji exists for the type
                $title.text(`${emoji} ${node.title}`);
            } else {
                $title.text(node.title); // Ensure title is set even if no emoji
            }
            // --- END ICON MAP USAGE ---

            let $customButtonContainer = $span.find(".fancytree-custom-buttons");
            if ($customButtonContainer.length === 0) {
                $customButtonContainer = $("<div class='fancytree-custom-buttons'></div>");
                $title.after($customButtonContainer);
            } else {
                $customButtonContainer.empty();
            }

            const $toggleBtn = $("<button class='toggle-btn'></button>");
            $customButtonContainer.append($toggleBtn);

            $toggleBtn.on("dblclick", function (event) {
                event.stopPropagation();
                event.preventDefault();
                console.log("Double-click on eye button intercepted via renderTitle override.");
            });

            const isHidden = node.data.isHidden || false;
            const icon = isHidden ? "❌" : "👁️";
            $toggleBtn.html(icon);
            $title.toggleClass("hidden-node-title", isHidden);
        };

        $(function () {
            sceneGraphTree = $("#sceneGraphTree").fancytree({
                debugLevel: 0,
                extensions: ["dnd", "edit"],
                filter: {
                    autoExpand: true,
                    mode: "hide"
                },
                source: (MC.ui.booleans && MC.ui.booleans.booleans)
                    ? MC.functions.__buildSceneGraphSourceBoolean()
                    : MC.functions.__buildSceneGraphSourceNormal(),
                selectMode: 3,
                checkbox: true,
                // START REPLACEMENT: #sceneGraphTree select handler
                select: function (event, data) {
                    const node = data.node;
                    const tree = $("#sceneGraphTree").fancytree("getTree");

                    // Mirror selection to every node sharing the same 3rd key segment
                    // (node.key format expected: "something|something|<sharedId>")
                    const parts = (node.key || "").split("|");
                    if (parts.length >= 3) {
                        const sharedId = parts[2];

                        // Visit all nodes and mirror selection if the 3rd segment matches
                        const root = tree.getRootNode ? tree.getRootNode() : (tree.rootNode || null);
                        if (root) {
                            root.visit(function (n) {
                                if (n === node) return; // skip the source node
                                const kp = (n.key || "").split("|");
                                if (kp.length >= 3 && kp[2] === sharedId) {
                                    // Mirror the checkbox state (no new variables created globally)
                                    n.setSelected(node.selected);
                                }
                            });
                        }
                    }

                    // Preserve your existing render/update behavior
                    // (No change to signature or existing logic)
                    updateRender.selectElement(node.key, node.type, null, node.selected);
                },
                // END REPLACEMENT

                edit: {
                    triggerStart: ["f2", "dblclick"],
                    beforeClose: (event, data) => {
                        if (data.save && data.input) {
                            data.node.setTitle(data.input.val());
                        }
                        return true;
                    },
                    validate: (event, data) => {
                        if (data.input.val().trim() === "") {
                            return { status: false, message: "Title may not be empty" };
                        }
                    }
                },

                renderNode: function (event, data) {
                    const node = data.node;
                    const $span = $(node.span);
                    let $title = $span.find(".fancytree-title");

                    // --- USE GLOBALLY ACCESSIBLE ICON MAP HERE TOO ---
                    const emoji = NODE_ICONS[node.type];
                    if (emoji) {
                        $title.text(`${emoji} ${node.title}`);
                    } else {
                        $title.text(node.title);
                    }
                    // --- END ICON MAP USAGE ---

                    let $customButtonContainer = $span.find(".fancytree-custom-buttons");

                    if ($customButtonContainer.length === 0) {
                        $customButtonContainer = $("<div class='fancytree-custom-buttons'></div>");
                        $title.after($customButtonContainer);
                    } else {
                        $customButtonContainer.empty();
                    }

                    let $toggleBtn = $("<button class='toggle-btn'></button>");
                    $customButtonContainer.append($toggleBtn);

                    $toggleBtn.on("dblclick", function (event) {
                        event.stopPropagation();
                        event.preventDefault();
                        console.log("Double-click on eye button intercepted via renderNode.");
                    });

                    const isHidden = node.data.isHidden || false;
                    const icon = isHidden ? "❌" : "👁️";
                    $toggleBtn.html(icon);

                    $title.toggleClass("hidden-node-title", isHidden);
                },

                dnd: {
                    autoExpandMS: 400,
                    focusOnClick: true,
                    preventVoidMoves: true,
                    preventRecursiveMoves: true,
                    dragStart: (node, data) => { $(node.tree.$container).addClass("fancytree-grabbing"); return true; },
                    dragStop: (node, data) => { $(node.tree.$container).removeClass("fancytree-grabbing"); return true; },
                    dragEnter: () => true,
                    dragDrop: (node, data) => data.otherNode.moveTo(node, data.hitMode)
                },
                activate: function (event, data) { /* existing code */ },
                lazyLoad: function (event, data) {
                    data.result = { url: "libs/fancytree-master/demo/ajax-sub2.json" };
                }
            });

            // === DEDUPED + COALESCED HOVER PIPELINE =======================================
            // This avoids multiple mouseenter/mouseleave cascades on the same node.
            //
            // New variables (module-scope):
            // - __ui_lastHoverKey: last processed node key|type + state
            // - __ui_hoverPending: latest pending hover request
            // - __ui_hoverRAF: requestAnimationFrame handle (0 when idle)
            let __ui_lastHoverKey = null;
            let __ui_hoverPending = null;
            let __ui_hoverRAF = 0;

            function __ui_flushHover() {
                const p = __ui_hoverPending;
                __ui_hoverPending = null;
                __ui_hoverRAF = 0;
                if (!p) return;

                const thisSig = `${p.key}|${p.type}|${p.isHighlight ? 1 : 0}`;

                // 1) Dispatch the requested hover state (deduped)
                if (thisSig !== __ui_lastHoverKey) {
                    __ui_lastHoverKey = thisSig;
                    updateRender.highlightElement(p.key, p.type, p.isHighlight);
                }

                // 2) If this was an UNHIGHLIGHT from a non-selected node, immediately
                //    RE-ASSERT all selections so accordions & selected visuals remain open.
                //    (We do it AFTER sending the unhighlight so the selected state wins.)
                if (!p.isHighlight) {
                    const tree = $("#sceneGraphTree").fancytree("getTree");
                    if (tree) {
                        const selectedNodes = tree.getSelectedNodes(true); // include partially selected if you use tri-state
                        if (selectedNodes && selectedNodes.length) {
                            for (let i = 0; i < selectedNodes.length; i++) {
                                const s = selectedNodes[i];
                                // Skip if we just processed the same exact “highlight on” signature
                                const selSig = `${s.key}|${s.type}|1`;
                                if (selSig === __ui_lastHoverKey) continue;

                                // Reassert selection visuals via the same path (idempotent on the renderer side)
                                updateRender.highlightElement(s.key, s.type, true);
                            }
                        }
                    }
                }
            }

            // Expose the local hover flush to the instance (public + private alias).
            this.flushHover = __ui_flushHover;     // public, preferred


            $("#sceneGraphTree")
                .on("mouseenter", ".fancytree-node", function (event) {
                    const node = $.ui.fancytree.getNode(this);
                    if (!node) return;

                    __ui_hoverPending = { key: node.key, type: node.type, isHighlight: true };
                    if (!__ui_hoverRAF) {
                        __ui_hoverRAF = requestAnimationFrame(__ui_flushHover);
                    }
                })
                .on("mouseleave", ".fancytree-node", function (event) {
                    const node = $.ui.fancytree.getNode(this);
                    if (!node) return;

                    // Skip unhighlight if this node or its subtree has a selection
                    let subtreeHasSelection = false;
                    node.visit(function (n) {
                        if (n.selected) { subtreeHasSelection = true; return false; }
                        return true;
                    });
                    if (node.selected || subtreeHasSelection) return;

                    __ui_hoverPending = { key: node.key, type: node.type, isHighlight: false };
                    if (!__ui_hoverRAF) {
                        __ui_hoverRAF = requestAnimationFrame(__ui_flushHover);
                    }
                });
            // ==============================================================================





            $("#sceneGraphTree").on("click", ".toggle-btn", function () {
                const node = $.ui.fancytree.getNode(this); // Get the node associated with the clicked button
                if (node) {
                    toggleNodeVisibility(node);
                }
            });

            function addModelElement(type, parentNode, initData) {
                // 1) Model
                const element = new bioModels.ModelClasses[type](initData);
                MC.data.currentProject.add(type, element, parentNode.data.modelId);

                // 2) Tree
                const tree = $("#sceneGraphTree").fancytree("instance");
                const newNode = parentNode.addNode({
                    key: element.id,
                    title: element.name,
                    folder: isBranchType(type)
                });

                // 3) Geometry
                const mesh = createThreeJSFor(element);
                sceneGraphGroup(parentNode.data.modelId).add(mesh);
                mesh.userData.modelId = element.id;

                return newNode;
            }

            function renameModelElement(node, newName) {
                const element = MC.data.currentProject.getById(node.key);
                element.name = newName;
                node.setTitle(newName);
                updateThreeJSLabel(element.id, newName);
            }

            function removeModelElement(node) {
                // 1) Model
                MC.data.currentProject.removeById(node.key);
                // 2) Tree
                node.remove();
                // 3) Geometry
                disposeMeshFor(node.key);
            }

            function moveModelElement(node, newParentNode) {
                MC.data.currentProject.move(node.key, newParentNode.key);
                // Fancytree’s DnD already moved the node for you
                reparentMesh(node.key, newParentNode.key);
            }

            /*
                        $("#sceneGraphTree")
                            .on("nodeCommand", (e, data) => {
                                const node = $(this).fancytree("getActiveNode");
                                switch (data.cmd) {
                                    case "addChild": addModelElement(nodeType(node), node, {}); break;
                                    case "addSibling":
                                        GUI.addModelElement(nodeType(node), node.getParent(), {});
                                        break;
                                    case "remove": removeModelElement(node); break;
                                    case "rename": node.editStart();  break;
                                }
                            })
                            .on("fancytreebeforerename", (e, data) => {
                                renameModelElement(data.node, data.input.val());
                            })
                            .on("fancytreedragdrop", (e, data) => {
                                moveModelElement(data.otherNode, data.node);
                            });
                            */
            /*
                        // ② Handle context-menu commands
                        $("#sceneGraphTree")
                            .on("nodeCommand", function (event, data) {
                                const node = $("#sceneGraphTree").fancytree("getActiveNode");
                                switch (data.cmd) {
                                    case "rename":
                                        node.editStart();    // ← inline-rename
                                        break;
                                    case "remove":
                                        node.remove();
                                        break;
                                    case "addSibling":
                                        node.addNode({ title: "New node", folder: true, expanded: true },"after", node);
                                        break;
                                    case "addChild":
                                        node.addNode({ title: "New child", folder: true, expanded: true });
                                        break;
                                    case "cut":
                                    case "copy":
                                    case "paste":
                                        // implement your clipboard logic…
                                        break;
                                }
                            });
            */



            $("#sceneGraphTree").on("activate", (e, data) => {
                const mesh = findMesh(data.node.key);
                highlightMesh(mesh);
            });

            function reparentMesh(id, newParentId) {
                const mesh = scene.getObjectByProperty("userData.modelId", id);
                const parentGroup = scene.getObjectByProperty("userData.modelId", newParentId);
                parentGroup.add(mesh);
            }
            

            function rebuildTreeFromModel() {
                const source = MC.data.currentProject.toTreeSource();
                $("#sceneGraphTree").fancytree("instance").reload(source);
            }
            // your toggleNodeVisibility() and contextmenu setup…
            function toggleNodeVisibility(node) {
                // 1) flip state & pick icon
                const isHidden = !node.data.isHidden;
                const icon = isHidden ? "❌" : "👁️";

                //console.log("node.key, node.type, isHidden", node.key, node.type, isHidden)

                // 2) hide/show in 3D
                updateRender.toggleElementVisibility(node.key, node.type, isHidden);

                // 3) update this node’s own look + flag
                $(node.span).find(".fancytree-title")
                    .toggleClass("hidden-node-title", isHidden);
                $(node.span).find(".toggle-btn").html(icon);
                node.data.isHidden = isHidden;

                //console.log("the node", node);

                // 4) propagate to its children
                node.visit(childNode => {
                    $(childNode.span).find(".fancytree-title")
                        .toggleClass("hidden-node-title", isHidden);
                    $(childNode.span).find(".toggle-btn").html(icon);
                    childNode.data.isHidden = isHidden;
                });

                // ─────────────────────────────────────────────────────────
                // 5) **NEW**: propagate to *all* other nodes in the tree
                const tree = $("#sceneGraphTree").fancytree("getTree");
                tree.visit(otherNode => {
                    // skip the one we already did, but match on .name
                    if (otherNode !== node && otherNode.key === node.key) {
                        $(otherNode.span).find(".fancytree-title")
                            .toggleClass("hidden-node-title", isHidden);
                        $(otherNode.span).find(".toggle-btn").html(icon);
                        otherNode.data.isHidden = isHidden;
                    }
                });
            }



            // then bind *after* that, within the same initSceneGraphDialog()
            $("#sceneGraphTree").on("nodeCommand", (event, data) => {
                const node = data.node;              // ← use the node we passed in
                const lvl = node.getLevel();
                const t = LEVEL_TO_TYPE[node.getLevel()];

                switch (data.cmd) {
                    case "rename":
                        node.editStart();
                        break;
                    case "remove":
                        node.remove();
                        break;

                    case "addSibling": {
                        // siblings get the *same* type as the selected node

                        console.log(node);

                        const name = `New ${t}`;

                        node.appendSibling({
                            title: name,
                            folder: lvl < LEVEL_TO_TYPE.length - 1,
                            expanded: true,
                            type: t,
                            icon: false
                        });
                        break;
                    }
                    case "addChild": {
                        // children get the next‐down type
                        const childType = LEVEL_TO_TYPE[lvl + 1];
                        const name = `New ${childType}`;

                        node.addNode({
                            title: name,
                            folder: lvl + 1 < LEVEL_TO_TYPE.length - 1,
                            expanded: true,
                            type: childType,
                            icon: false
                        });
                        node.setExpanded();
                        break;
                    }
                }
            });

            $("#sceneGraphTree").contextmenu({
                delegate: "span.fancytree-node",
                menu: [
                    { title: "Edit <kbd>[F2]</kbd>", cmd: "rename", uiIcon: "ui-icon-pencil" },
                    { title: "Delete <kbd>[Del]</kbd>", cmd: "remove", uiIcon: "ui-icon-trash" },
                    { title: "----" },
                    { title: "New sibling <kbd>[Ctrl+N]</kbd>", cmd: "addSibling", uiIcon: "ui-icon-plus" },
                    { title: "New child <kbd>[Ctrl+Shift+N]</kbd>", cmd: "addChild", uiIcon: "ui-icon-arrowreturn-1-e" },
                    { title: "----" },
                    { title: "Cut <kbd>Ctrl+X</kbd>", cmd: "cut", uiIcon: "ui-icon-scissors" },
                    { title: "Copy <kbd>Ctrl-C</kbd>", cmd: "copy", uiIcon: "ui-icon-copy" },
                    { title: "Paste as child <kbd>Ctrl+V</kbd>", cmd: "paste", uiIcon: "ui-icon-clipboard", disabled: true }
                ],
                beforeOpen: function (event, ui) {

                    const node = $.ui.fancytree.getNode(ui.target);

                    const lvl = node.getLevel();

                    const maxLv = LEVEL_TO_TYPE.length - 1;

                    const $tree = $(this);

                    // never rename or remove the ultimate root
                    $tree.contextmenu("enableEntry", "rename", lvl > 1);
                    $tree.contextmenu("enableEntry", "remove", lvl > 1);

                    // addSibling only if you're below the sceneRoot
                    $tree.contextmenu("enableEntry", "addSibling", lvl > 1);

                    // addChild only if you're not already a gene
                    $tree.contextmenu("enableEntry", "addChild", lvl < maxLv);

                    $tree.contextmenu("enableEntry", "paste", !!CLIPBOARD);
                    node.setActive();
                },
                select: (event, ui) => {
                    const node = $.ui.fancytree.getNode(ui.target);
                    // explicitly fire on the tree
                    $("#sceneGraphTree").trigger("nodeCommand", { cmd: ui.cmd, node });
                }
            });
        });



        this.updateCanvasSize();
    }


    initMenu() {
        const $menu = $('<ul id="menu"></ul>').prependTo('body');

        $menu.append(`
    <li>
        <a href="#">File</a>
        <ul>
            <li><a href="#">New</a></li>
            <li><a href="#">Open</a></li>
            <li><a href="#">Save</a></li>
        </ul>
    </li>
    <li>
        <a href="#">Edit</a>
        <ul>
            <li><a href="#">Undo</a></li>
            <li><a href="#">Redo</a></li>
            <li><a href="#">Cut</a></li>
            <li><a href="#">Copy</a></li>
            <li><a href="#">Paste</a></li>
        </ul>
    </li>
`);

        // Initialize the menu widget
        $menu.menu({
            position: { my: "left top", at: "left bottom" }
        });

        // **Unbind the default hover event handlers**
        $menu.off('mouseenter mouseleave');
        $menu.find('li').off('mouseenter mouseleave');

        // Add click event handlers to top-level menu items
        $menu.find('> li > a').on('click', function (e) {
            e.preventDefault();
            e.stopPropagation();

            const $submenu = $(this).next('ul');

            if ($submenu.is(':visible')) {
                $submenu.hide();
                $(this).removeClass('active');
            } else {
                $menu.find('ul:visible').hide();
                $menu.find('> li > a.active').removeClass('active');
                $submenu.show();
                $(this).addClass('active');
            }
        });

        // Close submenus when clicking outside the menu
        $(document).on('click', function (e) {
            if (!$(e.target).closest('#menu').length) {
                $menu.find('ul:visible').hide();
                $menu.find('> li > a.active').removeClass('active');
            }
        });

        // Prevent clicks inside the menu from closing submenus
        $menu.on('click', function (e) {
            e.stopPropagation();
        });

        // Handle submenu item clicks
        $menu.find('li ul li a').on('click', function (e) {
            e.preventDefault();
            e.stopPropagation();

            // Close all submenus
            $menu.find('ul:visible').hide();
            $menu.find('> li > a.active').removeClass('active');

            // Handle the submenu item action here
            const selectedOption = $(this).text();
            console.log('Selected option:', selectedOption);
        });
    }



    onDialogOpen(event, ui) {
        const $dialogWidget = this.$dialog.dialog("widget");
        const $titlebar = $dialogWidget.find(".ui-dialog-titlebar");

        // 1) Ensure a single button pane exists
        let $buttonPane = $titlebar.find(".ui-dialog-titlebar-buttonpane");
        if ($buttonPane.length === 0) {
            $buttonPane = $('<div class="ui-dialog-titlebar-buttonpane"></div>').appendTo($titlebar);
        } else {
            // Clear previous buttons so we don’t accumulate duplicates between opens
            $buttonPane.empty();
        }

        // 2) Locate or (re)create the Close button
        //    It may be either directly under the titlebar (default jQuery UI),
        //    or inside our button pane from a previous open.
        let $closeButton = $titlebar.find("> .ui-dialog-titlebar-close");
        if ($closeButton.length === 0) {
            $closeButton = $buttonPane.find("> .ui-dialog-titlebar-close");
        }
        if ($closeButton.length === 0) {
            // Recreate a standard jQuery UI close button if it no longer exists
            $closeButton = $('<button type="button"></button>')
                .addClass("ui-button ui-corner-all ui-widget ui-dialog-titlebar-close ui-button-icon-only")
                .attr({ role: "button", title: "Close" })
                .append('<span class="ui-button-icon ui-icon ui-icon-closethick"></span>')
                .append('<span class="ui-button-icon-space"></span>')
                .on("click", () => this.$dialog.dialog("close"));
        } else {
            // Make sure it closes the dialog once (avoid stacked handlers)
            $closeButton.off("click").on("click", () => this.$dialog.dialog("close"));
        }

        // 3) Create Minimize and Maximize buttons fresh each open (no duplicate handlers)
        const $minButton = $('<button type="button"></button>')
            .addClass("ui-button ui-corner-all ui-widget ui-button-icon-only ui-dialog-titlebar-close")
            .attr({ role: "button", title: "Minimize" })
            .append('<span class="ui-button-icon ui-icon ui-icon-minusthick"></span>')
            .append('<span class="ui-button-icon-space"></span>')
            .on("click", () => this.minimizeDialog());

        const $maxButton = $('<button type="button"></button>')
            .addClass("ui-button ui-corner-all ui-widget ui-button-icon-only ui-dialog-titlebar-close")
            .attr({ role: "button", title: "Maximize" })
            .append('<span class="ui-button-icon ui-icon ui-icon-extlink"></span>')
            .append('<span class="ui-button-icon-space"></span>')
            .on("click", () => this.maximizeDialog());

        // 4) Assemble the pane in your preferred order
        $buttonPane
            .append($minButton)
            .append($maxButton)
            .append($closeButton);

        // 5) Keep your styling consistent
        $buttonPane.find(".ui-button").css({
            margin: "0 .1em",
            position: "relative",
            float: "none"
        });
    }


    onDragStart(event, ui) {
        const $dialogWidget = this.$dialog.dialog("widget");
        $dialogWidget.draggable("option", "containment", false);
        $dialogWidget.removeClass('docked');
        $dialogWidget.css({
            left: ui.position.left + 'px',
            top: ui.position.top + 'px',
            position: 'absolute',
            width: "auto",
            height: "auto",
            /*minWidth:"300px"*/
        });

        this.$dockIndicator.hide();
        this.$undockIndicator.hide();
        this.isDocked = false;
        this.dockEdge = null;

        this.updateCanvasSize();
    }

    onDragStop(event, ui) {
        this.applyDock(ui);
        this.updateCanvasSize();
    }

    onWindowResize() {
        if (this.isMaximized) {
            this.$dialog.dialog('option', 'width', $(window).width());
            this.$dialog.dialog('option', 'height', $(window).height());
            this.$dialog.dialog('option', 'position', {
                my: 'left top',
                at: 'left top',
                of: window
            });
        }


        $("#sceneGraphTree").css({
            /*
            width: this.$dialog.dialog.size.width + "px",
            height: this.$dialog.dialog.size.height + "px"*/
        });

        this.updateCanvasSize();
    }

    checkDock(ui) {
        const tolerance = 50;
        const winWidth = $(window).width();
        const winHeight = $(window).height();
        const left = ui.offset.left;
        const top = ui.offset.top;
        const right = left + this.$dialog.parent().outerWidth();
        const bottom = top + this.$dialog.parent().outerHeight();

        this.$dockIndicator.hide();
        this.$undockIndicator.hide();

        let edge = null;
        const menuHeight = (document.querySelector('.prism-menubar')?.offsetHeight || 28);

        if (left <= tolerance) {
            edge = 'left';
            this.$dockIndicator.css({ left: 0, top: 0, width: winWidth / 12, height: winHeight }).show();
        } else if (right >= winWidth - tolerance) {
            edge = 'right';
            const dockWidth = winWidth / 12;
            this.$dockIndicator.css({ left: winWidth - dockWidth, top: 0, width: dockWidth, height: winHeight }).show();

        } else if (top <= tolerance + menuHeight) {
            edge = 'top';
            this.$dockIndicator.css({ left: 0, top: menuHeight, width: winWidth, height: winHeight / 6 }).show();
        } else if (bottom >= winHeight - tolerance) {
            edge = 'bottom';
            this.$dockIndicator.css({ left: 0, top: winHeight * 3 / 4, width: winWidth, height: winHeight / 6 }).show();
        } else if (left >= winWidth * 0.25 && right <= winWidth * 0.75 && top >= winHeight * 0.25 && bottom <= winHeight * 0.75) {
            edge = 'center';
            this.$undockIndicator.show();
        }

        this.$dialog.data('dockEdge', edge);
    }

    applyDock(ui) {
        this.dockEdge = this.$dialog.data('dockEdge');
        this.$dockIndicator.hide();
        this.$undockIndicator.hide();
        const $dialogWidget = this.$dialog.dialog("widget");

        if (this.dockEdge === 'center' || !this.dockEdge) {
            this.isDocked = false;
            $dialogWidget.removeClass('docked');
            this.dockEdge = null;
        } else {
            const winWidth = $(window).width();
            const winHeight = $(window).height();
            let dialogWidth, dialogHeight, left, top;

            this.previousSize = {
                width: this.$dialog.dialog('option', 'width'),
                height: this.$dialog.dialog('option', 'height')
            };
            this.previousPosition = this.$dialog.parent().offset();

            const menuHeight = (document.querySelector('.prism-menubar')?.offsetHeight || 28);

            if (this.dockEdge === 'left') {
                left = 0;
                top = menuHeight;
                dialogWidth = winWidth / 12;
                dialogHeight = winHeight - menuHeight;
            } else if (this.dockEdge === 'right') {
                dialogWidth = winWidth / 12;
                dialogHeight = winHeight - menuHeight;
                left = winWidth - dialogWidth;
                top = menuHeight;
            } else if (this.dockEdge === 'top') {
                left = 0;
                top = menuHeight;
                dialogWidth = winWidth;
                dialogHeight = winHeight / 4;
            } else if (this.dockEdge === 'bottom') {
                left = 0;
                top = winHeight * 3 / 4;
                dialogWidth = winWidth;
                dialogHeight = winHeight / 4;
            }

            this.$dialog.dialog('option', 'width', dialogWidth);
            this.$dialog.dialog('option', 'height', dialogHeight);
            this.$dialog.dialog('option', 'position', {
                my: 'left top',
                at: `left+${left} top+${top}`,
                of: window,
                collision: 'none'
            });
            this.isDocked = true;
            $dialogWidget.addClass('docked');
        }
    }

    minimizeDialog() {
        const $dialogWidget = this.$dialog.dialog("widget");
        const $titlebar = $dialogWidget.find('.ui-dialog-titlebar');
        if (this.isMinimized) {
            this.$dialog.find('.ui-dialog-content').show();
            this.$dialog.dialog('option', 'height', this.previousSize.height);
            $dialogWidget.removeClass('minimized');
            this.isMinimized = false;
        } else {
            if (!this.isMaximized) {
                this.previousSize.height = this.$dialog.dialog('option', 'height');
                this.previousPosition = this.$dialog.parent().position();
            }
            this.$dialog.find('.ui-dialog-content').hide();
            const titlebarHeight = $titlebar.outerHeight();
            this.$dialog.dialog('option', 'height', titlebarHeight);
            $dialogWidget.addClass('minimized');
            this.isMinimized = true;
        }
        this.updateCanvasSize();
    }

    maximizeDialog() {
        const $dialogWidget = this.$dialog.dialog("widget");
        if (this.isMaximized) {
            this.$dialog.dialog('option', 'width', this.previousSize.width);
            this.$dialog.dialog('option', 'height', this.previousSize.height);
            this.$dialog.dialog('option', 'position', {
                my: 'left top',
                at: `left+${this.previousPosition.left} top+${this.previousPosition.top}`,
                of: window
            });
            this.isMaximized = false;
            $dialogWidget.removeClass('maximized');
        } else {
            if (!this.isMinimized) {
                this.previousSize.width = this.$dialog.dialog('option', 'width');
                this.previousSize.height = this.$dialog.dialog('option', 'height');
                this.previousPosition = this.$dialog.parent().offset();
            }
            this.$dialog.dialog('option', 'width', $(window).width());
            this.$dialog.dialog('option', 'height', $(window).height());
            this.$dialog.dialog('option', 'position', {
                my: 'left top',
                at: 'left top',
                of: window
            });
            this.isMaximized = true;
            $dialogWidget.addClass('maximized');
        }
        this.updateCanvasSize();
    }

    updateCanvasSize() {
        const winWidth = $(window).width();
        const winHeight = $(window).height();
        const dialogWidth = this.$dialog.parent().outerWidth();
        const dialogHeight = this.$dialog.parent().outerHeight();

        let canvasWidth = winWidth;
        let canvasHeight = winHeight;
        let canvasLeft = 0;
        let canvasTop = 0;

        const menuHeight = (document.querySelector('.prism-menubar')?.offsetHeight || 28);

        if (this.isMinimized) {

            canvasWidth = winWidth;
            canvasLeft = 0;
            canvasTop = menuHeight;

        }
        else if (this.isDocked) {
            if (this.dockEdge === 'left') {

                canvasWidth = winWidth - dialogWidth;
                canvasLeft = dialogWidth;
                canvasTop = menuHeight;

            } else if (this.dockEdge === 'right') {

                canvasWidth = winWidth - dialogWidth;
                canvasLeft = 0;
                canvasTop = menuHeight;
            } else if (this.dockEdge === 'top') {
                canvasHeight = winHeight - dialogHeight - menuHeight;
                canvasTop = dialogHeight + menuHeight;
            } else if (this.dockEdge === 'bottom') {
                canvasHeight = winHeight - dialogHeight;
                canvasTop = 0;
            }
        } else {
            canvasTop = menuHeight;
        }

        this.canvas.style.width = `${canvasWidth}px`;
        this.canvas.style.height = `${canvasHeight}px`;
        this.canvas.style.left = `${canvasLeft}px`;
        this.canvas.style.top = `${canvasTop}px`;

        this.renderer.setSize(canvasWidth, canvasHeight);
        this.camera.aspect = canvasWidth / canvasHeight;
        this.camera.updateProjectionMatrix();
    }
}


// ─────────────────────────────────────────────────────────────
// Scene Graph source builders (normal vs boolean)
// ─────────────────────────────────────────────────────────────
MC.functions.__buildSceneGraphSourceNormal = function __buildSceneGraphSourceNormal() {
    // Try using toTreeSource if it exists and works
    if (MC.data.currentProject && typeof MC.data.currentProject.toTreeSource === 'function') {
        try {
            const source = MC.data.currentProject.toTreeSource();
            if (source && Array.isArray(source) && source.length > 0) {
                return source;
            }
        } catch (e) {
            console.warn('toTreeSource failed, using manual build:', e);
        }
    }

    // Fallback: Build the source structure manually
    const rootNode = {
        title: `scene graph [${MC.data.currentProject && MC.data.currentProject.title ? MC.data.currentProject.title : 'project'}]`,
        key: "mcproject",
        folder: true,
        expanded: true,
        children: [],
        type: "sceneRoot",
        icon: false
    };

    // Add samples as children
    if (MC.data.currentProject && Array.isArray(MC.data.currentProject.children)) {
        MC.data.currentProject.children.forEach(parent => {
            if (parent.children && Array.isArray(parent.children)) {
                parent.children.forEach(child => {
                    rootNode.children.push({
                        title: `${child.name} (sample)`,
                        key: child.key || `${parent.key}|${child.name}`,
                        folder: true,
                        expanded: false,
                        type: "sample",
                        children: [],
                        icon: false
                    });
                });
            }
        });
    }

    return [rootNode];
};

MC.functions.__buildSceneGraphSourceBoolean = function __buildSceneGraphSourceBoolean() {
    // Mirror the RESULT logic used in geometry for the boolean branch
    const opSel = (MC.ui.booleanOperator && MC.ui.booleanOperator.selectEl) ? MC.ui.booleanOperator.selectEl.value : '';
    const aSel = (MC.ui.ctrlA && MC.ui.ctrlA.selectEl) ? MC.ui.ctrlA.selectEl.value : '';
    const bSel = (MC.ui.ctrlB && MC.ui.ctrlB.selectEl) ? MC.ui.ctrlB.selectEl.value : '';

    if (!opSel || !aSel || !MC.data.currentProject || !Array.isArray(MC.data.currentProject.children)) {
        // Nothing to show
        return [{
            title: `scene graph [${MC.data.currentProject && MC.data.currentProject.title ? MC.data.currentProject.title : 'project'}]`,
            key: "mcproject",
            folder: true,
            expanded: true,
            children: [],
            type: "sceneRoot",
            icon: false
        }];
    }

    const findRows = (id) => {
        const p = MC.data.currentProject.children.find(c => c.id === id);
        if (!p || !p.children || !p.children[0] || !Array.isArray(p.children[0].data)) return [];
        const raw = p.children[0].data;
        return Array.isArray(MC.data.uniqueReactions) ? raw.filter(r => MC.data.uniqueReactions.includes(r[2])) : raw;
    };

    const A = findRows(aSel);
    const B = (bSel && bSel !== aSel) ? findRows(bSel) : [];

    const setA = new Set(A.map(r => r[2]));
    const setB = new Set(B.map(r => r[2]));

    let R = [];
    switch (opSel) {
        case 'A∪B': {
            const seenRx = new Set();
            R = [...A];
            A.forEach(r => seenRx.add(r[2]));
            for (const r of B) {
                if (!seenRx.has(r[2])) R.push(r);
            }
            break;
        }
        case 'A∩B': {
            const inBoth = new Set([...setA].filter(rx => setB.has(rx)));
            R = [
                ...A.filter(r => inBoth.has(r[2])),
                ...B.filter(r => inBoth.has(r[2]))
            ];
            break;
        }
        case 'A∧¬B':
            R = A.filter(r => !setB.has(r[2]));
            break;
        case 'B∧¬A':
            R = B.filter(r => !setA.has(r[2]));
            break;
        case 'A△B': {
            const onlyA = A.filter(r => !setB.has(r[2]));
            const onlyB = B.filter(r => !setA.has(r[2]));
            R = [...onlyA, ...onlyB];
            break;
        }
        default:
            R = [];
    }

    // Dedup only exact duplicates within the SAME pathway (pathwayName + reactionId)
    const seenPair = new Set();
    const RESULT = [];
    for (const row of R) {
        const pathwayName = row[0];
        const rxId = row[2];
        const k = `${pathwayName}||${rxId}`;
        if (!seenPair.has(k)) {
            seenPair.add(k);
            RESULT.push(row);
        }
    }

    // Group RESULT by pathway -> Set(rxIds)
    const grouped = new Map();
    for (const row of RESULT) {
        const pathwayName = row[0];
        const rxId = row[2];
        if (!grouped.has(pathwayName)) grouped.set(pathwayName, new Set());
        grouped.get(pathwayName).add(rxId);
    }

    // Resolve pathway name -> UUID (consistent with geometry)
    const idByName = {};
    if (Array.isArray(MC.data.pathwayModels)) {
        for (const m of MC.data.pathwayModels) {
            if (m && m.name && m.id) idByName[m.name] = m.id;
        }
    }

    const pathwayChildren = [];
    grouped.forEach((rxSet, pathwayName) => {
        const pathwayUUID = idByName[pathwayName] || pathwayName;
        const rxChildren = [];
        rxSet.forEach(rxId => {
            rxChildren.push({
                title: rxId,
                key: `${pathwayUUID}|AUB|${rxId}`,
                folder: false,
                expanded: false,
                type: "reaction",
                icon: false
            });
        });
        pathwayChildren.push({
            title: `${pathwayName} (pathway)`,
            key: pathwayUUID,
            folder: true,
            expanded: false,
            type: "pathway",
            icon: false,
            children: rxChildren
        });
    });

    return [{
        title: `scene graph [${MC.data.currentProject.title}]`,
        key: "mcproject",
        folder: true,
        expanded: true,
        type: "sceneRoot",
        icon: false,
        children: [{
            title: `${opSel} result (sample)`,
            key: "sample|AUB",
            folder: true,
            expanded: true,
            type: "sample",
            icon: false,
            children: pathwayChildren
        }]
    }];

};
/*
// Public refresher (called from GUI and internally)
MC.functions.ensureSceneGraphMatchesBooleanMode = function ensureSceneGraphMatchesBooleanMode() {
    const isBoolean = !!(MC.ui.booleans && (typeof MC.ui.booleans.booleans === 'boolean') && MC.ui.booleans.booleans);
    const source = isBoolean ? MC.functions.__buildSceneGraphSourceBoolean() : MC.functions.__buildSceneGraphSourceNormal();

    const treeInst = $("#sceneGraphTree").fancytree("instance");
    if (treeInst) {
        treeInst.reload(source);
    }
};
*/