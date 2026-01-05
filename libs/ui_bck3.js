import * as GUI from './MGS.2.GUI.js';

const LEVEL_TO_TYPE = [
    null,
    "sceneRoot",
    "MCProject",
    "metagenome",
    "organism",
    "metabolism",
    "pathway",
    "reaction",
    "enzyme",
    "gene"
];

// Helper: always return title case ("Clade", "Family", ...)
function formatRankDisplay(rank) {
    if (!rank) return "";
    return rank.charAt(0).toUpperCase() + rank.slice(1).toLowerCase();
}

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

                                    console.log('test');
                                    // This is the specific child node we want to find and expand next
                                    const targetChild = lineageObjects[i + 1];

                                    // 8.1. Ensure the parent node's children have been loaded
                                    if (!lastNode.isLoaded()) {
                                        await lastNode.load();
                                    }

                                    //if (lastNode.isExpanded() && !lastNode.hasChildren()) {
                                    if (lastNode.isExpanded()) {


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
                                                    if (rk === "clade" || rk === "unranked" || rk === "no rank") {/*console.log("skipped: ", rk);*/ return null; }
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
}
