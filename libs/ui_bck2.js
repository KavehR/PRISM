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
            "superkingdom", "kingdom", "phylum", "class",
            "order", "family", "genus", "species"
        ];
        const RANK_EMOJI = {
            superkingdom: "🌐",
            kingdom: "👑",
            phylum: "🌿",
            class: "🏷️",
            order: "📑",
            family: "👪",
            genus: "🍃",
            species: "🌱"
        };

        const roots = [
            { title: `${RANK_EMOJI.superkingdom} Bacteria`, key: "2", folder: true, lazy: true, icon: false, data: { rank: "superkingdom" } },
            { title: `${RANK_EMOJI.superkingdom} Archaea`, key: "2157", folder: true, lazy: true, icon: false, data: { rank: "superkingdom" } },
            { title: `${RANK_EMOJI.superkingdom} Eukaryota`, key: "2759", folder: true, lazy: true, icon: false, data: { rank: "superkingdom" } },
            { title: `${RANK_EMOJI.superkingdom} Viruses`, key: "10239", folder: true, lazy: true, icon: false, data: { rank: "superkingdom" } }
        ];

        const branchCache = {};
        const lineageCache = {};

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
                const $search = $("<input>")
                    .attr({ id: 'taxonomy-search', placeholder: 'Rechercher...' })
                    .css({ margin: '4px', width: 'calc(100% - 10px)' });

                // Check if the search input already exists to avoid prepending multiple times
                if ($content.find('#taxonomy-search').length === 0) {
                    $content.prepend($search);
                }

                const $treeEl = $("#TaxonomyGraphTree");
                let tree = $treeEl.fancytree("instance"); // Get existing instance

                // Only initialize if a Fancytree instance does not already exist
                if (!tree) {
                    // Expand the tree down to a given taxid, loading all siblings at each step:
                    // REPLACE the entire expandToTaxid function with the following:

                    /**
                     * Expand Fancytree to the full lineage for a given taxid, using a single lineage array response.
                     * Assumes the endpoint returns lineage as [{taxid, name, rank, ...}, ...] from root to leaf.
                     * If you need to adjust the endpoint, do so before using this.
                     *
                     * @param {string|number} taxid - The taxid for which to expand lineage
                     * @param {Function} [callback] - Optional callback after expansion
                     */
                    async function expandToTaxid(taxid, callback) {
                        // Endpoint assumed to return: [{taxid, name, rank, ...}, ...], root→species
                        const endpoint = `https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy/taxon/${encodeURIComponent(taxid)}?api_key=${API_KEY}`;


                        let lineageObjects = [];
                        try {
                            const response = await fetch(endpoint);
                            if (!response.ok) throw new Error(`Failed to get taxonomy for taxid(s) ${taxid}`);
                            const json = await response.json();

                            if (!json.taxonomy_nodes || !Array.isArray(json.taxonomy_nodes)) {
                                throw new Error('No taxonomy_nodes array found');
                            }

                            // Build taxid→taxonomy object map
                            const taxById = {};
                            json.taxonomy_nodes.forEach(node => {
                                if (node.taxonomy && node.taxonomy.tax_id) {
                                    taxById[node.taxonomy.tax_id] = node.taxonomy;
                                }
                            });

                            // Get the leaf node (should be last in the lineage)
                            const leafTax = Object.values(taxById).find(tax => Array.isArray(tax.lineage));
                            if (!leafTax) throw new Error('No leaf node with lineage found');

                            // Rebuild lineage path (from root to leaf), but only use present nodes
                            const fullLineageTaxids = (leafTax.lineage || []).concat([leafTax.tax_id]);
                            lineageObjects = fullLineageTaxids.map(tid => taxById[tid]).filter(Boolean);

                            // Optionally, warn if any taxids were missing
                            const missing = fullLineageTaxids.filter(tid => !taxById[tid]);
                            if (missing.length) {
                                console.warn("Missing taxonomy data for taxids:", missing);
                            }

                        } catch (err) {
                            console.error('Error fetching lineage:', err);
                            if (callback) callback(err);
                            return;
                        }


                        const tree = $("#TaxonomyGraphTree").fancytree("getTree");
                        if (!tree || typeof tree.getRootNode !== "function" || !tree.getRootNode()) {
                            // Tree is not initialized, or has no root node
                            console.warn("Fancytree instance not ready!");
                            return;
                        }

                        let parentNode = tree.getRootNode();
                        let lastNode = null;
                        for (let i = 0; i < lineageObjects.length; ++i) {
                            const obj = lineageObjects[i];
                            // Try to find the node (by tax_id as key or in data)
                            let node = parentNode.getChildren()?.find(n => n.data.tax_id == obj.tax_id);

                            if (!node) {
                                // Optionally, create node if not found:
                                node = parentNode.addChildren({
                                    title: obj.organism_name,
                                    key: String(obj.tax_id),
                                    data: {
                                        tax_id: obj.tax_id,
                                        rank: obj.rank,
                                        // ...more as needed
                                    },
                                    icon: getRankIcon(obj.rank, i)
                                });
                            }
                            // Expand the node synchronously (should be fast, unless you use lazy)
                            node.setExpanded(true);
                            parentNode = node;
                            lastNode = node;
                        }
                        // Optionally activate/select the last node
                        if (lastNode) {
                            lastNode.setActive(true);
                            lastNode.scrollIntoView();
                        }
                        

                        // Optionally: activate/select the last node
                        if (lastNode) {
                            lastNode.setActive(true);
                            lastNode.scrollIntoView();
                        }

                        if (callback) callback(null, lastNode);
                    }

                    // Helper: get icon for a rank/level
                    function getRankIcon(rank, levelIndex) {
                        // Example: switch by rank or use level index
                        switch (rank) {
                            case "superkingdom": return "fa fa-globe";
                            case "phylum": return "fa fa-leaf";
                            case "class": return "fa fa-tree";
                            case "order": return "fa fa-sitemap";
                            case "family": return "fa fa-users";
                            case "genus": return "fa fa-folder";
                            case "species": return "fa fa-leaf";
                            // Add more as needed, fallback:
                            default:
                                // Optionally, use levelIndex to color/shape by depth
                                return "fa fa-circle";
                        }
                    }


                    const debouncedExpandToTaxid = debounce(expandToTaxid, 500);

                    tree = $treeEl.fancytree({
                        source: roots,
                        checkbox: false,
                        icon: false,
                        titlesTabbable: true,
                        lazyLoad: (evt, data) => {
                            const parentRank = data.node.data.rank;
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

                                    // 1) Break the IDs into smaller batches to keep each URL short
                                    const batchSize = 200;
                                    const idBatches = [];
                                    for (let i = 0; i < ids.length; i += batchSize) {
                                        idBatches.push(ids.slice(i, i + batchSize));
                                    }

                                    // 2) Fetch each batch in parallel, then flatten all results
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
                                    .filter(n => n.rank?.toLowerCase() === nextRank) // Keep this filter as the API call limits ranks
                                    .map(n => {
                                        const rk = (n.rank || "").toLowerCase();
                                        const emoji = RANK_EMOJI[rk] || "";
                                        const isSpecies = rk === "species";
                                        return {
                                            title: `${emoji} ${n.organism_name} (${n.rank})`,
                                            key: String(n.tax_id),
                                            folder: !isSpecies,
                                            lazy: !isSpecies,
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

                    // Autocomplete wiring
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
                        focus(event, ui) {
                            event.preventDefault();
                            $(this).val(ui.item.value);
                            debouncedExpandToTaxid(ui.item.taxid);
                        },
                        select(event, ui) {
                            (tree.rootNode || tree.getRootNode()).visit(n => n.setActive(false));

                            fetch(`${TAXON_BASE}${ui.item.taxid}?api_key=${API_KEY}`)
                                .then(r => r.json())
                                .then(j => j.taxonomy_nodes[0].taxonomy.lineage || [])
                                .then(lineage => [
                                    ...lineage.map(String),
                                    String(ui.item.taxid)
                                ])
                                .then(allIds => {
                                    const key = allIds.join(",");
                                    if (!branchCache[key]) {
                                        branchCache[key] = fetch(`${TAXON_BASE}${key}?api_key=${API_KEY}`)
                                            .then(r => r.json())
                                            .then(js => js.taxonomy_nodes || []);
                                    }
                                    return branchCache[key];
                                })
                                .then(nodes => {
                                    const byRank = {};
                                    nodes.forEach(n => {
                                        const t = n.taxonomy || n;
                                        let rk = (t.rank || "").toLowerCase();
                                        if (rk === "domain") rk = "superkingdom";
                                        if (RANK_ORDER.includes(rk)) {
                                            byRank[rk] = {
                                                tax_id: String(t.tax_id),
                                                name: t.organism_name || t.sci_name,
                                                rank: rk
                                            };
                                        }
                                    });
                                    const path = RANK_ORDER
                                        .filter(rk => byRank[rk])
                                        .map(rk => byRank[rk].tax_id);
                                    return { path, byRank };
                                })
                                .then(async ({ path }) => {
                                    if (!path.length) throw new Error("No valid ranks found");
                                    let parent = tree.getNodeByKey(path[0]);
                                    if (!parent) throw new Error("Superkingdom root not found");

                                    for (let i = 1; i < path.length; i++) {
                                        // If children aren't loaded yet, trigger lazy load explicitly
                                        if (!parent.children || parent.isUndefined()) {

                                            if (tree.phase !== "init") { // or whatever valid phase
                                                // Not safe, so skip
                                                return;
                                            }

                                            await new Promise(resolve => {
                                                parent.load(true).then(() => resolve());
                                            });
                                        }
                                        // Now find the next node down the path
                                        let nextNode = parent.getChildren().find(n => n.key === path[i]);
                                        if (!nextNode) {
                                            console.warn(`Node ${path[i]} not found after lazy load in select. Attempting direct fetch.`);
                                            const directResponse = await fetch(`${TAXON_BASE}${path[i]}?api_key=${API_KEY}`);
                                            const directJ = await directResponse.json();
                                            const directTaxonomy = directJ.taxonomy_nodes?.[0]?.taxonomy;

                                            if (directTaxonomy) {
                                                const rk = (directTaxonomy.rank || "").toLowerCase();
                                                const emoji = RANK_EMOJI[rk] || "";
                                                const isSpecies = rk === "species";
                                                nextNode = parent.addNode({
                                                    title: `${emoji} ${directTaxonomy.organism_name} (${directTaxonomy.rank})`,
                                                    key: String(directTaxonomy.tax_id),
                                                    folder: !isSpecies,
                                                    lazy: !isSpecies,
                                                    icon: false,
                                                    data: { rank: rk }
                                                });
                                                console.log(`Node ${path[i]} added directly in select.`);
                                            } else {
                                                console.error(`Failed to fetch direct metadata for node: ${path[i]}. Stopping expansion in select.`);
                                                return;
                                            }
                                        }

                                        if (nextNode) {
                                            parent.setExpanded(true);
                                            parent = nextNode;
                                        } else {
                                            console.error("Expected node not found after load in select:", path[i]);
                                            return;
                                        }
                                    }

                                    parent.setExpanded(true);
                                    parent.setActive(true);
                                    parent.setFocus();
                                })
                                .catch(err => console.error("Autocomplete expansion error:", err));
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
                }
            }
        });
    }






    /*
        initTaxonomyGraphDialog() {
            const $dlg = $("#TaxonomyGraphDialog").dialog({
                width: 450, height: 600,
                resizable: { handles: 'n,e,s,w,ne,se,sw,nw' },
                draggable: true,
                open: () => {
                    const roots = [
                        { title: "Bacteria", key: "2", folder: true, lazy: true, data: { rank: "superkingdom" } },
                        { title: "Archaea", key: "2157", folder: true, lazy: true, data: { rank: "superkingdom" } },
                        { title: "Eukaryota", key: "2759", folder: true, lazy: true, data: { rank: "superkingdom" } },
                        { title: "Viruses", key: "10239", folder: true, lazy: true, data: { rank: "superkingdom" } }
                    ];
    
                    $("#TaxonomyGraphTree").fancytree({
                        source: roots,
    
                        lazyLoad: (evt, data) => {
    
                            const parentRank = data.node.data.rank.toLowerCase();
    
                            let nextRank;
                            switch (parentRank) {
                                case "superkingdom":
                                    nextRank = "kingdom";
                                    break;
                                case "kingdom":
                                    nextRank = "phylum";
                                    break;
                                case "phylum":
                                    nextRank = "class";
                                    break;
                                case "class":
                                    nextRank = "order";
                                    break;
                                case "order":
                                    nextRank = "family";
                                    break;
                                case "family":
                                    nextRank = "genus";
                                    break;
                                default:
                                    nextRank = "species";
                            }
                            console.log(`Expanding ${parentRank} → nextRank=${nextRank}`);
    
                            data.result = this.ncbiChildren(data.node.key, nextRank)
                                .then(ids => {
                                    console.log("► child IDs:", ids);
                                    return this.ncbiMeta(ids);
                                })
                                .then(nodes => {
                                    console.log("► raw metadata nodes:", nodes);
                                    const filtered = nodes.filter(n => {
                                        const ok = typeof n.rank === "string" && n.rank.toLowerCase() === nextRank;
                                        if (!ok) console.log("   ↳ dropping node (wrong rank):", n);
                                        return ok;
                                    });
                                    console.log(`► after filter to ${nextRank}:`, filtered);
    
                                    return filtered.map(n => ({
                                        title: `${n.organism_name} (${n.rank})`,
                                        key: String(n.tax_id),
                                        folder: (n.children_tax_ids?.length || n.children?.length) > 0,
                                        lazy: (n.children_tax_ids?.length > 0),
                                        data: { rank: n.rank }
                                    }));
                                });
                        },
                        activate: (e, d) => {
                            const n = d.node;
                            if (n.data.rank === 'species') {
                                console.log('Selected species:', n.title, 'NCBI taxid:', n.key);
                                // Insert organism import logic here
                            }
                        }
                    });
                }
            });
        }
    */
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
            $("#sceneGraphTree").fancytree({
                debugLevel: 0,
                extensions: ["dnd", "edit"],
                filter: {
                    autoExpand: true,   // open up branches to show matches
                    mode: "hide"        // hide non‐matching nodes
                },
                source: GUI.allProjects,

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
                        gene: "🧬"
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
