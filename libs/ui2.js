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
            species: "🌱",
            clade: "🌳", // <<-- just add new ranks as you encounter them
            // ... add more as you discover new ranks in NCBI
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
                                if (rk === "clade") continue;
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

}
