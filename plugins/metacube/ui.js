import * as MC_UI from './MGS.2.GUI.js';
import * as updateRender from './MGS.2.geometry.js';
import { MC, mcRoot } from './MGS.2.state.js';
import { McDialog } from './mc-dialog.js';

const NODE_ICONS = {
    sceneRoot: "🧊",
    metagenome: "🌐",
    organism: "🦠",
    metabolism: "♻️",
    pathway: "🛤️",
    reaction: "⚗️",
    enzyme: "⚙️",
    gene: "🧬",
    sample: "🧪",
    'kegg-map': "🧬",
    'kegg-category': "🗂️",
    'kegg-pathway': "🛤️",
    'kegg-compound': "⬡",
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

export let sceneGraphTree;

export class UI {
    constructor(canvas, renderer, camera) {
        this._dialog = null;    // McDialog (scene graph)
        this._dockIndicator = UI._createIndicator('dock-highlight');
        this._undockIndicator = UI._createIndicator('undock-highlight');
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

    static _createIndicator(cls) {
        const el = document.createElement('div');
        el.className = cls;
        el.style.display = 'none';
        mcRoot().appendChild(el);
        return el;
    }



    initSceneGraphDialog() {
        const sgContentEl = document.getElementById('sceneGraphDialog');
        if (!sgContentEl) {
            console.error("Dialog element #sceneGraphDialog not found.");
            return;
        }

        this._dialog = new McDialog(sgContentEl, {
            autoOpen: false,
            open: () => {
                this._addTitlebarButtons();

                // Build search bar (once)
                if (!sgContentEl.querySelector('#scene-search')) {
                    const sc = document.createElement('div');
                    sc.style.cssText = 'display:flex;align-items:center;gap:1em;margin:4px 0;';
                    const inp = document.createElement('input');
                    inp.id = 'scene-search';
                    inp.placeholder = 'search...';
                    inp.style.width = 'calc(100% - 37px)';
                    sc.appendChild(inp);
                    sgContentEl.insertBefore(sc, sgContentEl.firstChild);
                }

                const _sgSearchEl = document.getElementById('scene-search');

                let previousFocusedItem = null;
                let currentFocusedItem = null;


                $(_sgSearchEl).autocomplete({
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
                                        nodeKey: node.key,   // store node's key for selection action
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



                _sgSearchEl.addEventListener('input', debounce(e => {
                    const tree = $("#sceneGraphTree").fancytree("instance");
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
            resizeStop: () => this.updateCanvasSize(),
            close: () => this.updateCanvasSize()
        });

        window.addEventListener('resize', () => this.onWindowResize());
        var CLIPBOARD = null;

        // Store the original FancytreeNode renderTitle method
        const originalFancytreeRenderTitle = $.ui.fancytree._FancytreeNodeClass.prototype.renderTitle;

        // Override the renderTitle prototype method
        $.ui.fancytree._FancytreeNodeClass.prototype.renderTitle = function () {
            originalFancytreeRenderTitle.apply(this, arguments);
            // MetaCube's own trees only (on its page: every tree)
            if (!this.tree?.$container?.[0]?.closest('.metacube')) return;

            const node = this;
            const span = node.span;
            if (!span) return;
            const title = span.querySelector('.fancytree-title');
            if (!title) return;

            const emoji = NODE_ICONS[node.type];
            title.textContent = emoji ? `${emoji} ${node.title}` : node.title;

            let btnC = span.querySelector('.fancytree-custom-buttons');
            if (!btnC) {
                btnC = document.createElement('div');
                btnC.className = 'fancytree-custom-buttons';
                title.after(btnC);
            } else {
                btnC.innerHTML = '';
            }

            const toggleBtn = document.createElement('button');
            toggleBtn.className = 'toggle-btn';
            btnC.appendChild(toggleBtn);
            toggleBtn.addEventListener('dblclick', e => { e.stopPropagation(); e.preventDefault(); });

            const isHidden = node.data.isHidden || false;
            toggleBtn.innerHTML = isHidden ? '❌' : '👁️';
            title.classList.toggle('hidden-node-title', isHidden);
        };

        const _initFancyTree = () => {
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
                    const span = node.span;
                    if (!span) return;
                    const title = span.querySelector('.fancytree-title');
                    if (!title) return;

                    const emoji = NODE_ICONS[node.type];
                    title.textContent = emoji ? `${emoji} ${node.title}` : node.title;

                    let btnC = span.querySelector('.fancytree-custom-buttons');
                    if (!btnC) {
                        btnC = document.createElement('div');
                        btnC.className = 'fancytree-custom-buttons';
                        title.after(btnC);
                    } else {
                        btnC.innerHTML = '';
                    }

                    const toggleBtn = document.createElement('button');
                    toggleBtn.className = 'toggle-btn';
                    btnC.appendChild(toggleBtn);
                    toggleBtn.addEventListener('dblclick', e => { e.stopPropagation(); e.preventDefault(); });

                    const isHidden = node.data.isHidden || false;
                    toggleBtn.innerHTML = isHidden ? '❌' : '👁️';
                    title.classList.toggle('hidden-node-title', isHidden);
                },

                dnd: {
                    autoExpandMS: 400,
                    focusOnClick: true,
                    preventVoidMoves: true,
                    preventRecursiveMoves: true,
                    dragStart: (node) => { node.tree.$container[0].classList.add('fancytree-grabbing'); return true; },
                    dragStop: (node) => { node.tree.$container[0].classList.remove('fancytree-grabbing'); return true; },
                    dragEnter: () => true,
                    dragDrop: (node, data) => data.otherNode.moveTo(node, data.hitMode)
                },
                activate: function (event, data) { /* existing code */ },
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
                // Fancytree's DnD already moved the node for you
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

                // 3) update this node's own look + flag
                if (node.span) {
                    node.span.querySelector('.fancytree-title')?.classList.toggle('hidden-node-title', isHidden);
                    const tb = node.span.querySelector('.toggle-btn');
                    if (tb) tb.innerHTML = icon;
                }
                node.data.isHidden = isHidden;

                // 4) propagate to its children
                node.visit(childNode => {
                    if (childNode.span) {
                        childNode.span.querySelector('.fancytree-title')?.classList.toggle('hidden-node-title', isHidden);
                        const tb = childNode.span.querySelector('.toggle-btn');
                        if (tb) tb.innerHTML = icon;
                    }
                    childNode.data.isHidden = isHidden;
                });

                // 5) propagate to all other nodes sharing the same key
                const tree = $("#sceneGraphTree").fancytree("getTree");
                tree.visit(otherNode => {
                    if (otherNode !== node && otherNode.key === node.key) {
                        if (otherNode.span) {
                            otherNode.span.querySelector('.fancytree-title')?.classList.toggle('hidden-node-title', isHidden);
                            const tb = otherNode.span.querySelector('.toggle-btn');
                            if (tb) tb.innerHTML = icon;
                        }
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
            // Its menu beside MetaCube's other elements (inside PRISM: its root)
            mcRoot().appendChild($("#sceneGraphTree").contextmenu("getMenu")[0]);
        };
        // Run FancyTree init (DOM should be ready since modules are deferred)
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', _initFancyTree);
        } else {
            _initFancyTree();
        }



        this._dialog.widget.style.zIndex = '9500';
        // FancyTree dialog replaced by PRISM OutlinerPanel — don't open
        // this._dialog.open();
        this.updateCanvasSize();
    }


    _addTitlebarButtons() {
        const tb = this._dialog.titlebar;
        let pane = tb.querySelector('.ui-dialog-titlebar-buttonpane');
        if (!pane) {
            pane = document.createElement('div');
            pane.className = 'ui-dialog-titlebar-buttonpane';
            tb.appendChild(pane);
        } else {
            pane.innerHTML = '';
        }
        const mkBtn = (title, iconCls, handler) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ui-button ui-corner-all ui-widget ui-button-icon-only ui-dialog-titlebar-close';
            btn.setAttribute('role', 'button');
            btn.title = title;
            btn.innerHTML = `<span class="ui-button-icon ui-icon ${iconCls}"></span><span class="ui-button-icon-space"></span>`;
            btn.style.cssText = 'margin:0 .1em;position:relative;float:none;';
            btn.addEventListener('click', handler);
            return btn;
        };
        pane.appendChild(mkBtn('Minimize', 'ui-icon-minusthick', () => this.minimizeDialog()));
        pane.appendChild(mkBtn('Maximize', 'ui-icon-extlink', () => this.maximizeDialog()));
        pane.appendChild(mkBtn('Close', 'ui-icon-closethick', () => this._dialog.close()));
    }

    onDragStart(event, ui) {
        const w = this._dialog.widget;
        w.classList.remove('docked');
        Object.assign(w.style, {
            left: ui.position.left + 'px',
            top: ui.position.top + 'px',
            position: 'absolute',
            width: 'auto',
            height: 'auto'
        });
        this._dockIndicator.style.display = 'none';
        this._undockIndicator.style.display = 'none';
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
            this._dialog.setWidth(window.innerWidth);
            this._dialog.setHeight(window.innerHeight);
            this._dialog.setPosition(0, 0);
        }
        this.updateCanvasSize();
    }

    checkDock(ui) {
        const tolerance = 50;
        const winW = window.innerWidth;
        const winH = window.innerHeight;
        const left = ui.offset.left;
        const top = ui.offset.top;
        const right = left + this._dialog.outerWidth();
        const bottom = top + this._dialog.outerHeight();

        this._dockIndicator.style.display = 'none';
        this._undockIndicator.style.display = 'none';

        let edge = null;
        const menuH = document.querySelector('.prism-menubar')?.offsetHeight || 28;
        const ind = this._dockIndicator;

        if (left <= tolerance) {
            edge = 'left';
            Object.assign(ind.style, { left: '0', top: '0', width: (winW / 12) + 'px', height: winH + 'px', display: '' });
        } else if (right >= winW - tolerance) {
            edge = 'right';
            const dw = winW / 12;
            Object.assign(ind.style, { left: (winW - dw) + 'px', top: '0', width: dw + 'px', height: winH + 'px', display: '' });
        } else if (top <= tolerance + menuH) {
            edge = 'top';
            Object.assign(ind.style, { left: '0', top: menuH + 'px', width: winW + 'px', height: (winH / 6) + 'px', display: '' });
        } else if (bottom >= winH - tolerance) {
            edge = 'bottom';
            Object.assign(ind.style, { left: '0', top: (winH * 3 / 4) + 'px', width: winW + 'px', height: (winH / 6) + 'px', display: '' });
        } else if (left >= winW * 0.25 && right <= winW * 0.75 && top >= winH * 0.25 && bottom <= winH * 0.75) {
            edge = 'center';
            this._undockIndicator.style.display = '';
        }

        this._dialog.data('dockEdge', edge);
    }

    applyDock(ui) {
        this.dockEdge = this._dialog.data('dockEdge');
        this._dockIndicator.style.display = 'none';
        this._undockIndicator.style.display = 'none';
        const w = this._dialog.widget;

        if (this.dockEdge === 'center' || !this.dockEdge) {
            this.isDocked = false;
            w.classList.remove('docked');
            this.dockEdge = null;
        } else {
            const winW = window.innerWidth;
            const winH = window.innerHeight;
            let dw, dh, left, top;

            this.previousSize = { width: this._dialog.getWidth(), height: this._dialog.getHeight() };
            this.previousPosition = this._dialog.getOffset();

            const menuH = document.querySelector('.prism-menubar')?.offsetHeight || 28;

            if (this.dockEdge === 'left') {
                left = 0; top = menuH; dw = winW / 12; dh = winH - menuH;
            } else if (this.dockEdge === 'right') {
                dw = winW / 12; dh = winH - menuH; left = winW - dw; top = menuH;
            } else if (this.dockEdge === 'top') {
                left = 0; top = menuH; dw = winW; dh = winH / 4;
            } else if (this.dockEdge === 'bottom') {
                left = 0; top = winH * 3 / 4; dw = winW; dh = winH / 4;
            }

            this._dialog.setWidth(dw);
            this._dialog.setHeight(dh);
            this._dialog.setPosition(left, top);
            this.isDocked = true;
            w.classList.add('docked');
        }
    }

    minimizeDialog() {
        const w = this._dialog.widget;
        const titlebar = this._dialog.titlebar;
        if (this.isMinimized) {
            this._dialog.contentArea.style.display = '';
            this._dialog.setHeight(this.previousSize.height);
            w.classList.remove('minimized');
            this.isMinimized = false;
        } else {
            if (!this.isMaximized) {
                this.previousSize.height = this._dialog.getHeight();
                this.previousPosition = this._dialog.getPosition();
            }
            this._dialog.contentArea.style.display = 'none';
            this._dialog.setHeight(titlebar.offsetHeight);
            w.classList.add('minimized');
            this.isMinimized = true;
        }
        this.updateCanvasSize();
    }

    maximizeDialog() {
        const w = this._dialog.widget;
        if (this.isMaximized) {
            this._dialog.setWidth(this.previousSize.width);
            this._dialog.setHeight(this.previousSize.height);
            this._dialog.setPosition(this.previousPosition.left, this.previousPosition.top);
            this.isMaximized = false;
            w.classList.remove('maximized');
        } else {
            if (!this.isMinimized) {
                this.previousSize.width = this._dialog.getWidth();
                this.previousSize.height = this._dialog.getHeight();
                this.previousPosition = this._dialog.getOffset();
            }
            this._dialog.setWidth(window.innerWidth);
            this._dialog.setHeight(window.innerHeight);
            this._dialog.setPosition(0, 0);
            this.isMaximized = true;
            w.classList.add('maximized');
        }
        this.updateCanvasSize();
    }

    updateCanvasSize() {
        const winW = window.innerWidth;
        const winH = window.innerHeight;
        const dlgW = this._dialog ? this._dialog.outerWidth() : 0;
        const dlgH = this._dialog ? this._dialog.outerHeight() : 0;

        let canvasWidth = winW;
        let canvasHeight = winH;
        let canvasLeft = 0;
        let canvasTop = 0;

        const menuH = document.querySelector('.prism-menubar')?.offsetHeight || 28;

        if (this.isMinimized) {
            canvasWidth = winW;
            canvasLeft = 0;
            canvasTop = menuH;
        } else if (this.isDocked) {
            if (this.dockEdge === 'left') {
                canvasWidth = winW - dlgW;
                canvasLeft = dlgW;
                canvasTop = menuH;
            } else if (this.dockEdge === 'right') {
                canvasWidth = winW - dlgW;
                canvasLeft = 0;
                canvasTop = menuH;
            } else if (this.dockEdge === 'top') {
                canvasHeight = winH - dlgH - menuH;
                canvasTop = dlgH + menuH;
            } else if (this.dockEdge === 'bottom') {
                canvasHeight = winH - dlgH;
                canvasTop = 0;
            }
        } else {
            canvasTop = menuH;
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