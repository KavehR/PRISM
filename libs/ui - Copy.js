import * as MC_UI from './MGS.2.GUI.js';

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
        this.initMenu();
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

            open: (event, ui) => this.onDialogOpen(event, ui),
            dragStart: (event, ui) => this.onDragStart(event, ui),
            drag: (event, ui) => this.checkDock(ui),
            dragStop: (event, ui) => this.onDragStop(event, ui),
            resizeStop: (event, ui) => this.updateCanvasSize(),
            close: () => this.updateCanvasSize()
        });

        $(window).on('resize', () => this.onWindowResize());
        var CLIPBOARD = null;

        $(function () {
            sceneGraphTree = $("#sceneGraphTree").fancytree({
                debugLevel: 0,
                extensions: ["dnd", "edit"],
                filter: {
                    autoExpand: true,   // open up branches to show matches
                    mode: "hide"        // hide non‐matching nodes
                },
                source: MC_UI.allProjects,

                selectMode: 3,    // multi-hierarchical
                stopOnParents: true,
                checkbox: true,   // show checkboxes for selection
                select: (event, data) => {
                    console.log("Selected nodes:", data.tree.getSelectedNodes());
                },


                // ① Configure the edit extension
                edit: {
                    // start editing with F2 or double-click
                    triggerStart: ["f2", "dblclick"],
                    // when closing, if data.save===true commit the change
                    beforeClose: (event, data) => {
                        if (data.save && data.input) {
                            data.node.setTitle(data.input.val());
                        }
                        return true;  // close always
                    },
                    // optional: disallow empty titles
                    validate: (event, data) => {
                        if (data.input.val().trim() === "") {
                            return { status: false, message: "Title may not be empty" };
                        }
                    }
                },


                renderNode: function (event, data) {
                    const node = data.node;
                    var $span = $(node.span);

                    const $title = $span.find(".fancytree-title");

                    const icons = {
                        sceneRoot: "🧊",
                        MCProject: "📁",
                        metagenome: "🌐",
                        organism: "🦠",
                        metabolism: "♻️",
                        pathway: "🛤️",
                        reaction: "⚗️",
                        enzyme: "⚙️",
                        gene: "🧬",
                        sample: "🧪"
                    };

                    console.log(node);

                    const emoji = icons[node.type];
                    $title.text(`${emoji} ${node.title}`);

                    if ($span.find(".toggle-btn").length === 0) {
                        $span.find(".fancytree-title").after(
                            $("<button class='toggle-btn'>👁️</button>").click(function () {
                                toggleNodeVisibility(node);
                            })
                        );
                    }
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

            const tree = $("#sceneGraphTree").fancytree("instance");



            function addModelElement(type, parentNode, initData) {
                // 1) Model
                const element = new bioModels.ModelClasses[type](initData);
                currentProject.add(type, element, parentNode.data.modelId);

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
                const element = currentProject.getById(node.key);
                element.name = newName;
                node.setTitle(newName);
                updateThreeJSLabel(element.id, newName);
            }

            function removeModelElement(node) {
                // 1) Model
                currentProject.removeById(node.key);
                // 2) Tree
                node.remove();
                // 3) Geometry
                disposeMeshFor(node.key);
            }

            function moveModelElement(node, newParentNode) {
                currentProject.move(node.key, newParentNode.key);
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
                const source = currentProject.toTreeSource();
                $("#sceneGraphTree").fancytree("instance").reload(source);
            }
            // your toggleNodeVisibility() and contextmenu setup…
            function toggleNodeVisibility(node) {
                // Determine the target visibility state based on the current state
                const isHidden = !node.data.isHidden;
                const icon = isHidden ? "❌" : "👁️";

                // Update the parent node's icon and styling
                $(node.span).find(".fancytree-title").toggleClass("hidden-node-title", isHidden);
                $(node.span).find(".toggle-btn").html(icon);
                node.data.isHidden = isHidden;

                // Update all child nodes to match the parent node's visibility state
                node.visit(function (childNode) {
                    $(childNode.span).find(".fancytree-title").toggleClass("hidden-node-title", isHidden);
                    $(childNode.span).find(".toggle-btn").html(icon);
                    childNode.data.isHidden = isHidden;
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
        const $titlebar = $dialogWidget.find('.ui-dialog-titlebar');

        $titlebar.find('.ui-dialog-titlebar-buttonpane').remove();
        const $closeButton = $titlebar.find('.ui-dialog-titlebar-close');

        const $minButton = $('<button type="button"></button>')
            .addClass('ui-button ui-corner-all ui-widget ui-button-icon-only ui-dialog-titlebar-close')
            .attr('role', 'button')
            .attr('title', 'Minimize')
            .append('<span class="ui-button-icon ui-icon ui-icon-minusthick"></span>')
            .append('<span class="ui-button-icon-space"></span>');

        const $maxButton = $('<button type="button"></button>')
            .addClass('ui-button ui-corner-all ui-widget ui-button-icon-only ui-dialog-titlebar-close')
            .attr('role', 'button')
            .attr('title', 'Maximize')
            .append('<span class="ui-button-icon ui-icon ui-icon-extlink"></span>')
            .append('<span class="ui-button-icon-space"></span>');

        const $buttonPane = $('<div class="ui-dialog-titlebar-buttonpane"></div>')
            .append($minButton)
            .append($maxButton)
            .append($closeButton)
            .appendTo($titlebar);

        $buttonPane.find('.ui-button').css({
            margin: '0 .1em',
            position: 'relative',
            float: 'none'
        });

        $minButton.on('click', () => this.minimizeDialog());
        $maxButton.on('click', () => this.maximizeDialog());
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
        const menuHeight = $('#menu').outerHeight();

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

            const menuHeight = $('#menu').outerHeight();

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

        const menuHeight = $('#menu').outerHeight();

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
