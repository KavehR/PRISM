/*
1) Pathway‑ordering modes

These live in collectPathways() and determine the Y‑axis position of each pathway(and hence all its reactions):
Mode	Definition	Tie‑breaker / Notes
pathway:	Alphabetical A→Z on the pathway name string.Simple, human‑readable browse order.
occurrence:	Rank pathways by how many distinct reactions they contain(largest first). “Busiest” pathways at the top.If two have the same size, their relative order is the same as the original array order(stable sort).
reaction:	For each pathway, find the lexically smallest reaction ID(e.g.R00010 < R00020), then sort those reaction IDs A→Z and order pathways by that.Ignores all other reactions; can be arbitrary if your “smallest” enzyme isn’t meaningful.
topEnzyme:	For each pathway, pick the reaction ID that appears most frequently in your samples, tie‑break lexically; sort pathways by that enzyme A→Z.Highlights the dominant enzyme in each pathway, then orders pathways by those “headline” enzymes.
medianReaction:	For each pathway, take its median reaction ID(middle element after sorting all distinct IDs); sort pathways by that median A→Z.Gives a “mid‑point” enzyme per pathway—often different from the smallest or most frequent—so you get a fresh ordering.

2) Reaction‑ordering modes

These live in collectAllReactions() and determine the X–Z grid layout of your reactions(and indirectly their instanced‑mesh geometry):
Mode	Definition	Tie‑breaker / Notes
reaction:	Alphabetical A→Z on the reaction ID string itself(e.g.R00010 < R00020).Simple lex sort—useful if you want to scan your reactions list.
occurrence:	Rank reactions by their total count in all samples(descending).More frequently observed reactions get lower X indices(left).Ties are broken lexically by reaction ID.
pathway:	Group by pathway—first sort pathways A→Z, then walk each pathway in order and emit each reaction(skipping duplicates).Gives you a reaction‑by‑pathway layout: reactions appear in blocks by pathway.
primaryPathway:	For each reaction, find the pathway it appears in most frequently(its “home” pathway); sort reactions by those home‑pathway names A→Z.If a reaction is equally frequent in multiple pathways, we pick the lexically first pathway as its home.
medianPathway:	For each reaction, collect all its pathways(distinct), sort those A→Z, pick the median pathway; then sort reactions by that median pathway A→Z.Places reactions under the “middle” of their pathway distribution—useful to see those with broad pathway spans arranged by center of gravity.
*/

import * as THREE from 'three';

import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';

// Add to your imports section
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { MaskPass, ClearMaskPass } from 'three/addons/postprocessing/MaskPass.js';

import * as bioModels from './MGS.2.js';
import * as MC_UI from './MGS.2.GUI.js';
import * as UI from './ui.js';
import { MC, mcRoot } from './MGS.2.state.js';
import { sampleClicked } from './mc-geo-markers.js';
import { mcInteraction } from './mc-interaction.js';
import { rowKeys } from './index.js';
import { reportHover } from './mc-raw-hover.js';
import { eventBus } from '../../src/utils/EventBus.js';
import { RenderPanel, RenderPanelManager } from './mc-render-panel.js';

export let mainScene, labelsScene, pathwaysScene;
export let renderer, labelRenderer, camera, orbitControls, raycaster, mouse;
export let metadagPanel = null;

export const gridRes = 100;

let pathwayHighlight;

let depthWrite = true;

MC.functions.rebuildGeometry = rebuildGeometry;

// Returns true if THIS pathway must stay open because of selection state.
function _isPathwayOpenBySelection(pathwayUUID) {
    if (!pathwayUUID) return false;
    try {
        const pathwaySelected = !!MC.selection._isPathwaySelected(pathwayUUID);
        const hasRxSelected = !!MC.selection._hasAnyReactionSelectedInPathway(pathwayUUID);
        return (pathwaySelected || hasRxSelected);
    } catch (e) {
        console.warn('[hover] _isPathwayOpenBySelection error:', e);
        return false;
    }
}



function _closePreviousHoverIfAny() {
    const h = MC.hover._hoverCtx;
    if (!h || !h.pathwayUUID) return;
    // Clear hover state only — no accordion on hover
    MC.hover._hoverCtx.type = null;
    MC.hover._hoverCtx.pathwayUUID = null;
    MC.hover._hoverCtx.reactionId = null;
}


// Record hover context (no accordion — accordion only on select).
function _openNewHover(type, pathwayUUID, reactionId) {
    MC.hover._hoverCtx.type = type || null;
    MC.hover._hoverCtx.pathwayUUID = pathwayUUID || null;
    MC.hover._hoverCtx.reactionId = reactionId || null;
}


// Pathway hover and selection (Kaveh 2026-11-02): hovering lights the first pathway the mouse ray
// crosses, cube or not (or a pathway or reaction row hovered in PRISM's Outliner) — a red ring on
// its plane, its reactions in every sample. While anything is hovered or selected, the rest is at
// 10% of its opacity without its white rim, and the view's bloom is off; a selection keeps its own
// highlight. The cubes' and planes' shaders do it (instancedHover on each cube and plane, uniforms
// shared by every material), so the opacities selections animate stay as they are. A click selects
// (Shift adds, Alt removes): a cube its reaction, a plane its pathway; a plain click on empty space
// unselects everything, unless the camera moved for 200 ms during the press.
const _pathwayHover = {
    indices: [],
    reaction: null, // a reaction row hovered in the Outliner: that reaction's cubes, wherever it is
    outliner: null, // the Outliner's hovered row ({ type, pathwayIndex, reactionId }): its tooltip in the view
    key: null,
    stackSig: null, // the cube meshes instancedStack was counted for
    suspended: false, // while orbiting: no look, the pathway under the mouse kept for the click
    applied: new WeakSet(), // the instancedHover attributes written for the current hover
    rings: [],
    uniforms: {
        others: { value: 1 }, // the others' opacity factor: 0.1 while hovering without a selection
        planeLit: { value: 0.1 }, // a hovered plane's opacity at least (its usual one)
        highlight: { value: 0 }, // 1 while anything is hovered or selected: the others lose their rim
        selection: { value: 0 }, // 1 while something is selected
        rxOpacity: { value: 1 }, // the Reactions opacity: what a selection lights its cubes to
        dimReactions: { value: 0.03 }, // a dimmed reaction's spot: 3% of the Reactions opacity (Kaveh 2026-11-02)
    },
};
const _hoverRingMatrix = new THREE.Matrix4();
const _hoverRingPos = new THREE.Vector3();
const _hoverRingQuat = new THREE.Quaternion();
const _hoverRingScale = new THREE.Vector3();
const _bloomStrengths = new WeakMap(); // each bloom pass's own strength, while highlighting turns it off

/** The first pathway (its plane's index) the mouse ray crosses: [index], or []. */
function _pathwaysUnderMouse() {
    const planes = MC.scene.allPathwaysMesh;
    const hit = planes ? raycaster.intersectObject(planes, false)[0] : null;
    return hit ? [hit.instanceId] : [];
}

/** The k-th hover ring, red and still: the selection rings' shape, made once per scene. */
function _pathwayHoverRing(k) {
    let ring = _pathwayHover.rings[k];
    if (!ring || ring.parent !== mainScene) {
        ring = new Line2(pathwayHighlight.geometry, pathwayHighlight.material.clone());
        ring.material.opacity = 1;
        ring.renderOrder = 999;
        ring.frustumCulled = false;
        mainScene.add(ring);
        _pathwayHover.rings[k] = ring;
    }
    return ring;
}

const _esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/**
 * Hover these pathways ([]: none) — with reaction, only that reaction's cubes on them; tooltip:
 * the pathway's name by the mouse (in the view, over no cube or link).
 */
function _setPathwayHover(indices, { tooltip = false, reaction = null, outliner = null } = {}) {
    indices = indices.filter((i) => MC.data.pathwayModels?.[i]);
    _pathwayHover.outliner = indices.length ? outliner : null;
    const key = `${indices.join(',')}|${reaction || ''}`;
    if (key !== _pathwayHover.key || _pathwayHover.suspended) {
        _pathwayHover.key = key;
        _pathwayHover.indices = indices;
        _pathwayHover.reaction = reaction;
        _pathwayHover.suspended = false;
        _pathwayHover.applied = new WeakSet();
    }
    if (indices.length && tooltip) _tooltip.show(_esc(MC.data.pathwayModels[indices[0]].name), '', null, _lastMouseEvt);
}

/** Orbit start (each press): the hover's look goes; the pathways under the mouse stay for the click. */
function _suspendPathwayHover() {
    if (_pathwayHover.suspended) return;
    _pathwayHover.suspended = true;
    _pathwayHover.applied = new WeakSet();
}

/** Each frame: the hovered pathway's flags on cubes and planes, the rest at 10%, the rims, the bloom, its ring. */
function _followPathwayHover() {
    const shown = _pathwayHover.suspended ? [] : _pathwayHover.indices;
    const hovered = new Set(shown);
    const reaction = shown.length ? _pathwayHover.reaction : null;
    const meshes = [];
    MC.scene.allReactionsInstancesMeshes?.children.forEach((grp) =>
        grp.children.forEach((im) => {
            if (im.userData?.basePositions) meshes.push(im);
        })
    );

    // How many cubes share each one's spot (the samples' cubes of a reaction on a pathway coincide):
    // the shader spreads a dimmed spot's 10% over them and their two faces
    const sig = meshes.map((im) => im.uuid).join();
    if (sig !== _pathwayHover.stackSig) {
        _pathwayHover.stackSig = sig;
        const spot = (im, i) => `${Math.round(im.userData.basePositions[i].y)}|${im.userData.rxIdList?.[i]}`;
        const counts = new Map();
        meshes.forEach((im) => im.userData.basePositions.forEach((_, i) => counts.set(spot(im, i), (counts.get(spot(im, i)) || 0) + 1)));
        meshes.forEach((im) => {
            const attr = im.geometry.getAttribute('instancedStack');
            if (!attr) return;
            for (let i = 0; i < attr.count; i++) attr.array[i] = counts.get(spot(im, i)) || 1;
            attr.needsUpdate = true;
        });
    }

    const flag = (attr, isHovered) => {
        if (!attr || _pathwayHover.applied.has(attr)) return;
        for (let i = 0; i < attr.count; i++) attr.array[i] = isHovered(i) ? 1 : 0;
        attr.needsUpdate = true;
        _pathwayHover.applied.add(attr);
    };
    // A hovered pathway's cubes; a hovered reaction's cubes on every pathway it is on
    meshes.forEach((im) => {
        const base = im.userData.basePositions;
        const ids = im.userData.rxIdList;
        flag(im.geometry.getAttribute('instancedHover'), (i) =>
            reaction ? ids?.[i] === reaction : hovered.has(Math.round(base[i].y)));
    });
    // Their links (two vertices per link): a hovered pathway's reactions', a hovered reaction's
    const onHovered = shown.map((i) => MC.data.pathwayToReactionsMap?.[MC.data.pathwayModels?.[i]?.name]).filter(Boolean);
    MC.scene.allReactionsLines?.children.forEach((lines) => {
        const ids = lines.userData?.rxIdList;
        if (!ids) return;
        flag(lines.geometry.getAttribute('hover'), (v) => {
            const rx = ids[v >> 1];
            return reaction ? rx === reaction : onHovered.some((set) => set.has(rx));
        });
    });
    const planes = MC.scene.allPathwaysMesh;
    if (planes) flag(planes.geometry.getAttribute('instancedHover'), (i) => hovered.has(i));

    // The rest at 10%: with a selection, what it dims is at its 10% already and what it lights stays lit;
    // while anything is hovered or selected, the others lose their white rim and the bloom is off
    const hasSelection = (MC.selection._selectionIndex?.size || 0) > 0;
    const u = _pathwayHover.uniforms;
    u.others.value = hovered.size && !hasSelection ? 0.1 : 1;
    u.planeLit.value = 0.1 * (MC_UI.settingsGUIParameters.pathways_opacity ?? 1);
    u.highlight.value = hovered.size || hasSelection ? 1 : 0;
    u.selection.value = hasSelection ? 1 : 0;
    u.rxOpacity.value = MC_UI.settingsGUIParameters.reactions_opacity ?? 1;
    if (bloomPass) {
        if (!_bloomStrengths.has(bloomPass)) _bloomStrengths.set(bloomPass, bloomPass.strength);
        bloomPass.strength = u.highlight.value ? 0 : _bloomStrengths.get(bloomPass);
    }

    // A ring on each hovered plane, following the scale sliders and the accordion
    shown.forEach((idx, k) => {
        if (!planes || idx >= planes.count) return;
        planes.getMatrixAt(idx, _hoverRingMatrix);
        _hoverRingMatrix.decompose(_hoverRingPos, _hoverRingQuat, _hoverRingScale);
        const { width, height } = planes.geometry.parameters;
        const ring = _pathwayHoverRing(k);
        ring.position.copy(_hoverRingPos);
        ring.scale.set(width * _hoverRingScale.x + 10, 1, height * _hoverRingScale.y + 10);
        ring.visible = true;
    });
    for (let k = shown.length; k < _pathwayHover.rings.length; k++) {
        if (_pathwayHover.rings[k]) _pathwayHover.rings[k].visible = false;
    }

    // A row hovered in the Outliner: its tooltip in the view, as when hovered there
    if (_pathwayHover.outliner && shown.length) _outlinerTooltip(_pathwayHover.outliner, planes, meshes);
}

/** A click's mode: Shift adds, Alt removes, else it replaces the selection. */
const _clickMode = (evt) => (evt?.shiftKey ? 'add' : evt?.altKey ? 'remove' : 'replace');

/** The hidden tree's nodes for selection keys: a pathway's id, a reaction's pathway|sample|reaction. */
const _nodesByKeys = (tree, keys) => keys.map((k) => k && tree.getNodeByKey(k)).filter(Boolean);

/** Select these tree nodes: 'replace' (only them), 'add' or 'remove'. */
function _applySelection(tree, nodes, mode) {
    if (!nodes.length) return;
    // The selection shown again next frame, even unchanged: the MetaSON view's lock follows each click
    _selectionNoticeKey = null;
    if (mode === 'remove') {
        nodes.forEach((n) => n.setSelected(false));
        return;
    }
    if (mode === 'replace') _unselectAll(tree);
    nodes.forEach((n) => n.setSelected(true));
}

/** A pathway or reaction row clicked in PRISM's Outliner (mode: Shift adds, Alt removes). */
export function selectFromOutliner(key, mode = 'replace') {
    const tree = $("#sceneGraphTree").fancytree("getTree");
    if (tree) _applySelection(tree, _nodesByKeys(tree, [key]), mode);
}

/** A pathway or reaction row hovered in PRISM's Outliner (entering) or left: the view highlights it. */
export function hoverFromOutliner(key, type, entering) {
    if (!entering) {
        _setPathwayHover([]);
        _tooltip.hide();
        return;
    }
    const [pathwayId, , reactionId] = String(key).split('|');
    const index = MC.scene.pathwaysMeshesMap?.[pathwayId];
    if (!Number.isInteger(index)) return;
    const reaction = type === 'reaction' ? reactionId : null;
    _setPathwayHover([index], { reaction, outliner: { type, pathwayIndex: index, reactionId: reaction, anchor: null } });
}

/** The Outliner's hovered row: the tooltip the view shows for it, by its pathway's plane or its reaction's cube. */
const _anchorMatrix = new THREE.Matrix4();
const _anchorPos = new THREE.Vector3();
function _outlinerTooltip(row, planes, meshes) {
    const canvas = renderer?.domElement;
    if (!canvas || !planes || metadagPanel?.showing === false) return;
    if (row.type === 'reaction') {
        // Its cube on the row's pathway, found once per set of cube meshes
        if (!row.anchor || !meshes.includes(row.anchor.mesh)) {
            row.anchor = null;
            for (const im of meshes) {
                const base = im.userData.basePositions;
                const i = im.userData.rxIdList?.findIndex((rx, j) => rx === row.reactionId && Math.round(base[j].y) === row.pathwayIndex);
                if (i >= 0) {
                    row.anchor = { mesh: im, i };
                    break;
                }
            }
        }
        if (!row.anchor) return;
        row.anchor.mesh.getMatrixAt(row.anchor.i, _anchorMatrix);
        _anchorMatrix.premultiply(row.anchor.mesh.matrixWorld);
    } else {
        planes.getMatrixAt(row.pathwayIndex, _anchorMatrix);
        _anchorMatrix.premultiply(planes.matrixWorld);
    }
    _anchorPos.setFromMatrixPosition(_anchorMatrix).project(camera);
    const r = canvas.getBoundingClientRect();
    const within = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
    const at = {
        clientX: within(r.left + ((_anchorPos.x + 1) / 2) * r.width, r.left, r.right - 24),
        clientY: within(r.top + ((1 - _anchorPos.y) / 2) * r.height, r.top, r.bottom - 24),
    };
    const name = _esc(MC.data.pathwayModels[row.pathwayIndex]?.name || '');
    if (row.type === 'reaction') _tooltip.show(_esc(row.reactionId), name, null, at);
    else _tooltip.show(name, '', null, at);
}

/** A click on empty space: unselect everything, the tree's nodes, then what PRISM's Outliner selected. */
function _unselectAll(tree) {
    tree.getSelectedNodes(true).forEach((n) => n.setSelected(false));
    for (const s of [...(MC.selection.selection || [])]) {
        if (s.type === 'pathway') selectElement(s.pathwayUUID, 'pathway', null, false);
        else if (s.type === 'reaction') selectElement(`${s.pathwayUUID}||${s.reactionId}`, 'reaction', null, false);
    }
}
// The MetaSON view's empty click unselects the MetaCube view's selection too (MGS.2.GUI.js)
MC._unselectAll = () => {
    const tree = $("#sceneGraphTree").fancytree("getTree");
    if (tree) _unselectAll(tree);
};

// The camera's movement during the current left press on the MetaDAG view
const _press = { down: false, firstMove: 0, lastMove: 0 };
const _cameraMovedDuringPress = () => _press.lastMove - _press.firstMove >= 200;

// What is selected, bottom left of the MetaDAG view: each selected pathway, each reaction selected apart
let _selectionNotice = null;
let _selectionNoticeKey = null;
function _updateSelectionNotice() {
    const keys = [...(MC.selection._selectionIndex?.keys() || [])];
    const key = keys.join(',');
    if (key === _selectionNoticeKey && _selectionNotice?.isConnected) return;
    const host = metadagPanel?._contentEl;
    if (!host) return;
    _selectionNoticeKey = key;
    // The MetaSON view locked on it, or unlocked once it is empty (MGS.2.GUI.js)
    MC._sonFollowSelection?.(keys);
    if (!_selectionNotice?.isConnected) {
        _selectionNotice = document.createElement('div');
        _selectionNotice.className = 'mc-selection-notice';
        Object.assign(_selectionNotice.style, {
            position: 'absolute', left: '8px', bottom: '8px', maxWidth: '60%', padding: '6px 9px',
            background: 'rgba(10, 14, 24, 0.85)', border: '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '4px', color: '#dde', font: "11px/1.4 'Play', sans-serif", pointerEvents: 'none', zIndex: 5,
        });
        host.appendChild(_selectionNotice);
    }
    const nameOf = (id) => MC.data.pathwayModels?.find((m) => m.id === id)?.name || id;
    const pathways = keys.filter((k) => k.startsWith('pathway|')).map((k) => k.slice('pathway|'.length));
    const whole = new Set(pathways);
    const lines = pathways.map((id) => `${_esc(nameOf(id))} — ${MC.data.pathwayToReactionsMap?.[nameOf(id)]?.size ?? 0} reactions`);
    const lone = new Map(); // a reaction selected apart → the pathways it is on
    for (const k of keys) {
        const [type, pathwayId, reactionId] = k.split('|');
        if (type !== 'reaction' || whole.has(pathwayId)) continue;
        if (!lone.has(reactionId)) lone.set(reactionId, []);
        lone.get(reactionId).push(_esc(nameOf(pathwayId)));
    }
    for (const [reactionId, on] of lone) lines.push(`${_esc(reactionId)} — ${on.join(', ')}`);
    _selectionNotice.style.display = lines.length ? '' : 'none';
    const more = lines.length > 12 ? `<div>… and ${lines.length - 12} more</div>` : '';
    _selectionNotice.innerHTML = `<b>Selected (${lines.length})</b>` + lines.slice(0, 12).map((l) => `<div>${l}</div>`).join('') + more;
}

// The MetaCube view's header: where its samples come from (Kaveh 2026-11-02) — a KEGG genome's
// rows (the Venn examples, MetaCube > Create > Organism) carry their organism, a MetaDAG import's not
let _viewTitle = null;
function _updateViewTitle() {
    const sources = [];
    for (const parent of MC.data.currentProject?.children || []) {
        for (const sample of parent.children || []) {
            const source = sample.organism ? 'KEGG' : 'MetaDAG';
            if (!sources.includes(source)) sources.push(source);
        }
    }
    const title = sources.length ? `MetaCube view - sample source: ${sources.join(', ')}` : 'MetaCube view';
    if (title === _viewTitle || !metadagPanel?.setTitle) return;
    _viewTitle = title;
    metadagPanel.setTitle(title);
}

// Shift (add) and Alt (remove): over the MetaDAG view, the pointer with a + or a −
const _cursorSvg = (sign) => {
    const badge = sign === '+' ? 'M15 18 H21 M18 15 V21' : 'M15 18 H21';
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'>` +
        `<path d='M2 2 L2 17 L6 13 L9 20 L11.5 19 L8.5 12 L14 12 Z' fill='white' stroke='black' stroke-width='1.2' stroke-linejoin='round'/>` +
        `<circle cx='18' cy='18' r='5.5' fill='${sign === '+' ? '#2e7d32' : '#c62828'}' stroke='white' stroke-width='1.2'/>` +
        `<path d='${badge}' stroke='white' stroke-width='2' stroke-linecap='round'/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 2 2`;
};
const _MODE_CURSORS = { add: `${_cursorSvg('+')}, copy`, remove: `${_cursorSvg('-')}, default` };
function _modifierCursor(e) {
    const canvas = renderer?.domElement;
    if (!canvas) return;
    const mode = e.shiftKey ? 'add' : e.altKey ? 'remove' : null;
    canvas.style.cursor = mode ? _MODE_CURSORS[mode] : '';
    // No browser menu when Alt is released over the view
    if (e.type === 'keyup' && e.key === 'Alt' && metadagPanel?.mouseOver) e.preventDefault();
}




export const reactionGeometry = new THREE.BoxGeometry(1.0, 1.0, 1.0);
export const linkGeometry = new THREE.BoxGeometry(1.0, 1.0, 1.0);
export let pathwayGeometry = new THREE.PlaneGeometry(101, 101, 1, 1);
export const reactionMaterial = new THREE.MeshBasicMaterial({ vertexColors: false, transparent: true, opacity: 0.15, side: THREE.DoubleSide, transparent: true, depthWrite: depthWrite, wireframe: false });
export const pathwayMaterial = new THREE.MeshBasicMaterial({ wireframe: false, color: 0xaaaaff, opacity: 0.1, side: THREE.DoubleSide, transparent: true, depthWrite: false });

export const linksGeometry = new THREE.BoxGeometry(0.1, 0.1, 0.1);

export let linksMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.01, side: THREE.DoubleSide, transparent: true, depthWrite: depthWrite, wireframe: false });

export const pathwaysSet = new THREE.Group();

pathwaysSet.renderOrder = 0;

export let reactionsSet = new THREE.Group();

reactionsSet.renderOrder = 1;


export let samplesReady = false;

export const canvas = document.createElement('canvas');
canvas.id = 'renderCanvas';

// UI instance is created later in setupScenes(), after renderer & camera exist
export let ui = null;


let composer;
let bloomPass;
let renderPass;
let bloomLayer;
let materials = {};



async function loadPathwaysFromServer() {
    try {
        // Fetch the file from the plugin's data/ folder, next to this module.
        const response = await fetch(new URL('data/kegg_pathways.json', import.meta.url));

        // Check if the request was successful.
        if (!response.ok) {
            throw new Error(`HTTP error! Status: ${response.status}`);
        }

        // response.json() reads the response stream and parses it as JSON.
        const pathwayData = await response.json();

        // The data is now loaded into the 'pathwayData' variable.
        //console.log("Data loaded successfully:", pathwayData);

        // You can now access the data like any other JavaScript object.
        // For example, to get the name for pathway '01100':
        //console.log("Pathway '01100' is:", pathwayData['01100']);

        // You can return the data to use it elsewhere in your code.
        return pathwayData;

    } catch (error) {
        console.error("Could not load or parse the file:", error);
    }
}


async function loadReactionsFromServer() {
    try {
        // Fetch the file from the plugin's data/ folder, next to this module.
        const response = await fetch(new URL('data/kegg_reactions.json', import.meta.url));

        // Check if the request was successful.
        if (!response.ok) {
            throw new Error(`HTTP error! Status: ${response.status}`);
        }

        // response.json() reads the response stream and parses it as JSON.
        const pathwayData = await response.json();

        // The data is now loaded into the 'pathwayData' variable.
        //console.log("Data loaded successfully:", pathwayData);

        // You can now access the data like any other JavaScript object.
        // For example, to get the name for pathway '01100':
        //console.log("Pathway '01100' is:", pathwayData['01100']);

        // You can return the data to use it elsewhere in your code.
        return pathwayData;

    } catch (error) {
        console.error("Could not load or parse the file:", error);
    }
}


// Update the setupPostProcessing function
export function setupPostProcessing() {
    // Create effect composer
    composer = new EffectComposer(renderer);

    // Create a combined scene that includes all your scenes
    const combinedScene = new THREE.Scene();
    combinedScene.add(pathwaysScene);
    combinedScene.add(mainScene);

    // Create render pass with the combined scene
    renderPass = new RenderPass(combinedScene, camera);
    composer.addPass(renderPass);

    // Create bloom pass with adjusted parameters
    bloomPass = new UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        0.2,  // Increased strength for better visibility
        0.2,  // Increased radius for smoother bloom
        0.3   // Lower threshold to capture more elements
    );
    composer.addPass(bloomPass);

    // Create a custom layer for bloom
    bloomLayer = new THREE.Layers();
    bloomLayer.set(1); // Use layer 1 for bloom objects

    // Store original materials for objects that will use bloom
    storeOriginalMaterials();
}

function storeOriginalMaterials() {
    materials = {}; // Reset materials storage

    // Store reaction cube materials (with null check)
    if (MC.scene.allReactionsInstancesMeshes) {
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) {
                materials[obj.uuid] = obj.material;
            }
        });
    }

    // Store line materials (with null check)
    if (MC.scene.allReactionsLines) {
        MC.scene.allReactionsLines.traverse(obj => {
            if (obj.isLineSegments) {
                materials[obj.uuid] = obj.material;
            }
        });
    }
}

function createBloomMaterial(originalMaterial) {
    // Store original material first
    if (!materials.originalMaterial) {
        materials.originalMaterial = originalMaterial;
    }

    // Create a material that will respond to bloom
    const bloomMat = originalMaterial.clone();

    // Set consistent emissive properties for both cubes and lines
    bloomMat.emissive = new THREE.Color(0xffffff);
    bloomMat.emissiveIntensity = 1.0;

    // For reaction cubes, ensure the custom glow shader works with bloom
    if (bloomMat.userData && bloomMat.userData.patchedForGlow) {
        // Modify the shader to work better with bloom
        bloomMat.onBeforeCompile = shader => {
            // The pathway hover's uniforms, shared by every sample's material
            shader.uniforms.uHoverOthers = _pathwayHover.uniforms.others;
            shader.uniforms.uHighlight = _pathwayHover.uniforms.highlight;
            shader.uniforms.uSelection = _pathwayHover.uniforms.selection;
            shader.uniforms.uRxOpacity = _pathwayHover.uniforms.rxOpacity;
            shader.uniforms.uDimReactions = _pathwayHover.uniforms.dimReactions;

            // Keep your existing glow shader modifications
            shader.vertexShader = shader.vertexShader.replace(
                '#include <common>',
                /*glsl*/`
#include <common>

// Attributes for opacity and glow passed per-instance
attribute float instancedOpacity;
attribute float instancedGlowLength;
attribute float instancedGlowIntensity;
attribute float instancedHover;     // 1 on a hovered pathway's cubes (the pathway hover)
attribute float instancedStack;     // how many cubes share its spot (the samples' cubes coincide)

// Varyings to pass data from vertex to fragment shader
varying float vInstanceOpacity;
varying float vHover;
varying float vStack;
varying float vGlowLength;
varying float vGlowIntensity;
varying vec3 vViewPosition;
varying vec3 vNormal;
`
            ).replace(
                '#include <begin_vertex>',
                /*glsl*/`
#include <begin_vertex>

// Pass instance attributes to the fragment shader
vInstanceOpacity = instancedOpacity;
vGlowLength = instancedGlowLength;
vGlowIntensity = instancedGlowIntensity;
vHover = instancedHover;
vStack = instancedStack;

// Calculate vectors needed for glow calculation in world space
vNormal = normalize( normalMatrix * normal );
vViewPosition = - (modelViewMatrix * vec4( transformed, 1.0 )).xyz;
`
            );

            // Enhance the fragment shader for better bloom response
            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <common>',
                /*glsl*/`
#include <common>

// Data received from the vertex shader
varying float vInstanceOpacity;
varying float vGlowLength;
varying float vGlowIntensity;
varying vec3 vViewPosition;
varying vec3 vNormal;
varying float vHover;
uniform float uHoverOthers;   // the other reactions' opacity factor while pathways are hovered (0.1, or 1)
uniform float uHighlight;     // 1 while anything is hovered or selected
uniform float uSelection;     // 1 while something is selected
uniform float uRxOpacity;     // the Reactions opacity: what a selection lights its cubes to
uniform float uDimReactions;  // a dimmed reaction's spot: its share of the Reactions opacity (0.03)
varying float vStack;
`
            ).replace(
                '#include <dithering_fragment>',
                /*glsl*/`
// ===== START: CUSTOM GLOW SHADER PATCH =====

// Determine the viewing angle using the dot product of the normal and view direction.
vec3 viewDirection = normalize(vViewPosition);
vec3 normal = normalize(vNormal);
float fresnelTerm = 1.0 - dot(viewDirection, normal); // 0 at center, 1 at edge

// Control the glow's sharpness with 'vGlowLength' as a power exponent.
// Higher values create a tighter, more defined glow along the silhouette.
float glowFactor = pow(fresnelTerm, vGlowLength);

// Apply the overall brightness of the glow.
glowFactor *= vGlowIntensity;

// Create a white glow and add it to the object's standard lighting color.
vec3 whiteGlow = vec3(1.0, 1.0, 1.0) * glowFactor;
vec3 finalColor = outgoingLight + whiteGlow/2.0; // Use additive blending for better bloom

// Apply the final color along with the per-instance opacity; the hovered pathway's reactions at
// the Reactions opacity, the others at uHoverOthers of theirs. While anything is hovered or
// selected, a cube neither hovered nor lit by the selection loses its white rim.
float alpha = diffuseColor.a * vInstanceOpacity;
if (vHover > 0.5) alpha = diffuseColor.a;
else alpha *= uHoverOthers;
bool concerned = vHover > 0.5 || (uSelection > 0.5 && vInstanceOpacity > 0.5 * uRxOpacity);
// A dimmed cube's opacity per face, so that its spot (vStack coinciding cubes, two faces each) shows
// uDimReactions of the Reactions opacity, whether a hover or a selection dims it
if (uHighlight > 0.5 && !concerned) alpha = 1.0 - pow(1.0 - uDimReactions * diffuseColor.a, 1.0 / (2.0 * max(vStack, 1.0)));
gl_FragColor = vec4( (uHighlight > 0.5 && !concerned) ? outgoingLight : finalColor, alpha );

// This entire block replaces the default dithering fragment.

// ===== END: CUSTOM GLOW SHADER PATCH =====
`
            );
        };
    }

    return bloomMat;
}


/**
 * Creates a THREE.Shape for a 2D rounded rectangle.
 * @param {number} x - The x-coordinate of the top-left corner.
 * @param {number} y - The y-coordinate of the top-left corner.
 * @param {number} width - The width of the rectangle.
 * @param {number} height - The height of the rectangle.
 * @param {number} radius - The radius of the corners.
 * @returns {THREE.Shape} A new shape object.
 */
function createRoundedRectShape(x, y, width, height, radius) {
    const shape = new THREE.Shape();
    shape.moveTo(x, y + radius);
    shape.lineTo(x, y + height - radius);
    shape.quadraticCurveTo(x, y + height, x + radius, y + height);
    shape.lineTo(x + width - radius, y + height);
    shape.quadraticCurveTo(x + width, y + height, x + width, y + height - radius);
    shape.lineTo(x + width, y + radius);
    shape.quadraticCurveTo(x + width, y, x + width - radius, y);
    shape.lineTo(x + radius, y);
    shape.quadraticCurveTo(x, y, x, y + radius);
    return shape;
}


export function clearGroup(group) {
    //console.log(group);

    // Loop as long as there are children
    while (group.children.length > 0) {
        const child = group.children[0];

        // If this child has its own children, clear them first
        if (child.children.length > 0) {
            clearGroup(child);
        }

        // If it's a Mesh, dispose its geometry and material
        if (child.isMesh) {
            // geometry
            if (child.geometry) {
                child.geometry.dispose();
            }
            // material — could be an array or single
            if (child.material) {
                const mats = Array.isArray(child.material) ? child.material : [child.material];
                mats.forEach(mat => {
                    // dispose textures
                    for (const key in mat) {
                        const prop = mat[key];
                        if (prop && prop.isTexture) {
                            prop.dispose();
                        }
                    }
                    mat.dispose();
                });
            }
        }

        // Finally remove from the parent
        group.remove(child);
    }
}

export function setupScenes() {

    // ── MetaDAG RenderPanel — wraps renderer in a dockable panel ──
    metadagPanel = new RenderPanel({
        id: 'metadag',
        title: 'MetaCube view', // with its samples' source once loaded (_updateViewTitle)
        width: 600,
        height: 450,
        labels: true,
        clearColor: 0x000000
    });
    metadagPanel.mount(mcRoot());

    // Use the panel's renderer/camera/controls as the module-level exports
    renderer = metadagPanel.renderer;
    camera = metadagPanel.camera;
    orbitControls = metadagPanel.orbitControls;
    labelRenderer = metadagPanel.labelRenderer;

    // Override panel's default render — MetaDAG has custom multi-scene rendering
    metadagPanel.render = function () {
        if (!this._visible || this._disposed || !renderer) return;
        // Render is driven by renderCube() which handles raycasting + scenes
    };

    // Override resize to also update EffectComposer + BloomPass resolution
    const _origHandleResize = metadagPanel._handleResize.bind(metadagPanel);
    metadagPanel._handleResize = function () {
        _origHandleResize();
        const w = this.renderer?.domElement?.width;
        const h = this.renderer?.domElement?.height;
        if (w > 0 && h > 0) {
            if (composer) composer.setSize(w, h);
            if (bloomPass) bloomPass.setSize(w, h);
        }
    };

    // Register with manager (for resize/lifecycle only — render driven by renderCube)
    RenderPanelManager.register(metadagPanel);
    RenderPanelManager.tile();
    MC.scene.metadagPanel = metadagPanel;
    if (window.APP) window.APP.metadagPanel = metadagPanel;

    // Orbit suppression: hide visuals during drag but preserve hover IDs for click
    metadagPanel.onOrbitStart = () => {
        _clearBreathe();
        _suspendPathwayHover();
        _tooltip.hide();
        mcInteraction.hideCrossTooltip();
        // Keep _lastRayUuid and _hoveredReaction — click handler needs them
    };
    // Clear LMB hold suppression on orbit end — orbit drag is not an accidental hold
    metadagPanel.onOrbitEnd = () => {
        MC.animation._suppressSelectUntil = 0;
        MC.animation._lmbDown = false;
        MC.animation._lmbDownAt = 0;
    };
    // The camera's movement during a left press (a click on empty space unselects everything,
    // unless the camera moved for 200 ms during that press)
    renderer.domElement.addEventListener('pointerdown', (e) => {
        if (e.button === 0) Object.assign(_press, { down: true, firstMove: 0, lastMove: 0 });
    }, true);
    window.addEventListener('pointerup', (e) => {
        if (e.button === 0) _press.down = false;
    }, true);
    orbitControls.addEventListener('change', () => {
        if (!_press.down) return;
        const t = performance.now();
        if (!_press.firstMove) _press.firstMove = t;
        _press.lastMove = t;
    });
    // Shift / Alt held: the pointer with a + or a − over the view
    window.addEventListener('keydown', _modifierCursor, true);
    window.addEventListener('keyup', _modifierCursor, true);
    window.addEventListener('blur', () => {
        if (renderer?.domElement) renderer.domElement.style.cursor = '';
    });

    const sceneContainer = metadagPanel._contentEl;

    pathwayMaterial.opacity = MC_UI.settingsGUIParameters.pathways_opacity;




    raycaster = new THREE.Raycaster();
    raycaster.params.Line.threshold = 0.5;
    mouse = new THREE.Vector2();


    // ─────────────────────────────────────────────────────────────
    // CSS2D label hover → gate raycasting
    // Place this block once, after renderers are appended to the DOM
    // ─────────────────────────────────────────────────────────────
    (function initCss2DHoverRaycastGate() {
        // Make sure the flag exists and defaults to true
        if (typeof MC.settings.raycast !== 'boolean') MC.settings.raycast = true;

        // Match your label DOMs (adjust only if your classes differ)
        const LABEL_HOVER_SELECTOR = '.reactionLabel__content, .pathwayLabel__content';

        // We use pointer events in capture phase so it works with nested elements
        document.addEventListener('pointerover', function (e) {
            const el = e.target && e.target.closest ? e.target.closest(LABEL_HOVER_SELECTOR) : null;
            if (el) {
                MC.settings.raycast = false;
            }
        }, true);

        document.addEventListener('pointerout', function (e) {
            // When leaving, ensure the new hovered element (relatedTarget) isn't still inside a label
            const toEl = e.relatedTarget && (e.relatedTarget.closest ? e.relatedTarget.closest(LABEL_HOVER_SELECTOR) : null);
            if (!toEl) {
                setTimeout(() => { MC.settings.raycast = true; }, 1000);
            }
        }, true);
    })();


    // ─────────────────────────────────────────────────────────────
    // Pointer tracking on all likely surfaces that can receive the mouse
    // ─────────────────────────────────────────────────────────────
    const _updateMouseFromEvent = (event, elem) => {
        const rect = elem.getBoundingClientRect();
        mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    };

    // Primary: WebGL canvas
    renderer.domElement.addEventListener('pointermove', (e) => _updateMouseFromEvent(e, renderer.domElement), { passive: true });

    // CSS2D overlay has pointer-events:none — labels re-enable via CSS.
    // No need to listen on the overlay; canvas + window listeners suffice.

    // Safety net: window-level (helps if something else overlays the canvas)
    window.addEventListener('pointermove', (e) => {
        // Use canvas rect for normalization (consistent NDC)
        _updateMouseFromEvent(e, renderer.domElement);
    }, { passive: true });




    // Camera and controls are owned by the RenderPanel — configure them
    camera.near = 0.5;
    camera.far = 10000;
    camera.position.set(50, 120, 200);
    camera.updateProjectionMatrix();

    // Center camera on grid (0-100 in X and Z, swapped by swapXZMatrix)
    orbitControls.target.set(50, 0, 50);
    orbitControls.update();

    const swapXZMatrix = new THREE.Matrix4();
    swapXZMatrix.set(
        0, 0, 1, 0,
        0, 1, 0, 0,
        1, 0, 0, 0,
        0, 0, 0, 1
    );

    if (!ui) {
        ui = new UI.UI(canvas, renderer, camera);
    }

    ui.initSceneGraphDialog();


    //tree.reload(MC_UI.allProjects);


    mainScene = new THREE.Scene();
    mainScene.applyMatrix4(swapXZMatrix);

    mainScene.add(reactionsSet);

    pathwaysScene = new THREE.Scene();
    pathwaysScene.applyMatrix4(swapXZMatrix);
    pathwaysScene.add(pathwaysSet);

    labelsScene = new THREE.Scene();
    labelsScene.applyMatrix4(swapXZMatrix);

    labelsScene.position.set(0, 0, 0);

    var gridColor = [0xffffff, 0xffffff, 0xffffff];

    //var gridColor = [0xff5555, 0x5555ff, 0x55ff55];

    var gridDimensions = ["X", "Z"];

    var gridMin = [new THREE.Vector3(-10.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, -10.0)];

    var gridMax = [new THREE.Vector3(10.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, 10.0)];

    var gridLines = 101;

    MC.scene.gridGroup = createGrid(gridDimensions, gridMin, gridMax, gridLines, gridColor, 1.0);

    const axesHelper = new THREE.AxesHelper(5);

    axesHelper.setColors("rgba(255,0,0,1)", "rgba(0,255,0,1)", "rgba(0,0,255,1)");

    axesHelper.position.set(0, 0, 0);

    mainScene.add(axesHelper);

    mainScene.add(MC.scene.gridGroup);

    // --- Rounded-corner 1×1 unit rect centered at origin (in XZ), to be scaled/positioned later
    // --- Rounded-corner 1×1 unit rect centered at origin (in XZ), to be scaled/positioned later
    const rrShape = createRoundedRectShape(0, 0, 1, 1, 0.1);
    const rrPoints = rrShape.getPoints(2); // 10 segments per corner
    const rrPositions = [];
    for (const p of rrPoints) {
        // Center the 1x1 geometry so scaling works from the middle
        rrPositions.push(p.x - 0.5, 0, p.y - 0.5);
    }
    const highlightGeom = new LineGeometry();
    highlightGeom.setPositions(new Float32Array(rrPositions));

    // In setupScenes(), find this block around line 300:
    // --- Rounded-corner 1×1 unit rect centered at origin (in XZ), to be scaled/positioned later
    // ... (keep the rrShape and highlightGeom logic)

    // MODIFIED: Rename original highlight to be the "primary" one
    const primaryHighlightMat = new LineMaterial({
        color: 0xff4444, // Original red color
        linewidth: 2.0,
        resolution: new THREE.Vector2(window.innerWidth, window.innerHeight),
        transparent: true,
        opacity: 1.0,
        depthTest: false,
        side: THREE.DoubleSide
    });

    // RENAME: The global variable is now more specific
    pathwayHighlight = new Line2(highlightGeom, primaryHighlightMat);
    pathwayHighlight.visible = false;
    pathwayHighlight.renderOrder = 999;
    pathwayHighlight.frustumCulled = false;
    pathwayHighlight.geometry.applyMatrix4(swapXZMatrix);
    mainScene.add(pathwayHighlight);


    // --- NEW: Create a pool of secondary (green) highlighters ---
    const secondaryHighlightMat = new LineMaterial({
        color: 0x44ff44, // New green color
        linewidth: 2.0,
        resolution: new THREE.Vector2(window.innerWidth, window.innerHeight),
        transparent: true,
        opacity: 1.0,
        depthTest: false,
        side: THREE.DoubleSide
    });

    MC.scene.secondaryHighlightsPool = new THREE.Group();
    const poolSize = 50; // Max number of simultaneous secondary highlights
    for (let i = 0; i < poolSize; i++) {
        const secondary = new Line2(highlightGeom.clone(), secondaryHighlightMat);
        secondary.visible = false;
        secondary.renderOrder = 998; // Just below primary
        secondary.frustumCulled = false;
        secondary.geometry.applyMatrix4(swapXZMatrix);
        MC.scene.secondaryHighlightsPool.add(secondary);
    }
    mainScene.add(MC.scene.secondaryHighlightsPool);

    // --- NEW: Pool of primary (red) highlighters to support additive selection+hover ---
    if (!MC.scene.primaryHighlightsPool) {
        MC.scene.primaryHighlightsPool = new THREE.Group();
        const primaryPoolSize = 16; // enough for selected + one hovered
        for (let i = 0; i < primaryPoolSize; i++) {
            // Reuse highlight geometry; clone material so per-mesh props don't clash
            const prim = new Line2(highlightGeom.clone(), primaryHighlightMat.clone());
            prim.visible = false;
            prim.renderOrder = 999;
            prim.frustumCulled = false;
            prim.geometry.applyMatrix4(swapXZMatrix);
            prim.userData = prim.userData || {};
            prim.userData.targetIdx = -1; // pathway index this ring follows
            MC.scene.primaryHighlightsPool.add(prim);
        }
        mainScene.add(MC.scene.primaryHighlightsPool);
    }


    // --- END NEW ---

    // ── KEGG OutlinerPanel event wiring ──────────────────────────────
    // Visibility toggle: hide/show entire KEGG categories or pathways
    eventBus.on('kegg:visibility:changed', ({ categoryId, pathwayId, visible }) => {
        const kr = MC.scene.keggRenderer;
        if (!kr) return;
        if (pathwayId) {
            kr.setPathwayVisible(pathwayId, visible);
        } else if (categoryId) {
            kr.setCategoryVisible(categoryId, visible);
        }
    });

    // A network row clicked in the Outliner: the MetaSON view locked on it, hovered: lit there
    // (Kaveh 2026-11-02; MGS.2.GUI.js _sonLock, _sonHover)
    eventBus.on('kegg:node:selected', ({ keggId, keggType, categoryId }) => {
        MC._sonLock?.({ kind: keggType, id: keggId, categoryId, from: 'outliner' });
    });
    eventBus.on('kegg:node:hover', (row) => MC._sonHover?.(row));

}


// Add this after setupScenes() function
export function initPostProcessing() {
    setupPostProcessing();
}


export function createGrid(dimensions, gridMin, gridMax, gridLinesX, gridColor, gridOpacity, gridLinesZ) {

    // If gridLinesZ not provided, use gridLinesX for both (backward compat)
    if (gridLinesZ == null) gridLinesZ = gridLinesX;

    const linesGroup = new THREE.Group();

    // Every grid line goes into one LineSegments: one draw call for the whole grid, not one per line
    const positions = [];
    const colors = [];
    const addLine = (from, to, color) => {
        const c = new THREE.Color(color);
        positions.push(...from, ...to);
        colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
    };

    for (var i = 0; i < dimensions.length; i++) {

        //console.log(dimensions[i]);

        if (dimensions[i] === "X") {

            for (var j = 0; j <= gridLinesX; j++) {

                addLine([j, 0.0, 0], [j, 0.0, gridLinesZ], gridColor[i]);

                let gridLabelDiv = document.createElement('div');
                gridLabelDiv.className = 'gridXLabelsDiv';
                gridLabelDiv.textContent = j;

                gridLabelDiv.style.backgroundColor = 'transparent';
                //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                gridLabelDiv.id = "X1_" + j;
                gridLabelDiv.style.userSelect = "none";

                const gridLabel = new CSS2DObject(gridLabelDiv);
                gridLabel.position.set(j, -1, -2);
                gridLabel.center.set(0, 1);
                gridLabel.visible = false;

                labelsScene.add(gridLabel);


                let gridLabelDiv2 = document.createElement('div');
                gridLabelDiv2.className = 'gridXLabelsDiv';
                gridLabelDiv2.textContent = j;

                gridLabelDiv2.style.backgroundColor = 'transparent';
                //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                gridLabelDiv2.id = "X2_" + j;
                gridLabelDiv2.style.userSelect = "none";

                const gridLabel2 = new CSS2DObject(gridLabelDiv2);
                gridLabel2.position.set(j, -1, gridLinesZ + 1);
                gridLabel2.center.set(0, 1);
                gridLabel2.visible = false;

                labelsScene.add(gridLabel2);

            }



        }

        if (dimensions[i] === "Z") {

            for (var j = 0; j <= gridLinesZ; j++) {
                addLine([0, 0.0, j], [gridLinesX, 0.0, j], gridColor[i]);

                let gridLabelDiv = document.createElement('div');
                gridLabelDiv.className = 'gridZLabelsDiv';
                gridLabelDiv.textContent = j;

                gridLabelDiv.style.backgroundColor = 'transparent';
                //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                gridLabelDiv.id = "Z1_" + j;
                gridLabelDiv.style.userSelect = "none";

                const gridLabel = new CSS2DObject(gridLabelDiv);
                gridLabel.position.set(-2, -1, j + 0.5);
                gridLabel.center.set(0, 1);
                gridLabel.visible = false;

                labelsScene.add(gridLabel);


                let gridLabelDiv2 = document.createElement('div');
                gridLabelDiv2.className = 'gridZLabelsDiv';
                gridLabelDiv2.textContent = j;

                gridLabelDiv2.style.backgroundColor = 'transparent';
                //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                gridLabelDiv2.id = "Z2_" + j;
                gridLabelDiv2.style.userSelect = "none";

                const gridLabel2 = new CSS2DObject(gridLabelDiv2);
                gridLabel2.position.set(gridLinesX + 1, -1, j);
                gridLabel2.center.set(0, 1);
                gridLabel2.visible = false;

                labelsScene.add(gridLabel2);

            }


        }



    }


    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const material = new THREE.LineBasicMaterial({ vertexColors: true, opacity: MC_UI.settingsGUIParameters.grid_opacity, transparent: true, depthWrite: depthWrite });
    linesGroup.add(new THREE.LineSegments(geometry, material));

    linesGroup.position.set(0, -0.5, 0);

    linesGroup.renderOrder = 1;

    return linesGroup;

}


/**
 * Count unique reactions, trim grid Z to actual rows, auto-stretch Z to make the cube cubic.
 * W (X resolution) stays 101. H = ceil(N / 101). autoScaleZ = 101 / H.
 */
function _autoLayoutCube() {
    const rxSet = new Set();
    if (MC.data.currentProject?.children) {
        MC.data.currentProject.children.forEach(child => {
            child.children[0].data.forEach(([pw, , rx]) => {
                if (!pw.startsWith("unknown")) rxSet.add(rx);
            });
        });
    }
    const N = rxSet.size || 1;
    const W = 101;
    const H = Math.max(1, Math.ceil(N / W));
    MC.data.gridH = H;
    MC.data.autoScaleZ = W / H;

    // Recreate pathway geometry to match actual Z extent
    pathwayGeometry.dispose();
    pathwayGeometry = new THREE.PlaneGeometry(W, H, 1, 1);
    MC.settings._pathwayPlaneBaseWidth = null; // clear cache

    _rebuildGrid(W, H);
}

function _rebuildGrid(gridW, gridH) {
    // Remove old grid group
    if (MC.scene.gridGroup) {
        mainScene.remove(MC.scene.gridGroup);
        MC.scene.gridGroup.traverse(obj => {
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) obj.material.dispose();
        });
        MC.scene.gridGroup = null;
    }
    // Remove old CSS2D grid labels from labelsScene
    if (labelsScene) {
        const toRemove = [];
        labelsScene.traverse(obj => {
            if (obj.isCSS2DObject && obj.element) {
                const id = obj.element.id || '';
                if (id.startsWith('X1_') || id.startsWith('X2_') ||
                    id.startsWith('Z1_') || id.startsWith('Z2_')) {
                    toRemove.push(obj);
                }
            }
        });
        toRemove.forEach(obj => {
            labelsScene.remove(obj);
            if (obj.element?.parentNode) obj.element.parentNode.removeChild(obj.element);
        });
    }
    // Create new grid sized to actual data extent
    const gridColor = [0xffffff, 0xffffff, 0xffffff];
    const gridDimensions = ["X", "Z"];
    const gridMin = [new THREE.Vector3(-10, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -10)];
    const gridMax = [new THREE.Vector3(10, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 10)];
    MC.scene.gridGroup = createGrid(gridDimensions, gridMin, gridMax, gridW, gridColor, 1.0, gridH);
    mainScene.add(MC.scene.gridGroup);

    // Apply current scale to new grid
    if (MC.settings.currentScaleX != null) {
        MC.scene.gridGroup.scale.set(MC.settings.currentScaleX, 1, MC.settings.currentScaleZ || 1);
    }

    // Re-center camera on visual center (gridH scaled by autoScaleZ)
    if (orbitControls) {
        const autoZ = MC.data.autoScaleZ || 1;
        orbitControls.target.set(gridW / 2, 0, (gridH / 2) * autoZ);
        orbitControls.update();
    }
}

export function buildGeometry() {
    samplesReady = false;
    _autoLayoutCube();
    updatePathways();
    updateReactions();

    // Initialize post-processing after geometry is built
    initPostProcessing();

    return new Promise((resolve, reject) => {
        setTimeout(() => {
            samplesReady = true;
            resolve();
        }, 0);
    });
}

export function rebuildGeometry() {
    if (!MC.scene.allReactionsInstancesMeshes) return false;

    clearGroup(MC.scene.allReactionsInstancesMeshes);
    clearGroup(MC.scene.allReactionsLines);

    samplesReady = false;
    _autoLayoutCube();
    updatePathways();
    updateReactions();

    // Reinitialize post-processing with new geometry
    initPostProcessing();

    // If Venn analysis is active, apply derived spatial layout to the freshly
    // built geometry. This is the authoritative hook — sort-triggered,
    // mode-change-triggered, and explicit rebuilds all pass through here.
    if (MC.ui.venn?.enabled && MC.ui.venn._membership && typeof MC.functions.applyVennLayout === 'function') {
        MC.functions.applyVennLayout();
    }

    return new Promise((resolve, reject) => {
        setTimeout(() => {
            samplesReady = true;
            resolve();
        }, 0);
    });
}

// Add this function to handle window resize
function onWindowResize() {
    // Panel handles its own resize via ResizeObserver — this is a fallback
    if (metadagPanel && metadagPanel._contentEl) {
        const w = metadagPanel._contentEl.clientWidth;
        const h = metadagPanel._contentEl.clientHeight;
        if (w > 0 && h > 0) {
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
            if (labelRenderer) labelRenderer.setSize(w, h);
        }
    }

    // Update composer and bloom pass sizes
    if (composer) {
        const w = renderer.domElement.width;
        const h = renderer.domElement.height;
        composer.setSize(w, h);
    }
    if (bloomPass) {
        const w = renderer.domElement.width;
        const h = renderer.domElement.height;
        bloomPass.setSize(w, h);
    }
}



/**
 * A pathway plane's base scale (X, Z) for its reactions' extent on the grid: half a
 * cell past its end reactions, against the plane's own size (pathwayGeometry, W × H).
 */
function pathwayPlaneScale(ext) {
    const { width, height } = pathwayGeometry.parameters;
    return [(ext.maxX - ext.minX + 1) / width, (ext.maxZ - ext.minZ + 1) / height];
}

export function updatePathways() {

    // ── 1) Gather & sort pathways ──────────────────────────
    const rows = [];
    MC.data.currentProject.children.forEach(child => {
        child.children[0].data.forEach(([pw, , rx]) => {
            if (!pw.startsWith("unknown")) rows.push([pw, rx]);
        });
    });

    // build pw → Set<rx> and pw → [rx] list
    const pwToSet = {}, pwToList = {};
    for (const [pw, rx] of rows) {
        (pwToSet[pw] ||= new Set()).add(rx);
        (pwToList[pw] ||= []).push(rx);
    }

    let names = Object.keys(pwToSet);
    const mode = MC.settings.sortPathwaysBy;

    switch (mode) {
        case "occurrence":
            names.sort((a, b) => pwToSet[b].size - pwToSet[a].size);
            break;
        case "reaction":
            names.sort((a, b) => {
                const min = set => [...set].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))[0] || "";
                return min(pwToSet[a]).localeCompare(min(pwToSet[b]), undefined, { numeric: true });
            });
            break;
        case "topEnzyme":
            const primary = names.reduce((acc, pw) => {
                const cnt = pwToList[pw].reduce((m, r) => (m[r] = 1 + (m[r] || 0), m), {});
                acc[pw] = Object.entries(cnt)
                    .sort(([r1, c1], [r2, c2]) => c2 - c1 || r1.localeCompare(r2, undefined, { numeric: true }))
                [0][0];
                return acc;
            }, {});
            names.sort((a, b) => primary[a].localeCompare(primary[b], undefined, { numeric: true }));
            break;
        case "medianReaction":
            const median = names.reduce((acc, pw) => {
                const arr = [...pwToSet[pw]].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
                acc[pw] = arr[Math.floor(arr.length / 2)] || "";
                return acc;
            }, {});
            names.sort((a, b) => median[a].localeCompare(median[b], undefined, { numeric: true }));
            break;
        default:  // 'pathway'
            names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }

    // In updatePathways(), right after the sorting logic and before "Ensure stable Pathway models"
    // around line 640:

    MC.data.allPathwaysNames = names;
    MC.data.pathwaysPositions = Object.fromEntries(names.map((p, i) => [p, i]));

    MC.data.pathwayToReactionsMap = {};
    for (const [pw, rx] of rows) {
        if (!MC.data.pathwayToReactionsMap[pw]) {
            MC.data.pathwayToReactionsMap[pw] = new Set();
        }
        MC.data.pathwayToReactionsMap[pw].add(rx);
    }


    // ── 2) Ensure stable Pathway models ────────────────────
    // Always reorder models to match the new `names` order.
    // Reuse existing instances when possible (preserves IDs & tree nodes).
    if (!MC.data.pathwayModels) MC.data.pathwayModels = [];

    const existingByName = Object.fromEntries(
        MC.data.pathwayModels.map(m => [m.name, m])
    );

    // Rebuild the array in the *current* sorted order.
    MC.data.pathwayModels = names.map(pw => {
        let m = existingByName[pw];
        if (!m) {
            m = new bioModels.Pathway(pw, "");
            m.title = pw;
        }
        return m;
    });

    // ── 3) Tear down old InstancedMesh ─────────────────────
    if (MC.scene.allPathwaysMesh) {
        pathwaysSet.remove(MC.scene.allPathwaysMesh);
        MC.scene.allPathwaysMesh.geometry.dispose();
        const mat = MC.scene.allPathwaysMesh.material;
        Array.isArray(mat) ? mat.forEach(m => m.dispose()) : mat.dispose();
        MC.scene.allPathwaysMesh = null;
    }

    // ── 4) Build new InstancedMesh ─────────────────────────
    const count = names.length;

    const mesh = new THREE.InstancedMesh(
        pathwayGeometry, pathwayMaterial.clone(), count
    );

    const opacities = new Float32Array(count).fill(0.1);
    mesh.geometry.setAttribute('instancedOpacity', new THREE.InstancedBufferAttribute(opacities, 1));
    // 1 on a hovered pathway's plane (the pathway hover writes it)
    mesh.geometry.setAttribute('instancedHover', new THREE.InstancedBufferAttribute(new Float32Array(count), 1));
    MC.scene.pathwaysInstancedOpacity = opacities; // optional: store reference for external access

    mesh.renderOrder = 0;
    mesh.frustumCulled = false;
    mesh.material.transparent = true;
    mesh.material.depthWrite = false;
    mesh.material.depthTest = false;
    mesh.material.needsUpdate = true;


    if (!mesh.material.userData.patchedForOpacity) {
        mesh.material.onBeforeCompile = shader => {
            // The pathway hover's uniforms, shared with the cubes' materials
            shader.uniforms.uHoverOthers = _pathwayHover.uniforms.others;
            shader.uniforms.uPlaneLit = _pathwayHover.uniforms.planeLit;

            shader.vertexShader = shader.vertexShader.replace(
                '#include <common>',
                `
        #include <common>
        attribute float instancedOpacity;
        attribute float instancedHover;
        varying float vInstanceOpacity;
        varying float vHover;
        `
            ).replace(
                '#include <begin_vertex>',
                `
        #include <begin_vertex>
        vInstanceOpacity = instancedOpacity;
        vHover = instancedHover;
        `
            );
            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <common>',
                `
        #include <common>
        varying float vInstanceOpacity;
        varying float vHover;
        uniform float uHoverOthers; // the other planes' opacity factor while pathways are hovered (0.1, or 1)
        uniform float uPlaneLit;    // a hovered plane's opacity at least (its usual one)
        `
            );

            // PATCH output alpha! (a hovered plane at least at its usual opacity, the others at uHoverOthers of theirs)
            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <dithering_fragment>',
                `
        // PATCHED: set opacity by vInstanceOpacity
        float alpha = diffuseColor.a * vInstanceOpacity;
        if (vHover > 0.5) alpha = max(alpha, diffuseColor.a * uPlaneLit);
        else alpha *= uHoverOthers;
        gl_FragColor = vec4( outgoingLight, alpha );
        `
            );

            //console.log("shader.fragmentShader", shader.fragmentShader);
        };

        mesh.material.userData.patchedForOpacity = true;


    }




    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    pathwaysSet.add(mesh);
    MC.scene.allPathwaysMesh = mesh;

    MC.scene.pathwaysMeshesMap = {};
    MC.scene.pathwaysTransforms = [];

    // ── 5) Update scene graph and record transforms ────────
    const tree = $("#sceneGraphTree").fancytree("getTree");
    const rootNode = tree.getNodeByKey("mcproject");
    const sampleNodes = rootNode.children || [];
    const samples = MC.data.currentProject.children;
    const dummy = new THREE.Object3D();

    MC.data.pathwayModels.forEach((model, idx) => {

        const pw = model.name;

        // a) record index & transform
        MC.scene.pathwaysMeshesMap[model.id] = idx;
        dummy.rotation.set(Math.PI / 2, 0, 0);

        // --- Compute extents from reactions of this pathway (like in buildGroup) ---
        const rxList = pwToList[pw] || [];
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let i = 0; i < rxList.length; i++) {
            const xz = MC.data.allReactionsXZ[rxList[i]];
            if (!xz) continue;
            const x = xz[0], z = xz[1];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }

        const xScale = MC_UI.settingsGUIParameters.reactions_X_scale || 1;
        const yScale = MC_UI.settingsGUIParameters.reactions_Y_scale || 1;
        const zScale = (MC_UI.settingsGUIParameters.reactions_Z_scale || 1) * (MC.data.autoScaleZ || 1);
        const hasExtent = Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minZ) && Number.isFinite(maxZ);

        const midX = hasExtent ? (minX + maxX) * 0.5 : (gridRes * 0.5);
        const midZ = hasExtent ? (minZ + maxZ) * 0.5 : (gridRes * 0.5);
        const [scaleX, scaleZ] = hasExtent ? pathwayPlaneScale({ minX, maxX, minZ, maxZ }) : [1, 1];

        // Position pathway plate at reaction span center (Z in world uses zScale)
        dummy.position.set(midX * xScale, MC.data.pathwaysPositions[pw], midZ * zScale);

        // Keep cached transforms consistent with buildGroup()
        if (!MC.scene.pathwaysTransforms[idx]) {
            MC.scene.pathwaysTransforms[idx] = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), scale: new THREE.Vector3() };
        }

        // Store UN-SCALED base transforms. Rendering paths will apply the *current* scale.
        MC.scene.pathwaysTransforms[idx].quat.copy(dummy.quaternion);
        MC.scene.pathwaysTransforms[idx].pos.set(midX, MC.data.pathwaysPositions[pw], midZ);
        MC.scene.pathwaysTransforms[idx].scale.set(scaleX, scaleZ, 1);


        // Honor hidden state while applying correct extents
        const pathNode = tree.getNodeByKey(model.id);

        const scaleVec = (pathNode && pathNode.data.isHidden) ? new THREE.Vector3(0, 0, 0) : new THREE.Vector3(scaleX * xScale, scaleZ * zScale, 1);

        const m = new THREE.Matrix4();
        m.compose(dummy.position, dummy.quaternion, scaleVec);

        mesh.setMatrixAt(idx, m);

        // b) ensure each sample's tree node has this pathway child
        samples.forEach((child, sIdx) => {
            const node = sampleNodes[sIdx];
            if (!node) return;
            // present in data?
            if (!child.children[0].data.some(r => r[0] === pw)) return;
            // not already added?
            if (!node.children?.some(ch => ch.key === model.id)) {
                node.addChildren({
                    title: pw,
                    key: model.id,
                    folder: false,
                    expanded: false,
                    type: UI.LEVEL_TO_TYPE[6]
                });
            }
        });
    });

    ensurePathwaysBaseYs();

    mesh.instanceMatrix.needsUpdate = true;
}

/**
 * Get reaction grid position, preferring Venn-derived position when active.
 * Canonical allReactionsXZ is never mutated.
 */
function _getReactionXZ(rxId) {
    if (MC.ui.venn?.enabled && MC.ui.venn._membership && MC.ui.venn._derivedXZ) {
        const derived = MC.ui.venn._derivedXZ.get(rxId);
        if (derived) return derived;
    }
    return MC.data.allReactionsXZ[rxId];
}

export function updateReactions() {
    // Read the authoritative current scale set by updateReactionsScale()
    const xScale = Number.isFinite(MC.settings.currentScaleX)
        ? MC.settings.currentScaleX
        : (parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1);

    const yScale = Number.isFinite(MC.settings.currentScaleY)
        ? MC.settings.currentScaleY
        : (parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1);

    const zScale = Number.isFinite(MC.settings.currentScaleZ)
        ? MC.settings.currentScaleZ
        : (parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1) * (MC.data.autoScaleZ || 1);


    // ──────────────────────────────────────────────────────────────────────────
    // UI helpers (LOCAL to this function; no globals added)
    // Build sampleKey → fancytree node map (aligned with MC.data.currentProject.children)
    const tree = $("#sceneGraphTree").fancytree("getTree");
    const rootNode = tree.getNodeByKey("mcproject");
    const sampleNodes = (rootNode && rootNode.children) ? rootNode.children : [];
    const sampleNodeByKey = {};
    if (MC.data.currentProject && Array.isArray(MC.data.currentProject.children)) {
        MC.data.currentProject.children.forEach((child, i) => {
            const node = sampleNodes[i];
            if (node) sampleNodeByKey[child.key] = node;
        });
    }

    // pathwayName → model (so we can get model.id quickly)
    const pathwayModelByName = {};
    if (Array.isArray(MC.data.pathwayModels)) {
        MC.data.pathwayModels.forEach(m => { pathwayModelByName[m.name] = m; });
    }

    // Return the *pathway node under a given sample* (not the global one).
    function getPathwayNode(sampleKey, pathwayName) {
        const sampleNode = sampleNodeByKey[sampleKey];
        if (!sampleNode) return null;
        const model = pathwayModelByName[pathwayName];
        if (!model) return null;
        // IMPORTANT: We do NOT use tree.getNodeByKey(model.id) because there may be
        // identical keys under multiple samples. Search among this sample's children only.
        if (!sampleNode.children) return null;
        return sampleNode.children.find(ch => ch.key === model.id) || null;
    }
    // ──────────────────────────────────────────────────────────────────────────

    // 0) Gather + filter all rows
    const allRows = [];
    MC.data.currentProject.children.forEach(child => {
        child.children[0].data.forEach(row => {
            if (!row[0].startsWith("unknown")) allRows.push(row);
        });
    });

    // 1) Sort unique reactions (UNCHANGED except bugfixes for typos in 'uniqueReactions' vars)
    const mode = MC.settings.sortReactionsBy;
    let uniqueRx = Array.from(new Set(allRows.map(r => r[2])));

    if (mode === 'occurrence') {
        const counts = allRows.reduce((m, [, , rx]) => {
            m[rx] = 1 + (m[rx] || 0); return m;
        }, {});
        uniqueRx.sort((a, b) => counts[b] - counts[a]);
    }
    else if (mode === 'reaction') {
        uniqueRx.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
    else if (mode === 'pathway') {
        const pwToSet = {};
        allRows.forEach(([pw, , rx]) => (pwToSet[pw] ||= new Set()).add(rx));
        const seen = new Set();
        Object.keys(pwToSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
            .forEach(pw => pwToSet[pw].forEach(rx => {
                if (!seen.has(rx)) seen.add(rx);
            }));
        uniqueRx = [...seen];
    }
    else if (mode === 'primaryPathway') {
        const rxToPwCounts = {};
        for (const [pw, , rx] of allRows) {
            rxToPwCounts[rx] = rxToPwCounts[rx] || {};
            rxToPwCounts[rx][pw] = (rxToPwCounts[rx][pw] || 0) + 1;
        }
        const rxHome = Object.fromEntries(
            Object.entries(rxToPwCounts).map(([rx, pwCounts]) => {
                const [home] = Object.entries(pwCounts)
                    .sort(([p1, c1], [p2, c2]) => c2 - c1 || p1.localeCompare(p2, undefined, { numeric: true }))
                    .map(([p]) => p);
                return [rx, home];
            })
        );
        uniqueRx = Object.keys(rxToPwCounts)
            .sort((a, b) => rxHome[a].localeCompare(rxHome[b], undefined, { numeric: true }));
    }
    else if (mode === 'medianPathway') {
        const rxToPwSet = {};
        for (const [pw, , rx] of allRows) {
            (rxToPwSet[rx] = rxToPwSet[rx] || new Set()).add(pw);
        }
        const rxMedian = Object.fromEntries(
            Object.entries(rxToPwSet).map(([rx, pwSet]) => {
                const arr = [...pwSet].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
                const mid = Math.floor(arr.length / 2);
                return [rx, arr[mid] || ''];
            })
        );
        uniqueRx = Object.keys(rxMedian)
            .sort((a, b) => rxMedian[a].localeCompare(rxMedian[b], undefined, { numeric: true }));
    }
    else {
        uniqueRx.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }

    // 2) Build the grid lookup (UNCHANGED)
    const W = 101;
    MC.data.allReactionsXZ = {};
    uniqueRx.forEach((rx, i) => {
        MC.data.allReactionsXZ[rx] = [i % W, Math.floor(i / W)];
    });
    MC.data.uniqueReactions = uniqueRx;

    // 3) Tear down old (UNCHANGED)
    if (MC.scene.allReactionsInstancesMeshes) {
        clearGroup(MC.scene.allReactionsInstancesMeshes);
    } else {
        MC.scene.allReactionsInstancesMeshes = new THREE.Group();
        mainScene.add(MC.scene.allReactionsInstancesMeshes);
    }

    if (MC.scene.allReactionsLines) {
        clearGroup(MC.scene.allReactionsLines);
    } else {
        MC.scene.allReactionsLines = new THREE.Group();
        mainScene.add(MC.scene.allReactionsLines);
    }

    MC.scene.allReactionsInstances = [];
    // Each pathway plane's extent: its reactions in every sample built (buildGroup)
    const planeExtents = {};

    // small helper to build one group from rows
    function buildGroup(sampleKey, rows) {
        const instances = {};
        const pathwayExtents = {};

        // ── NEW: For UI insertion, collect reactions per pathway for this sample
        const reactionsPerPathway = {};

        rows.forEach(([pw, , rx]) => {
            const [x, z] = MC.data.allReactionsXZ[rx];
            const y = MC.data.pathwaysPositions[pw];
            (instances[rx] ||= { xz: [x, z], ys: [] }).ys.push(y);

            const ext = (pathwayExtents[pw] ||= { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
            if (x < ext.minX) ext.minX = x;
            if (x > ext.maxX) ext.maxX = x;
            if (z < ext.minZ) ext.minZ = z;
            if (z > ext.maxZ) ext.maxZ = z;

            (reactionsPerPathway[pw] ||= new Set()).add(rx); // NEW
        });

        // ──────────────────────────────────────────────────────────────────
        // NEW: Insert reaction nodes (UI.LEVEL_TO_TYPE[7]) under pathway nodes
        //      for THIS sample only. Avoid duplicates by key lookup.
        for (const [pw, rxSet] of Object.entries(reactionsPerPathway)) {
            const pathNode = getPathwayNode(sampleKey, pw);
            if (!pathNode) continue;

            // Build a fast Set of existing child keys under this pathway node
            const existing = new Set((pathNode.children || []).map(ch => ch.key));

            // model.id comes from pathwayModelByName[pw].id
            const model = pathwayModelByName[pw];
            if (!model) continue;

            const toAdd = [];
            rxSet.forEach(rx => {
                const rxKey = `${model.id}|${sampleKey}|${rx}`; // unique per (pathway,sample,reaction)
                if (!existing.has(rxKey)) {
                    toAdd.push({
                        title: rx,
                        key: rxKey,
                        folder: false,
                        expanded: false,
                        type: UI.LEVEL_TO_TYPE[7]
                    });
                }
            });
            if (toAdd.length) pathNode.addChildren(toAdd);
        }
        // ──────────────────────────────────────────────────────────────────

        MC.scene.allReactionsInstances.push(instances);

        const grp = new THREE.Group();
        grp.name = sampleKey;
        MC.scene.allReactionsInstancesMeshes.add(grp);

        const total = Object.values(instances).reduce((s, o) => s + o.ys.length, 0);
        reactionMaterial.opacity = MC_UI.settingsGUIParameters.reactions_opacity;

        // Clone the material for safe shader patching
        const geometryClone = reactionGeometry.clone();
        const reactionMaterialClone = reactionMaterial.clone();

        MC.scene.reactionGeometryClones.push(geometryClone);

        MC.scene.reactionMaterialClones.push(reactionMaterialClone);

        const im = new THREE.InstancedMesh(geometryClone, reactionMaterialClone, total);
        im.renderOrder = 2;
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.frustumCulled = false;

        // Per-instance color
        im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(total * 3), 3);

        // Per-instance opacity
        // Assuming 'im' is your THREE.InstancedMesh and 'total' is the instance count.

        // --- 1. Setup Instanced Attributes ---
        // Original opacity attribute
        const opacities = new Float32Array(total).fill(1.0);
        im.geometry.setAttribute('instancedOpacity', new THREE.InstancedBufferAttribute(opacities, 1));
        im.userData.instancedOpacity = opacities;

        // New attributes for the glow effect
        const glowLengths = new Float32Array(total).fill(2.5); // Exponent for glow falloff (higher = tighter)
        const glowIntensities = new Float32Array(total).fill(0.7); // Brightness multiplier for the glow
        im.geometry.setAttribute('instancedGlowLength', new THREE.InstancedBufferAttribute(glowLengths, 1));
        im.geometry.setAttribute('instancedGlowIntensity', new THREE.InstancedBufferAttribute(glowIntensities, 1));
        im.userData.instancedGlowLength = glowLengths;
        im.userData.instancedGlowIntensity = glowIntensities;


        // --- 2. Configure Material ---
        im.material.transparent = true;
        im.material.depthWrite = false; // Important for blending glows correctly
        im.material.depthTest = true;
        im.material.needsUpdate = true;


        // --- 3. Patch the Shader ---
        // Use a new flag to prevent re-patching the same material
        if (!im.material.userData.patchedForGlow) {
            im.material.onBeforeCompile = shader => {
                // The pathway hover's uniforms, shared by every sample's material
                shader.uniforms.uHoverOthers = _pathwayHover.uniforms.others;
                shader.uniforms.uHighlight = _pathwayHover.uniforms.highlight;
                shader.uniforms.uSelection = _pathwayHover.uniforms.selection;
                shader.uniforms.uRxOpacity = _pathwayHover.uniforms.rxOpacity;
                shader.uniforms.uDimReactions = _pathwayHover.uniforms.dimReactions;

                // -- VERTEX SHADER MODIFICATIONS --
                shader.vertexShader = shader.vertexShader.replace(
                    '#include <common>',
            /*glsl*/`
#include <common>

// Attributes for opacity and glow passed per-instance
attribute float instancedOpacity;
attribute float instancedGlowLength;
attribute float instancedGlowIntensity;
attribute float instancedHover;     // 1 on a hovered pathway's cubes (the pathway hover)
attribute float instancedStack;     // how many cubes share its spot (the samples' cubes coincide)

// Varyings to pass data from vertex to fragment shader
varying float vInstanceOpacity;
varying float vHover;
varying float vStack;
varying float vGlowLength;
varying float vGlowIntensity;
varying vec3 vViewPosition;
varying vec3 vNormal;
`
                ).replace(
                    '#include <begin_vertex>',
            /*glsl*/`
#include <begin_vertex>

// Pass instance attributes to the fragment shader
vInstanceOpacity = instancedOpacity;
vGlowLength = instancedGlowLength;
vGlowIntensity = instancedGlowIntensity;
vHover = instancedHover;
vStack = instancedStack;

// Calculate vectors needed for glow calculation in world space
vNormal = normalize( normalMatrix * normal );
vViewPosition = - (modelViewMatrix * vec4( transformed, 1.0 )).xyz;
`
                );

                // -- FRAGMENT SHADER MODIFICATIONS --
                shader.fragmentShader = shader.fragmentShader.replace(
                    '#include <common>',
            /*glsl*/`
#include <common>

// Data received from the vertex shader
varying float vInstanceOpacity;
varying float vGlowLength;
varying float vGlowIntensity;
varying vec3 vViewPosition;
/*varying vec3 vNormal;*/
varying float vHover;
uniform float uHoverOthers;   // the other reactions' opacity factor while pathways are hovered (0.1, or 1)
uniform float uHighlight;     // 1 while anything is hovered or selected
uniform float uSelection;     // 1 while something is selected
uniform float uRxOpacity;     // the Reactions opacity: what a selection lights its cubes to
uniform float uDimReactions;  // a dimmed reaction's spot: its share of the Reactions opacity (0.03)
varying float vStack;
`
                ).replace(
                    '#include <dithering_fragment>',
            /*glsl*/`
// ===== START: CUSTOM GLOW SHADER PATCH =====

// Determine the viewing angle using the dot product of the normal and view direction.
vec3 viewDirection = normalize(vViewPosition);
vec3 normal = normalize(vNormal);
float fresnelTerm = 1.0 - dot(viewDirection, normal); // 0 at center, 1 at edge

// Control the glow's sharpness with 'vGlowLength' as a power exponent.
// Higher values create a tighter, more defined glow along the silhouette.
float glowFactor = pow(fresnelTerm, vGlowLength);

// Apply the overall brightness of the glow.
glowFactor *= vGlowIntensity;

// Create a white glow and add it to the object's standard lighting color.
vec3 whiteGlow = vec3(1.0, 1.0, 1.0) * glowFactor;
vec3 finalColor = outgoingLight + whiteGlow;

// Apply the final color along with the per-instance opacity; the hovered pathway's reactions at
// the Reactions opacity, the others at uHoverOthers of theirs. While anything is hovered or
// selected, a cube neither hovered nor lit by the selection loses its white rim.
float alpha = diffuseColor.a * vInstanceOpacity;
if (vHover > 0.5) alpha = diffuseColor.a;
else alpha *= uHoverOthers;
bool concerned = vHover > 0.5 || (uSelection > 0.5 && vInstanceOpacity > 0.5 * uRxOpacity);
// A dimmed cube's opacity per face, so that its spot (vStack coinciding cubes, two faces each) shows
// uDimReactions of the Reactions opacity, whether a hover or a selection dims it
if (uHighlight > 0.5 && !concerned) alpha = 1.0 - pow(1.0 - uDimReactions * diffuseColor.a, 1.0 / (2.0 * max(vStack, 1.0)));
gl_FragColor = vec4( (uHighlight > 0.5 && !concerned) ? outgoingLight : finalColor, alpha );

// This entire block replaces the default dithering fragment.

// ===== END: CUSTOM GLOW SHADER PATCH =====
`
                );
                im.material.userData.patchedForGlow = true;
            };
        }

        // Buffer for base positions
        const posArr = [], colArr = [];
        let idx = 0;
        const basePositions = [];
        const rxIdList = [];
        const lineSegmentsInfo = [];
        const lineRxIds = []; // NEW: Track which reaction each line segment represents

        const obj = new THREE.Object3D();

        for (const [rx, { xz, ys }] of Object.entries(instances)) {
            const [x, z] = xz;
            const hue = x * 3;
            const col = new THREE.Color(`hsl(${hue},100%,50%)`);
            ys.forEach(y => {
                basePositions.push(new THREE.Vector3(x, y, z));
                rxIdList.push(rx);
                obj.position.set(x * xScale, y * yScale, z * zScale);
                obj.updateMatrix();
                im.setMatrixAt(idx, obj.matrix);
                const i3 = idx * 3;
                im.instanceColor.array.set([col.r, col.g, col.b], i3);
                idx++;
            });

            if (ys.length > 1) {
                const minY = Math.min(...ys), maxY = Math.max(...ys);
                posArr.push(x, minY, z, x, maxY, z);
                colArr.push(col.r, col.g, col.b, col.r, col.g, col.b);
                lineSegmentsInfo.push({ minY, maxY });
                lineRxIds.push(rx); // NEW: Store the reaction ID for this segment
            }
        }
        im.userData.basePositions = basePositions;
        // 1 on a hovered pathway's cubes, and how many cubes share each one's spot (the pathway hover writes them)
        im.geometry.setAttribute('instancedHover', new THREE.InstancedBufferAttribute(new Float32Array(basePositions.length), 1));
        im.geometry.setAttribute('instancedStack', new THREE.InstancedBufferAttribute(new Float32Array(basePositions.length).fill(1), 1));
        im.userData.rxIdList = rxIdList;
        im.instanceMatrix.needsUpdate = true;
        im.instanceColor.needsUpdate = true;
        grp.add(im);

        // --- Lines with per-vertex opacity ---
        if (posArr.length) {
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
            geo.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
            const lineOpacities = new Float32Array(posArr.length / 3).fill(0.1);
            geo.setAttribute('opacity', new THREE.BufferAttribute(lineOpacities, 1));
            geo.userData.opacities = lineOpacities;
            // 1 on a hovered pathway's or reaction's links (the pathway hover writes it)
            geo.setAttribute('hover', new THREE.BufferAttribute(new Float32Array(posArr.length / 3), 1));

            const lines = new THREE.LineSegments(
                geo,
                new THREE.ShaderMaterial({
                    // The pathway hover's: the other links' opacity factor (0.1 while hovering without a selection)
                    uniforms: { uHoverOthers: _pathwayHover.uniforms.others },
                    vertexShader: `
                        attribute float opacity;
                        attribute vec3 color;
                        attribute float hover;
                        uniform float uHoverOthers;
                        varying float vOpacity;
                        varying vec3 vColor;
                        void main() {
                            // A hovered link at least at the usual 0.1, the others at uHoverOthers of theirs
                            vOpacity = hover > 0.5 ? max(opacity, 0.1) : opacity * uHoverOthers;
                            vColor = color;
                            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                        }
                    `,
                    fragmentShader: `
                        varying float vOpacity;
                        varying vec3 vColor;
                        void main() {
                            gl_FragColor = vec4(vColor, vOpacity );
                            if (gl_FragColor.a < 0.005) discard;
                        }
                    `,
                    transparent: true,
                    depthWrite: false,
                })
            );
            lines.frustumCulled = false;
            lines.renderOrder = 1;
            lines.material.depthWrite = false;
            lines.material.depthTest = true;
            lines.name = sampleKey;
            lines.userData.segmentInfo = lineSegmentsInfo;
            lines.userData.rxIdList = lineRxIds; // NEW: Store reaction IDs like we do for cubes

            MC.scene.allReactionsLines.add(lines);
        }

        // Pathway planes: the extent of their reactions in every sample built so far
        if (MC.scene.allPathwaysMesh && MC.scene.pathwaysMeshesMap && MC.scene.pathwaysTransforms) {
            const mesh = MC.scene.allPathwaysMesh;
            const dummy = new THREE.Object3D();
            Object.entries(pathwayExtents).forEach(([pw, own]) => {
                const ext = (planeExtents[pw] ||= { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
                ext.minX = Math.min(ext.minX, own.minX);
                ext.maxX = Math.max(ext.maxX, own.maxX);
                ext.minZ = Math.min(ext.minZ, own.minZ);
                ext.maxZ = Math.max(ext.maxZ, own.maxZ);
                const idx = MC.scene.pathwaysMeshesMap[MC.data.pathwayModels.find(m => m.name === pw).id];
                const pathwayY = MC.scene.pathwaysTransforms[idx].pos.y;

                const midX = ((ext.minX + ext.maxX) / 2.0);
                const midZ = ((ext.minZ + ext.maxZ) / 2.0);
                const [scaleX, scaleZ] = pathwayPlaneScale(ext);

                MC.scene.pathwaysTransforms[idx].scale.set(scaleX, scaleZ, 1);
                MC.scene.pathwaysTransforms[idx].pos.set(midX, pathwayY, midZ);

                dummy.position.set(midX * xScale, pathwayY * yScale, midZ * zScale);
                dummy.rotation.set(Math.PI / 2, 0, 0);
                dummy.scale.set(scaleX * xScale, scaleZ * zScale, 1 * yScale);
                dummy.updateMatrix();
                mesh.setMatrixAt(idx, dummy.matrix);
            });
            mesh.instanceMatrix.needsUpdate = true;
        }


    }



    // 4) Build per-sample, boolean, or venn mode
    const isBooleanMode = !!(MC.ui.booleans && (typeof MC.ui.booleans === 'object' ? MC.ui.booleans.booleans : MC.ui.booleans));
    const isVennMode = !!(MC.ui.venn?.enabled && MC.ui.venn._membership);
    if (isVennMode && typeof MC.functions.getVennFilteredRows === 'function') {
        const vennResult = MC.functions.getVennFilteredRows();
        if (vennResult && vennResult.rows.length > 0) {
            // In highlight mode, build ALL samples but dim non-target reactions
            if (MC.ui.venn.displayMode === 'highlight') {
                MC.data.currentProject.children.forEach(child => {
                    const sampleKey = child.key;
                    const rows = child.children[0].data.filter(r => MC.data.uniqueReactions.includes(r[2]));
                    buildGroup(sampleKey, rows);
                });
                // Dim non-target reactions after build
                const targetRx = vennResult.filteredReactions;
                if (MC.scene.allReactionsInstancesMeshes) {
                    MC.scene.allReactionsInstancesMeshes.traverse(obj => {
                        if (obj.isInstancedMesh && obj.geometry?.attributes?.instancedOpacity) {
                            const opArr = obj.geometry.attributes.instancedOpacity.array;
                            const instances = MC.scene.allReactionsInstances;
                            // Set non-target instances to low opacity
                            // (approximate: iterate instances map)
                            for (let i = 0; i < opArr.length; i++) {
                                opArr[i] = 0.08; // dimmed by default
                            }
                            obj.geometry.attributes.instancedOpacity.needsUpdate = true;
                        }
                    });
                }
            } else {
                // Isolate mode: only show target reactions
                buildGroup('VENN', vennResult.rows);
            }
        }
    } else if (!isBooleanMode) {
        MC.data.currentProject.children.forEach(child => {
            const sampleKey = child.key; // Sample.id
            const rows = child.children[0].data.filter(r => MC.data.uniqueReactions.includes(r[2]));
            buildGroup(sampleKey, rows);
        });

    } else {
        const op = MC.ui.booleanOperator && MC.ui.booleanOperator.selectEl ? MC.ui.booleanOperator.selectEl.value : '';
        const idA = MC.ui.ctrlA && MC.ui.ctrlA.selectEl ? MC.ui.ctrlA.selectEl.value : '';
        const idB = MC.ui.ctrlB && MC.ui.ctrlB.selectEl ? MC.ui.ctrlB.selectEl.value : '';

        if (!op || !idA) {
            // Nothing to build
            return;
        }

        const filterRows = (id) => {
            const parent = MC.data.currentProject.children.find(c => c.id === id);
            if (!parent || !parent.children || !parent.children[0] || !Array.isArray(parent.children[0].data)) return [];
            const raw = parent.children[0].data;
            return Array.isArray(MC.data.uniqueReactions)
                ? raw.filter(r => MC.data.uniqueReactions.includes(r[2]))
                : raw;
        };

        const A = filterRows(idA);
        const B = (idB && idB !== idA) ? filterRows(idB) : [];

        const setA = new Set(A.map(r => r[2])); // reactionId set (for set ops)
        const setB = new Set(B.map(r => r[2]));

        let R = [];
        switch (op) {
            case 'A∪B':
                // union by reactionId, but KEEP pathway instances from both A and B.
                {
                    const seenRx = new Set();
                    // First, add all rows from A
                    R = [...A];
                    A.forEach(r => seenRx.add(r[2]));
                    // Then, add from B only those reactionIds not present in A (keep their pathways)
                    for (const r of B) {
                        if (!seenRx.has(r[2])) R.push(r);
                    }
                }
                break;

            case 'A∩B':
                // keep only reactionIds present in both sets, but keep rows from BOTH A and B (all their pathways)
                {
                    const inBoth = new Set([...setA].filter(rx => setB.has(rx)));
                    R = [
                        ...A.filter(r => inBoth.has(r[2])),
                        ...B.filter(r => inBoth.has(r[2]))
                    ];
                }
                break;

            case 'A∧¬B':
                // rows from A whose reactionId not in B (keep all A pathways)
                R = A.filter(r => !setB.has(r[2]));
                break;

            case 'B∧¬A':
                // rows from B whose reactionId not in A (keep all B pathways)
                R = B.filter(r => !setA.has(r[2]));
                break;

            case 'A△B':
                // symmetric diff by reactionId, but keep pathways on each side
                {
                    const onlyA = A.filter(r => !setB.has(r[2]));
                    const onlyB = B.filter(r => !setA.has(r[2]));
                    R = [...onlyA, ...onlyB];
                }
                break;

            default:
                R = [];
        }

        // OPTIONAL: dedup exact duplicates only (same pathwayName AND same reactionId)
        // This prevents literal duplicate rows but keeps the same reaction across different pathways.
        const seenPair = new Set();
        const RESULT = [];
        for (const row of R) {
            const pathwayName = row[0];   // assuming r[0] is pathway name (as in your pipeline)
            const rxId = row[2];   // assuming r[2] is reactionId
            const k = `${pathwayName}||${rxId}`;
            if (!seenPair.has(k)) {
                seenPair.add(k);
                RESULT.push(row);
            }
        }

        // Build a single boolean sample called "AUB" that includes ALL pathway instances
        const sampleKey = "AUB";
        buildGroup(sampleKey, RESULT);
    }



    // Re-assert scale once geometry is (re)built, so all paths (labels, rings, lines) read the same scale
    if (typeof updateReactionsScale === 'function') {
        updateReactionsScale();
    }

}


export function toggleElementVisibility(uuid, type, isHidden) {
    //console.log("uuid", uuid);
    //console.log("type", type);
    //console.log("isHidden", isHidden);

    if (type === "sample") {
        const mesh = MC.scene.allReactionsInstancesMeshes.getObjectByName(uuid);
        const lines = MC.scene.allReactionsLines.getObjectByName(uuid);

        if (mesh) mesh.visible = !isHidden;
        if (lines) lines.visible = !isHidden;
    }
    else if (type === "pathway") {
        const index = MC.scene.pathwaysMeshesMap[uuid];
        if (index === undefined || index === null) return;

        const pathwayDummy = new THREE.Object3D();
        const t = MC.scene.pathwaysTransforms[index];
        const xScale = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1;
        const yScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1;
        const zScale = (parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1) * (MC.data.autoScaleZ || 1);

        if (isHidden) {
            // Hide by setting scale to zero, but maintain correct position
            pathwayDummy.position.set(
                t.pos.x * xScale,
                t.pos.y * yScale,
                t.pos.z * zScale  // Apply Z scaling to position too!
            );
            pathwayDummy.quaternion.copy(t.quat);
            pathwayDummy.scale.set(0, 0, 0);
        } else {
            // Show with proper scaling (including Z-scale for both position and scale)
            pathwayDummy.position.set(
                t.pos.x * xScale,
                t.pos.y * yScale,
                t.pos.z * zScale  // Apply Z scaling to position!
            );
            pathwayDummy.quaternion.copy(t.quat);
            pathwayDummy.scale.set(
                t.scale.x * xScale,
                t.scale.y * zScale, // Apply Z scaling to scale
                t.scale.z * yScale
            );
        }

        pathwayDummy.updateMatrix();
        MC.scene.allPathwaysMesh.setMatrixAt(index, pathwayDummy.matrix);
        MC.scene.allPathwaysMesh.instanceMatrix.needsUpdate = true;
    }
}


function computeAccordionYs(baseYs, pivotIndex, GAP = 50) {
    const n = baseYs.length;
    const Ys = new Float32Array(n);

    const baseMin = Math.min(...baseYs);
    const baseMax = Math.max(...baseYs);

    for (let i = 0; i < n; i++) {
        if (i === pivotIndex) {
            Ys[i] = baseYs[i]; // Pivot stays
        } else if (i < pivotIndex) {

            Ys[i] = baseYs[i] - GAP;

        } else if (i > pivotIndex) {
            Ys[i] = baseYs[i] + GAP;
        }
    }

    return Ys;
}

// Global animation guards
if (MC.animation._accordionEpoch == null) MC.animation._accordionEpoch = 0; // monotonic counter
if (MC.animation._highlightIdx == null) MC.animation._highlightIdx = null; // last opened idx


function tween(duration, onUpdate, easing = t => 1 - Math.pow(1 - t, 3)) {
    const start = performance.now();
    function frame(now) {
        const u = Math.min(1, (now - start) / duration);
        onUpdate(easing(u), now);
        if (u < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
}

function startHighlightPulse(targetHighlight, baseWidth, baseDepth, isSecondary = false) {
    if (!targetHighlight) return;

    targetHighlight.userData.baseWidth = baseWidth;
    targetHighlight.userData.baseDepth = baseDepth;
    targetHighlight.userData.grow = targetHighlight.userData.grow ?? 0; // 0..1
    targetHighlight.userData.pulsing = true;
    targetHighlight.userData.isSecondary = isSecondary; // Keep track of highlight type

    // Tag this pulse with the current global epoch
    targetHighlight.userData.animEpoch = MC.animation._accordionEpoch;

    // Per-frame pulse: opacity + slight scale wobble
    targetHighlight.onBeforeRender = function () {
        if (this.userData.animEpoch !== MC.animation._accordionEpoch) return;

        const now = performance.now();
        const sineWave = Math.sin(now * 0.004) * 0.5 + 0.5; // Oscillates 0..1

        // NEW: Use different opacity ranges based on whether it's a secondary highlight
        const baseOpacity = this.userData.isSecondary ? 0.0 : 0.3;
        const opacityRange = this.userData.isSecondary ? 0.1 : 0.7;
        const osc = baseOpacity + opacityRange * sineWave;

        const pulse = 1.002 + 0.05 * Math.sin(now * 0.002);

        this.material.opacity = osc;

        const g = this.userData.grow ?? 0;
        this.scale.set(
            this.userData.baseWidth * g * pulse,
            1,
            this.userData.baseDepth * g * pulse
        );
    };
}

function stopHighlightPulse(targetHighlight) {
    if (!targetHighlight) return;

    if (targetHighlight.userData.animEpoch !== MC.animation._accordionEpoch) return;

    targetHighlight.userData.pulsing = false;
    delete targetHighlight.onBeforeRender; // restore prototype method; don't shadow with null


    // Freeze at its final (non-pulsed) scale
    const g = targetHighlight.userData.grow ?? 0;
    const bw = targetHighlight.userData.baseWidth ?? 1;
    const bd = targetHighlight.userData.baseDepth ?? 1;
    targetHighlight.scale.set(bw * g, 1, bd * g);
    // In stopHighlightPulse() function:
    // Keep secondary rings transparent even when frozen/selected
    if (targetHighlight.userData.isSecondary) {
        targetHighlight.material.opacity = 0.3; // Or whatever transparency you want
    } else {
        targetHighlight.material.opacity = 1.0; // Primary rings keep full opacity
    }
}


function ensureReactionLabelCSS() {
    if (document.getElementById('reactionLabelCSS')) return;
    const style = document.createElement('style');
    style.id = 'reactionLabelCSS';
    style.textContent = `
    .reactionLabel {
      display: inline-block;
      pointer-events: auto;
      overflow: visible;
      line-height: 0;
      vertical-align: top;
      background: transparent;
      border-radius: 4px;
      z-index: 0; /* baseline; renderer will overwrite inline per frame */
    }

    /* IMPORTANT: override renderer's inline z-index while hovered */
    .reactionLabel:hover {
      z-index: 2147483647 !important;
      background: rgba(0,0,0,1.0);
    }

    .reactionLabel__content {
      box-sizing: border-box;
      display: inline-block;
      padding: 3px 6px;
      border-radius: 4px;
      background: rgba(0,0,0,1.0);
      border: 1px solid;
      font-family: 'Play' !important;
      font-size: 10px;
      line-height: 1em;
      white-space: nowrap;
      text-align: center;
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      transform-origin: center center;
      transition: transform 0.2s ease;
      will-change: transform;
      backface-visibility: hidden;
    }

    .reactionLabel:hover .reactionLabel__content {
      transform: scale(1.5);
      box-shadow: 0 2px 6px rgba(0,0,0,0.6);
      background: rgba(0,0,0,1.0);
    }

    /* SHOW FULL TEXT ON HOVER — reactions */
.reactionLabel:hover .reactionLabel__content {
  white-space: normal;         /* allow wrapping */
  max-width: none;             /* remove width clamp */
  overflow: visible;           /* let it render out if needed */
  text-overflow: clip;         /* no ellipsis while hovered */
  overflow-wrap: anywhere;     /* break long tokens if needed */
}

  `;
    document.head.appendChild(style);
}





// Global, reusable label map: reactionId -> CSS2DObject
if (!MC.labels._reactionLabels) MC.labels._reactionLabels = new Map();

/**
 * Create (or reuse) a CSS2D label for a given reaction
 */
function getOrCreateReactionLabel(reactionId, reactionName, labelColor = null) {
    ensureReactionLabelCSS();

    let entry = MC.labels._reactionLabels.get(reactionId);
    if (!entry) {
        const div = document.createElement('div');
        div.className = 'reactionLabel';

        const inner = document.createElement('div');
        inner.className = 'reactionLabel__content';

        // Apply the color if provided (kept on parent so existing code keeps working)
        if (labelColor) {
            div.style.color = labelColor;
            div.style.border = `1px solid ${labelColor}`;
        }

        // Set content (name + optional description)
        if (MC.data.reactionsDescription && MC.data.reactionsDescription[reactionId.slice(0, 6)]) {
            inner.innerHTML = reactionName + " X:" + allReactionsXZ[reactionName][0] + " Z:" + allReactionsXZ[reactionName][1] + "<br>" + MC.data.reactionsDescription[reactionId.slice(0, 6)];
        } else {
            inner.textContent = reactionName + " X:" + allReactionsXZ[reactionName][0] + " Z:" + allReactionsXZ[reactionName][1];
        }

        div.appendChild(inner);

        // === NEW: Add click handler to toggle reaction selection ===
        // Use pointerdown instead of click for more reliable detection
        div.style.pointerEvents = 'auto'; // Explicitly enable on this element
        div.style.cursor = 'pointer'; // Visual feedback

        div.addEventListener('pointerdown', function (evt) {
            evt.preventDefault();
            evt.stopPropagation();



            console.log('Reaction label clicked:', reactionId); // Debug log

            // Get the fancytree instance
            const tree = $("#sceneGraphTree").fancytree("getTree");
            if (!tree) {
                console.warn('Tree not found');
                return;
            }

            // Find all nodes matching this reaction ID
            const nodes = tree.findAll(reactionId);
            if (!nodes.length) {
                console.warn('No nodes found for:', reactionId);
                return;
            }


            const n = nodes[0];
            _applySelection(tree, [n], _clickMode(evt)); // Shift adds, Alt removes, else only it
            n.render();         // immediate UI refresh
            highlightElement(n.key, 'reaction', null, false);
            /*
            console.log('Found nodes:', nodes.length); // Debug log

            // Toggle checkbox state for ALL matched nodes
            for (let i = 0; i < nodes.length; i++) {
                const n = nodes[i];
                n.toggleSelected();
                n.render();
                highlightElement(n.key, 'reaction', null, false);
            }
*/

        }, { passive: false }); // passive: false allows preventDefault
        // === END NEW ===

        const label = new CSS2DObject(div);
        label.center.set(0.5, 0.5); // Center anchor (unchanged)
        label.userData = { reactionId: reactionId };
        label.visible = false;

        labelsScene.add(label);
        entry = label;
        MC.labels._reactionLabels.set(reactionId, entry);

    } else {
        if (entry.element) {
            const content = entry.element.querySelector('.reactionLabel__content') || entry.element;

            // Keep your current text behavior
            if (MC.data.reactionsDescription && MC.data.reactionsDescription[reactionId.slice(0, 6)]) {
                content.innerHTML = reactionName + " X:" + allReactionsXZ[reactionName][0] + " Z:" + allReactionsXZ[reactionName][1] + "<br><span style='font-size:8px;'>" + MC.data.reactionsDescription[reactionId.slice(0, 6)].replace(";", ";<br>") + "</span>";
            } else {
                content.textContent = reactionName;
            }

            // Update styles if a new color is provided (still on parent)
            if (labelColor) {
                entry.element.style.color = labelColor;
                entry.element.style.border = `1px solid ${labelColor}`;
            }
        }

        if (!entry.parent) labelsScene.add(entry);
    }

    return entry;
}


/**
 * Update reaction label positions based on the current layout
 */
function updateReactionLabelPositions(highlightedRxSet, animatedYs, xScale, zScale) {
    if (MC.animation.MC_LABELS_OFF) return;
    if (!highlightedRxSet || highlightedRxSet.size === 0) return;

    // Hide all reaction labels first
    MC.labels._reactionLabels.forEach(label => {
        label.visible = false;
    });

    // For each highlighted reaction, position its label
    const _vennLblActive = !!(MC.ui.venn?.enabled && MC.ui.venn._membership);
    highlightedRxSet.forEach(reactionId => {
        // Find all instances of this reaction
        const instances = [];
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh && obj.userData && obj.userData.basePositions && obj.userData.rxIdList) {
                const posSource = (_vennLblActive && obj.userData.vennPositions) ? obj.userData.vennPositions : obj.userData.basePositions;
                const rxIdList = obj.userData.rxIdList;

                for (let i = 0; i < obj.count; i++) {
                    if (rxIdList[i] === reactionId) {
                        instances.push({
                            position: posSource[i].clone(),
                            mesh: obj,
                            index: i
                        });
                    }
                }
            }
        });

        if (instances.length === 0) return;

        // Calculate the middle Y of all instances (respecting animated Ys)
        const minY = Math.min(...instances.map(inst => animatedYs[Math.round(inst.position.y)] || inst.position.y));
        const maxY = Math.max(...instances.map(inst => animatedYs[Math.round(inst.position.y)] || inst.position.y));
        const middleY = (minY + maxY) / 2;

        // Use the X and Z position of the first instance
        const firstInstance = instances[0];
        const x = firstInstance.position.x * xScale;
        const z = firstInstance.position.z * zScale;

        // Compute the SAME hue you use for cubes/lines (previously: const hue = x * 3)
        const hue = x * (3 / xScale);                  // keep identical to your cube/line logic
        const labelColor = `hsl(${hue}, 80%, 70%)`;    // pastelized for readability on dark bg

        // Create/update the label with the computed color
        const label = getOrCreateReactionLabel(reactionId, reactionId, labelColor);
        if (!label) return;

        // Position the label to the right of the reaction column
        label.position.set(x + 1.5, middleY + 10, z);

        label.visible = true;
    });
}



// ──────────────────────────────────────────────────────────────
// CSS2D pathway labels (rounded rectangle + text)
// Insert this block immediately AFTER the end of startHighlightPulse()
// ──────────────────────────────────────────────────────────────
// Update the CSS styles for better label appearance
// ──────────────────────────────────────────────────────────────
// CSS2D pathway labels: match reaction label behavior on hover
// ──────────────────────────────────────────────────────────────
function ensurePathwayLabelCSS() {
    if (document.getElementById('pathwayLabelCSS')) return;
    const style = document.createElement('style');
    style.id = 'pathwayLabelCSS';
    style.textContent = `
  /* Shell: positioned by CSS2DRenderer. Keep layout-neutral (like reactions). */
  .pathwayLabel {
    display: inline-block;
    pointer-events: auto;
    overflow: visible;          /* allow scaled child to render out of bounds */
    line-height: 0;             /* remove baseline slack */
    vertical-align: top;
    background: transparent;
    border-radius: 20px;
    z-index: 0;                 /* baseline; renderer may set inline z-index */

    /* IMPORTANT:
       - Reserve a 1px border for the TOP "cap" only (the visual cue you tint in JS).
       - Sides/bottom are transparent, so no double-border around the content.
    */
    border: 1px solid transparent;
  }

  /* Float on top while hovered (same trick as reactionLabel) */
  .pathwayLabel:hover {
    z-index: 2147483647 !important;
    background: transparent; /* keep shell neutral; content handles hover bg */
  }

  /* Inner content: mirrors .reactionLabel__content */
  .pathwayLabel__content {
    box-sizing: border-box;
    display: inline-block;
    padding: 3px 6px;
    border-radius: 20px;
    background: rgba(0,0,0,0.5);
    border: 1px solid;                 /* your code may tint borders elsewhere */
    font-family: 'Play' !important;
    font-size: 10px;
    line-height: 1em;
    white-space: nowrap;
    text-align: center;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    transform-origin: center center;
    transition: transform 0.2s ease;
    will-change: transform;
    backface-visibility: hidden;
  }

  /* Hover scale & emphasis, matching reactions */
  .pathwayLabel:hover .pathwayLabel__content {
    transform: scale(1.5);
    /*box-shadow: 0 2px 6px rgba(0,0,0,0.0);*/
    background: rgba(0,0,0,1.0);
  }

  /* SHOW FULL TEXT ON HOVER — pathways */
.pathwayLabel:hover .pathwayLabel__content {
  white-space: normal;
  max-width: none;
  overflow: visible;
  text-overflow: clip;
  overflow-wrap: anywhere;
}

`;

    document.head.appendChild(style);
}


// Global, reusable label map: pathwayIndex -> CSS2DObject
if (!MC.labels._pathwayLabels) MC.labels._pathwayLabels = new Map();

/**
 * Create (or reuse) a CSS2D label for a given pathway index.
 * The element is added to labelsScene and made visible.
 */
const LABEL_OFFSET = 1; // Distance from the pathway plane edge
const LABEL_MIN_DISTANCE = 8; // Minimum vertical distance between labels to prevent overlap

/////////////////////////////////////////////////////
// ──────────────────────────────────────────────────────────────
// CSS2D "leader" — fixed 50px horizontal line from pathway edge
// ──────────────────────────────────────────────────────────────
function ensurePathwayLeaderCSS() {
    if (document.getElementById('pathwayLeaderCSS')) return;
    const style = document.createElement('style');
    style.id = 'pathwayLeaderCSS';
    style.textContent = `
      .pathwayLeader {
        width: 50px;        /* fixed screen-space length */
        height: 0;
        border-top: 1px solid #ffffff;
        opacity: 0.9;
        pointer-events: none;
        position: relative;
        z-index: 2;
      }
    `;
    document.head.appendChild(style);
}

// Global, reusable leader map: pathwayIndex -> CSS2DObject
if (!MC.labels._pathwayLeaders) MC.labels._pathwayLeaders = new Map();

/**
 * Create (or reuse) a 50px horizontal CSS2D leader starting at the pathway edge.
 * The leader is anchored to its start point; on "left" it extends to the left,
 * on "right" it extends to the right in screen pixels (CSS2D).
 *
 * @param {number} pathwayIndex
 * @param {boolean} isPrimary
 * @param {"left"|"right"} side  Defaults to "right"
 */
function getOrCreatePathwayLeader(pathwayIndex, isPrimary, side = "right") {
    ensurePathwayLeaderCSS();

    let entry = MC.labels._pathwayLeaders.get(pathwayIndex);
    if (!entry) {
        const div = document.createElement('div');
        div.className = 'pathwayLeader';
        const leader = new CSS2DObject(div);
        // Anchor to line start: right side uses (0, 0.5), left side uses (1, 0.5)
        leader.center.set(side === "right" ? 0 : 1, 0.5);
        leader.userData = { originalIndex: pathwayIndex, side };
        labelsScene.add(leader);
        MC.labels._pathwayLeaders.set(pathwayIndex, leader);
        entry = leader;
    } else if (entry.userData.side !== side) {
        // If you change side later, keep the anchor consistent
        entry.userData.side = side;
        entry.center.set(side === "right" ? 0 : 1, 0.5);
    }

    // Tint to match your highlight scheme (red primary, green secondary)
    if (entry.element) {
        entry.element.style.borderTopColor = isPrimary ? '#ff8f8f' : '#7bff7b';
    }

    entry.visible = true;
    return entry;
}


function getPathwayPlaneBaseWidth() {
    if (MC.settings._pathwayPlaneBaseWidth != null) return MC.settings._pathwayPlaneBaseWidth;
    const geo = MC.scene.allPathwaysMesh?.geometry;
    if (geo) {
        if (!geo.boundingBox) geo.computeBoundingBox();
        const bb = geo.boundingBox;
        if (bb) {
            MC.settings._pathwayPlaneBaseWidth = (bb.max.x - bb.min.x); // geometry-space width
            return MC.settings._pathwayPlaneBaseWidth;
        }
    }
    // Fallback to previous assumption
    MC.settings._pathwayPlaneBaseWidth = 101;
    return MC.settings._pathwayPlaneBaseWidth;
}


// ──────────────────────────────────────────────────────────────
// Label-at-leader-end helpers (non-breaking, additive)
// ──────────────────────────────────────────────────────────────
function ensurePathwayLabelInnerCSS() {
    if (document.getElementById('pathwayLabelInnerCSS')) return;
    const style = document.createElement('style');
    style.id = 'pathwayLabelInnerCSS';
    style.textContent = `
      .pathwayLabelInner {
        display: inline-block;         /* so translateX works as expected */
        will-change: transform;
      }
    `;
    document.head.appendChild(style);
}

/**
 * Ensure a stable inner wrapper on a pathway label element so we can apply a
 * per-frame pixel translate without fighting CSS2DRenderer's transform.
 * Returns the inner element.
 */
function ensureLabelHasInner(labelDiv) {
    ensurePathwayLabelInnerCSS();
    if (!labelDiv) return null;

    // Already has one?
    let inner = labelDiv.querySelector('.pathwayLabelInner');
    if (inner) return inner;

    inner = document.createElement('div');
    inner.className = 'pathwayLabelInner';

    // Move all current children into the inner wrapper
    const kids = Array.from(labelDiv.childNodes);
    for (const n of kids) inner.appendChild(n);
    labelDiv.appendChild(inner);

    return inner;
}

// ──────────────────────────────────────────────────────────────
// Place pathway labels at the far end of their leaders (screen px)
// Offsets the WHOLE label element using CSS margins.
// ──────────────────────────────────────────────────────────────
function attachLabelsToLeaderEnds(activeLabels, activeLeaders, gapPx = 6) {
    if (!activeLabels || !activeLeaders) return;

    for (const [idx, labelObj] of activeLabels.entries()) {
        const leader = activeLeaders.get(idx);
        if (!leader || !leader.element || !labelObj || !labelObj.element) continue;

        // 1) Anchor the label root exactly where the leader starts (the plane edge)
        labelObj.position.copy(leader.position);
        labelObj.updateMatrixWorld(true);

        // 2) Compute pixel offset = leader length + small gap
        const leaderPx = leader.element.offsetWidth ||
            parseFloat(getComputedStyle(leader.element).width) || 50;
        const offsetPx = leaderPx + gapPx;

        // 3) Put the label on the correct side and push it OUTWARD by offsetPx
        const side = (leader.userData && leader.userData.side === 'left') ? 'left' : 'right';

        // Reset any previous offsets/transforms so we don't accumulate
        const el = labelObj.element;
        el.style.marginLeft = '0px';
        el.style.marginRight = '0px';
        // If you kept the previous inner-wrapper version, neutralize it:
        const legacyInner = el.querySelector('.pathwayLabelInner');
        if (legacyInner) legacyInner.style.transform = '';

        if (side === 'right') {
            // Anchor label's LEFT edge at the pathway edge, then push to the right.
            labelObj.center.set(0, 0.5);
            el.style.marginLeft = offsetPx + 'px';
        } else {
            // Anchor label's RIGHT edge at the pathway edge, then push to the left.
            labelObj.center.set(1, 0.5);
            el.style.marginLeft = (-offsetPx) + 'px';
        }
    }
}


// ──────────────────────────────────────────────────────────────
// Minimal-overlap solver for pathway labels (two-pass, base reset):
//  • Always reset each leader to its CSS base width before solving.
//  • Pass 1: choose side + minimal width to avoid overlaps.
//  • Re-anchor if side changed, then re-snap margins.
//  • Pass 2: run again on final anchors to SHRINK to the minimum.
// Also clamps by viewport so leaders never push labels off-screen.
// Touches only: leader.element.style.width, leader.userData.side/baseWidth,
//               leader.center, label.center, label.element.style.marginLeft.
// ──────────────────────────────────────────────────────────────
function layoutPathwayLabelsMinimal(
    activeLabels,
    activeLeaders,
    transforms, animatedYs, xScale, yScale, zScale,
    {
        gapPx = 6,
        marginPx = 2,
        maxExtraPx = 360,       // local growth cap
        viewportPaddingPx = 16  // keep some air from screen edges
    } = {}
) {
    if (!activeLabels || !activeLeaders || !activeLabels.size) return;

    const vOverlap = (a, b, m = marginPx) =>
        !(a.bottom + m <= b.top || a.top >= b.bottom + m);

    function applyAndRect(label, leader, side, width) {
        leader.userData.side = side;
        leader.center.set(side === 'right' ? 0 : 1, 0.5);
        label.center.set(side === 'right' ? 0 : 1, 0.5);
        leader.element.style.width = width + 'px';
        label.element.style.marginLeft =
            (side === 'right' ? (width + gapPx) : (-width - gapPx)) + 'px';
        return label.element.getBoundingClientRect();
    }

    // IMPORTANT: read the CSS base width (50px in your stylesheet) once,
    // ignoring any previous inline width extensions.
    function baseLeaderWidth(leader) {
        if (!leader.userData) leader.userData = {};
        if (leader.userData.baseWidth != null) return leader.userData.baseWidth;

        const el = leader.element;
        const prev = el.style.width;     // save inline width (might be huge)
        el.style.width = '';             // clear inline to read CSS default
        const cssW = parseFloat(getComputedStyle(el).width) || 50;
        el.style.width = prev;           // restore
        leader.userData.baseWidth = cssW;
        return cssW;
    }

    function minimalExtraToClear(side, rect, placedRects, m = marginPx) {
        let needExtra = 0;
        for (const r of placedRects) {
            if (!vOverlap(rect, r, m)) continue;
            if (side === 'right') {
                const d = (r.right + m) - rect.left; // push right so left > r.right+m
                if (d > needExtra) needExtra = d;
            } else {
                const d = rect.right - (r.left - m); // push left so right < r.left-m
                if (d > needExtra) needExtra = d;
            }
        }
        return Math.max(0, needExtra);
    }

    // Hard cap so labels never go off-screen
    function viewportMaxWidth(side, leaderRect, labelWidth, vw, pad, gap, m) {
        const leftEdge = pad;
        const rightEdge = vw - pad;
        if (side === 'right') {
            // label sits to the right of leader.left
            return Math.max(0, rightEdge - leaderRect.left - gap - m - labelWidth);
        } else {
            // label sits to the left of leader.right
            return Math.max(0, leaderRect.right - leftEdge - gap - m - labelWidth);
        }
    }

    function sortedItems() {
        const arr = [];
        for (const [idx, label] of activeLabels.entries()) {
            const leader = activeLeaders.get(idx);
            if (!leader || !leader.element || !label || !label.element) continue;
            arr.push({ idx, label, leader });
        }
        arr.sort((a, b) =>
            a.label.element.getBoundingClientRect().top -
            b.label.element.getBoundingClientRect().top
        );
        return arr;
    }

    // Try to place one label on a side with the *minimal* width needed.
    function attempt(side, label, leader, placedRects, vw) {
        const baseW = baseLeaderWidth(leader);         // reset baseline (CSS)
        let width = baseW;

        // Reset leader to base before measuring (critical to allow shrinking)
        let rect = applyAndRect(label, leader, side, width);

        // Viewport clamp bound for this side
        const leaderRect = leader.element.getBoundingClientRect();
        const labelW = label.element.getBoundingClientRect().width;
        const hardMax = Math.min(
            baseW + maxExtraPx,
            viewportMaxWidth(side, leaderRect, labelW, vw, viewportPaddingPx, gapPx, marginPx)
        );

        // If base already violates clamp, stick to clamp
        if (width > hardMax) {
            width = hardMax;
            rect = applyAndRect(label, leader, side, width);
        }

        // Tighten to the minimal width that clears already-placed labels
        // (a couple of refinement steps suffice; function is monotonic).
        for (let k = 0; k < 3; k++) {
            const extra = minimalExtraToClear(side, rect, placedRects, marginPx);
            if (extra <= 0) break;
            if (width + extra > hardMax) {
                // cannot place without exceeding clamp → mark as not ok
                return { ok: false, side, width: hardMax + 1, rect };
            }
            width += extra;
            rect = applyAndRect(label, leader, side, width);
        }
        return { ok: true, side, width, rect };
    }

    function solveOnce() {
        const items = sortedItems();
        const placedRects = [];
        const vw = document.documentElement.clientWidth || window.innerWidth || 1920;
        let anySideChanged = false;

        for (const { label, leader } of items) {
            const preferred = (leader.userData && leader.userData.side === 'left') ? 'left' : 'right';
            const opposite = preferred === 'right' ? 'left' : 'right';

            const a = attempt(preferred, label, leader, placedRects, vw);
            const b = attempt(opposite, label, leader, placedRects, vw);

            // Choose feasible shortest (prefer preferred on ties)
            let choice = null;
            if (a.ok && b.ok) choice = (a.width <= b.width) ? a : b;
            else if (a.ok) choice = a;
            else if (b.ok) choice = b;
            else choice = a.width < b.width ? a : b; // both infeasible → pick smaller cap

            if (leader.userData.side !== choice.side) anySideChanged = true;

            // Apply final choice (ensures element styles match)
            applyAndRect(label, leader, choice.side, choice.width);
            placedRects.push(choice.rect);
        }
        return anySideChanged;
    }

    // PASS 1 — decide side + minimal width
    const changed = solveOnce();

    // If any side changed, re-anchor leaders to the plane edge and re-snap labels
    if (changed) {
        updatePathwayLeaderPositions(activeLeaders, transforms, animatedYs, xScale, yScale, zScale);
        attachLabelsToLeaderEnds(activeLabels, activeLeaders, gapPx);
    }

    // PASS 2 — run again on final anchors to SHRINK to the minimum
    solveOnce();
}



/**
 * Position leaders each frame so they remain next to their pathway even while
 * the accordion animates. Uses animatedYs[idx] * yScale to stay vertically accurate.
 */
function updatePathwayLeaderPositions(activeLeaders, pathwaysTransforms, animatedYs, xScale, yScale, zScale) {
    if (!activeLeaders || !activeLeaders.size) return;

    for (const [idx, leader] of activeLeaders.entries()) {
        const t = pathwaysTransforms[idx];
        if (!t) continue;

        // Half width of the pathway plane converted to *world* units
        const baseW = getPathwayPlaneBaseWidth();        // geometry-space width
        const halfW = (baseW * t.scale.x * xScale) / 2;  // include instance scale AND global xScale
        const cx = t.pos.x * xScale;

        // Edge X (exact plane edge)
        const xEdge = (leader.userData.side === "right") ? (cx + halfW) : (cx - halfW);

        // Critical bit for the accordion: apply the current Y scale
        const y = (animatedYs[idx] ?? 0) * yScale;
        const z = t.pos.z * zScale;

        leader.position.set(xEdge, y, z);
    }
}

/**
 * Per-frame: flip visible pathway leaders to the camera-facing edge of their
 * pathway plane. Ensures labels never overlap their own plane during orbit.
 */
const _lsfc_camLocal = new THREE.Vector3();
function _updateLeaderSidesForCamera() {
    const leaders = MC.labels._pathwayLeaders;
    const labels = MC.labels._pathwayLabels;
    if (!leaders?.size || !camera) return;
    const transforms = MC.scene.pathwaysTransforms;
    if (!transforms?.length) return;

    const xScale = MC.settings.currentScaleX || 1;
    const yScale = MC.settings.currentScaleY || 1;
    const zScale = MC.settings.currentScaleZ || 1;
    const baseW = getPathwayPlaneBaseWidth();
    let anyChanged = false;

    for (const [idx, leader] of leaders.entries()) {
        if (!leader.visible) continue;
        const t = transforms[idx];
        if (!t) continue;

        const cx = t.pos.x * xScale;
        // Camera X relative to pathway center → choose the facing edge
        const camX = camera.position.x;
        const wantSide = (camX >= cx) ? 'right' : 'left';

        if (leader.userData.side === wantSide) continue;

        // Flip side
        leader.userData.side = wantSide;
        leader.center.set(wantSide === 'right' ? 0 : 1, 0.5);

        const halfW = (baseW * t.scale.x * xScale) / 2;
        const xEdge = (wantSide === 'right') ? (cx + halfW) : (cx - halfW);
        const y = leader.position.y; // keep current animated Y
        const z = t.pos.z * zScale;
        leader.position.set(xEdge, y, z);

        anyChanged = true;
    }

    // Re-snap labels to the new leader ends
    if (anyChanged && labels?.size) {
        attachLabelsToLeaderEnds(labels, leaders, 6);
    }

    // Resolve overlaps between ALL visible labels (pathway + reaction)
    _resolveOverlappingLabels();
}

/**
 * Per-frame: spread pathway labels diagonally so nothing overlaps.
 * Reaction labels are immovable obstacles. Pathway labels shift vertically
 * and their leaders rotate to form diagonal connectors. Labels are clamped
 * to the canvas bounds.
 */
function _resolveOverlappingLabels() {
    const leaders = MC.labels._pathwayLeaders;
    const labels = MC.labels._pathwayLabels;
    if (!leaders?.size || !labels?.size) return;

    const margin = 4, gapPx = 6, baseLen = 50;
    const canvasRect = metadagPanel?._contentEl?.getBoundingClientRect();
    if (!canvasRect) return;

    // 1. Collect reaction labels as immovable obstacles
    const obstacles = [];
    if (MC.labels._reactionLabels) {
        for (const [, rl] of MC.labels._reactionLabels) {
            if (!rl.visible || !rl.element) continue;
            obstacles.push(rl.element.getBoundingClientRect());
        }
    }

    // 2. Collect visible pathway labels
    const items = [];
    for (const [, label] of labels) {
        if (!label.visible || !label.element) continue;
        const leader = leaders.get(label.userData?.originalIndex);
        if (!leader?.visible || !leader?.element) continue;
        items.push({ label, leader });
    }
    if (!items.length) return;

    // 3. Reset to horizontal baseline
    for (const { label, leader } of items) {
        label.element.style.marginTop = '0px';
        leader.element.style.transform = '';
        leader.element.style.transformOrigin = '';
        leader.element.style.width = baseLen + 'px';
        const side = leader.userData?.side || 'right';
        label.element.style.marginLeft =
            (side === 'right' ? (baseLen + gapPx) : (-baseLen - gapPx)) + 'px';
    }

    // Sort by screen Y (top to bottom)
    items.sort((a, b) =>
        a.label.element.getBoundingClientRect().top -
        b.label.element.getBoundingClientRect().top);

    // 4. Greedy placement — shift labels vertically to avoid overlaps
    const placed = [...obstacles];
    for (const { label, leader } of items) {
        const side = leader.userData?.side || 'right';
        let dy = 0;
        let rect = label.element.getBoundingClientRect();

        for (let tries = 0; tries < 8; tries++) {
            let worst = null;
            for (const pr of placed) {
                if (rect.bottom + margin <= pr.top || rect.top >= pr.bottom + margin) continue;
                if (rect.right + margin <= pr.left || rect.left >= pr.right + margin) continue;
                if (!worst || pr.bottom > worst.bottom) worst = pr;
            }
            if (!worst) break;
            // Push below the overlapping rect
            dy += worst.bottom + margin - rect.top + 1;
            label.element.style.marginTop = dy + 'px';
            rect = label.element.getBoundingClientRect();
        }

        // Clamp: if label exceeds canvas bottom, flip to above
        if (rect.bottom > canvasRect.bottom - 6) {
            dy = -(rect.height + margin + 4);
            label.element.style.marginTop = dy + 'px';
            rect = label.element.getBoundingClientRect();
            // If still overlapping after flip, try upward stacking
            for (let tries = 0; tries < 4; tries++) {
                let worst = null;
                for (const pr of placed) {
                    if (rect.bottom + margin <= pr.top || rect.top >= pr.bottom + margin) continue;
                    if (rect.right + margin <= pr.left || rect.left >= pr.right + margin) continue;
                    if (!worst || pr.top < worst.top) worst = pr;
                }
                if (!worst) break;
                dy -= rect.bottom + margin - worst.top + 1;
                label.element.style.marginTop = dy + 'px';
                rect = label.element.getBoundingClientRect();
            }
        }

        // 5. Rotate leader to form diagonal connector
        if (Math.abs(dy) > 2) {
            const lineLen = Math.sqrt(baseLen * baseLen + dy * dy);
            const angleDeg = side === 'right'
                ? Math.atan2(dy, baseLen) * (180 / Math.PI)
                : Math.atan2(-dy, baseLen) * (180 / Math.PI);
            leader.element.style.width = lineLen + 'px';
            leader.element.style.transformOrigin = side === 'right' ? '0% 50%' : '100% 50%';
            leader.element.style.transform = `rotate(${angleDeg}deg)`;
        }

        placed.push(rect);
    }
}

/////////////////////////////////////////////////////

function getOrCreatePathwayLabel(pathwayIndex, pathwayName) {
    ensurePathwayLabelCSS();

    let entry = MC.labels._pathwayLabels.get(pathwayIndex);
    if (!entry) {
        // Parent container matches .reactionLabel structure
        const div = document.createElement('div');
        div.className = 'pathwayLabel';

        // Inner content: this is what scales on hover (like .reactionLabel__content)
        const inner = document.createElement('div');
        inner.className = 'pathwayLabel__content';

        // Name + optional description (keep your existing keying logic)
        const descKey = pathwayName ? pathwayName.slice(0, 5) : null;
        if (MC.data.pathwaysDescription && descKey && MC.data.pathwaysDescription[descKey]) {
            inner.innerHTML = pathwayName + "<br>" + MC.data.pathwaysDescription[descKey];
        } else {
            inner.textContent = pathwayName ?? "";
        }

        div.appendChild(inner);

        const label = new CSS2DObject(div);
        label.center.set(0, 0.5);                 // keep your left-center anchor
        label.userData = { originalIndex: pathwayIndex };

        labelsScene.add(label);
        entry = label;
        MC.labels._pathwayLabels.set(pathwayIndex, entry);

    } else {
        // Update existing element content safely
        if (entry.element) {
            const inner = entry.element.querySelector('.pathwayLabel__content') || entry.element;
            const descKey = pathwayName ? pathwayName.slice(0, 5) : null;

            if (MC.data.pathwaysDescription && descKey && MC.data.pathwaysDescription[descKey]) {
                inner.innerHTML = pathwayName + "<br>" + MC.data.pathwaysDescription[descKey];
            } else {
                inner.textContent = pathwayName ?? "";
            }
        }
        if (!entry.parent) labelsScene.add(entry);
    }

    entry.visible = true;
    return entry;
}



function updatePathwayLabelPositions(activeLabels, pathwaysTransforms, animatedYs, xScale, yScale, zScale, primaryIdx, secondaryPathwayIndices, selectedPrimaryIdxSet = new Set()) {
    if (!activeLabels.size) return;

    const labels = Array.from(activeLabels.entries());
    const placedLabels = [];

    // Sort labels by their Y position (lowest first)
    labels.sort(([idxA], [idxB]) => animatedYs[idxA] - animatedYs[idxB]);

    for (const [idx, label] of labels) {
        const t = pathwaysTransforms[idx];
        if (!t) continue;

        // Calculate base position (left side) using *current* scale on both center and half-width
        const baseX = (t.pos.x * xScale) - ((101 * t.scale.x * xScale) / 2) - LABEL_OFFSET;
        const baseY = animatedYs[idx] * yScale;  // keep Y consistent with accordion & scale
        const baseZ = t.pos.z * zScale;

        let finalY = baseY;

        // Check for overlaps with already placed labels
        if (placedLabels.length > 0) {
            const lastLabel = placedLabels[placedLabels.length - 1];
            const minY = lastLabel.y + LABEL_MIN_DISTANCE;

            if (finalY < minY) {
                finalY = minY;
            }

            // Also check if we're too close to the label above
            for (let i = placedLabels.length - 2; i >= 0; i--) {
                const otherLabel = placedLabels[i];
                if (Math.abs(finalY - otherLabel.y) < LABEL_MIN_DISTANCE) {
                    finalY = otherLabel.y + LABEL_MIN_DISTANCE;
                    break;
                }
            }
        }

        // Set the final position
        label.position.set(baseX, finalY, baseZ);

        // Store for overlap checking
        placedLabels.push({
            y: finalY,
            label: label,
            index: idx
        });

        // Style based on pathway type
        if (idx === primaryIdx || (selectedPrimaryIdxSet && selectedPrimaryIdxSet.has(idx))) {
            // Primary pathway label (red accent) …

            if (label.element) {
                const content = label.element.querySelector('.pathwayLabel__content');
                if (content) {
                    content.style.background = 'rgba(0, 0, 0, 1.0)';
                    content.style.border = "1px solid #ff8f8f";
                    content.style.color = '#ff8f8f';
                    content.style.fontSize = '11px';
                    content.style.padding = '10px';
                }
            }

        } else if (secondaryPathwayIndices.includes(idx)) {
            // Secondary pathway label (green accent) — style the INNER content
            if (label.element) {
                const content = label.element.querySelector('.pathwayLabel__content');
                if (content) {
                    content.style.background = 'rgba(0, 0, 0, 1.0)';
                    content.style.border = "1px solid #44ff88";
                    content.style.color = '#44ff88';
                    content.style.fontSize = '10px';
                    content.style.padding = '10px';
                }
            }

        } else {
            // Regular pathway label — style the INNER content
            if (label.element) {
                const content = label.element.querySelector('.pathwayLabel__content');
                if (content) {
                    content.style.background = 'rgba(0, 0, 0, 1.0)';
                    content.style.borderColor = 'rgba(255, 255, 255, 0.35)';
                    content.style.color = '#ccf';
                    content.style.fontSize = '8px';
                }
            }

        }
    }
}


// ──────────────────────────────────────────────────────────────
// Reaction pulsing helpers (continuous ping-pong, epoch-scoped)
// ──────────────────────────────────────────────────────────────

function _attachReactionPulseOBR(instanceMesh, epoch, indicesSet) {
    // Preserve any previous onBeforeRender (we don't currently use it on reactions, but let's be safe)
    if (!instanceMesh.userData) instanceMesh.userData = {};
    instanceMesh.userData._prevOnBeforeRender = instanceMesh.onBeforeRender || null;
    instanceMesh.userData._pulseEpoch = epoch;
    instanceMesh.userData._pulseIndices = indicesSet;

    // Local dummy so we don't clash with your other dummies
    const _dummy = new THREE.Object3D();

    instanceMesh.onBeforeRender = function () {
        // Stop if epoch changed (new accordion / hover)
        if (MC.animation._accordionEpoch !== this.userData._pulseEpoch) return;

        // During the accordion tween, positions/matrices are already updated there.
        // We skip here while tween is active to avoid fighting writes.
        const grp = MC.scene.allReactionsInstancesMeshes;
        if (grp && grp.userData && grp.userData._inTween) return;

        // Continuous ping-pong 1..10 scale
        const now = performance.now();
        const pulseFactor = (Math.sin(now * 0.008) + 1) / 2; // 0..1
        const scale = 1.0 + 1.3 * pulseFactor;

        const xScale = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1;
        const yScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1;
        const zScale = (parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1) * (MC.data.autoScaleZ || 1);
        const basePositions = this.userData.basePositions; // you already fill this elsewhere
        if (!basePositions || !this.userData._pulseIndices || !MC.scene.pathwaysTransforms) return;

        // Recompute Y from current transforms so pulse stays glued after accordion settles
        const transforms = MC.scene.pathwaysTransforms;

        for (const i of this.userData._pulseIndices) {
            const p = basePositions[i];
            const pathwayIdx = Math.round(p.y);
            const T = transforms[pathwayIdx];
            if (!T) continue;

            _dummy.position.set(p.x * xScale, T.pos.y * yScale, p.z * zScale);
            _dummy.scale.set(scale, scale, scale);
            _dummy.updateMatrix();
            this.setMatrixAt(i, _dummy.matrix);
        }
        this.instanceMatrix.needsUpdate = true;
    };
}

function _detachReactionPulseOBR(instanceMesh) {
    if (!instanceMesh?.userData) return;
    const prev = instanceMesh.userData._prevOnBeforeRender || null;
    const indicesSet = instanceMesh.userData._pulseIndices;

    // Restore previous OBR (likely null)
    // Restore previous OBR (guard against null/undefined)
    if (typeof prev === 'function') {
        instanceMesh.onBeforeRender = prev;
    } else {
        delete instanceMesh.onBeforeRender; // fall back to prototype onBeforeRender
    }
    delete instanceMesh.userData._prevOnBeforeRender;

    delete instanceMesh.userData._pulseEpoch;
    delete instanceMesh.userData._pulseIndices;

    // Reset pulsed instances to scale=1 at current positions (no visual snap)
    const xScale = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1;
    const yScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1;
    const zScale = (parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1) * (MC.data.autoScaleZ || 1);
    const basePositions = instanceMesh.userData.basePositions;
    const transforms = MC.scene.pathwaysTransforms;
    if (!basePositions || !indicesSet || !transforms) return;

    const _dummy = new THREE.Object3D();
    for (const i of indicesSet) {
        const p = basePositions[i];
        const pathwayIdx = Math.round(p.y);
        const T = transforms[pathwayIdx];
        if (!T) continue;

        _dummy.position.set(p.x * xScale, T.pos.y * yScale, p.z * zScale);
        _dummy.scale.set(1, 1, 1);
        _dummy.updateMatrix();
        instanceMesh.setMatrixAt(i, _dummy.matrix);
    }
    instanceMesh.instanceMatrix.needsUpdate = true;
}

// ──────────────────────────────────────────────────────────────
// Map pathway NAME → pathway INDEX (via models + meshesMap)
// ──────────────────────────────────────────────────────────────
function nameToPathwayIndex(pwName) {
    // pathwayModels: [{ id, name/title, ... }], pathwaysMeshesMap: id → idx
    const models = MC.data.pathwayModels || [];
    const idByName = new Map();
    for (const m of models) {
        const n = (m && (m.name || m.title)) || null;
        if (n) idByName.set(n, m.id);
    }
    const id = idByName.get(pwName);
    if (id == null) return null;
    const idx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[id] : null;
    return (idx == null ? null : idx);
}

// ──────────────────────────────────────────────────────────────
// Collect pathway indices that contain a given reaction id
// by scanning currentProject children rows: [pathwayName, ?, reactionId]
// ──────────────────────────────────────────────────────────────
function pathwayIndicesForReaction(rxId) {
    const result = new Set();
    if (!rxId || !MC.data.currentProject) return result;

    // When Venn is active, restrict to selected samples so carrier pathways
    // from unselected samples are excluded.  Outside Venn: all-project (historical).
    const vennActive = !!(MC.ui.venn?.enabled && MC.ui.venn._membership);
    const selectedSet = vennActive ? new Set(MC.ui.venn.selectedSamples) : null;

    MC.data.currentProject.children.forEach(child => {
        if (selectedSet) {
            const sampleId = child.id || child.key;
            if (!selectedSet.has(sampleId)) return;
        }
        const rows = (child.children && child.children[0] && child.children[0].data) || [];
        rows.forEach(([pwName, , rx]) => {
            if (rx === rxId) {
                const idx = nameToPathwayIndex(pwName);
                if (idx != null) result.add(idx);
            }
        });
    });
    return result;
}

// ──────────────────────────────────────────────────────────────
// Canonical baseline of pathway Y's (never accumulates spacing)
// ──────────────────────────────────────────────────────────────
function ensurePathwaysBaseYs() {
    const trs = MC.scene.pathwaysTransforms || [];
    if (!MC.scene.pathwaysBaseYs || MC.scene.pathwaysBaseYs.length !== trs.length) {
        MC.scene.pathwaysBaseYs = new Float32Array(trs.length);
        for (let i = 0; i < trs.length; i++) {
            MC.scene.pathwaysBaseYs[i] = trs[i].pos.y; // capture current as baseline
        }
    }
}


function enableBloomForHighlightedObjects(highlightedRxSet, secondaryPathwayIndices) {
    // Enable bloom for reaction cubes (with null check)
    if (MC.scene.allReactionsInstancesMeshes) {
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh && obj.userData && obj.userData.basePositions) {
                const basePositions = obj.userData.basePositions;
                const rxIdList = obj.userData.rxIdList;

                // Check if any instance should bloom
                let hasHighlightedInstance = false;
                for (let i = 0; i < obj.count; i++) {
                    const rx = rxIdList[i];
                    if (highlightedRxSet.has(rx)) {
                        hasHighlightedInstance = true;
                        break;
                    }
                }

                if (hasHighlightedInstance) {
                    // Apply bloom material to the entire mesh
                    if (!materials[obj.uuid] || !materials[obj.uuid].bloomMaterial) {
                        materials[obj.uuid] = materials[obj.uuid] || {};
                        materials[obj.uuid].bloomMaterial = createBloomMaterial(obj.material);
                    }

                    // Add to bloom layer
                    obj.layers.enable(1);
                    obj.material = materials[obj.uuid].bloomMaterial;
                }
            }
        });
    }

    // Enable bloom for lines (with null check)
    if (MC.scene.allReactionsLines) {
        MC.scene.allReactionsLines.traverse(obj => {
            if (obj.isLineSegments && obj.userData && obj.userData.segmentInfo) {
                // Check if any segment should bloom
                let hasHighlightedSegment = false;
                const positionAttr = obj.geometry.attributes.position;
                const segmentInfo = obj.userData.segmentInfo;

                if (positionAttr && segmentInfo) {
                    for (let i = 0; i < segmentInfo.length; i++) {
                        const lineX = positionAttr.getX(i * 2);
                        const lineZ = positionAttr.getZ(i * 2);
                        const key = `${Math.round(lineX * 1000) / 1000}|${Math.round(lineZ * 1000) / 1000}`;

                        // Check if this line segment connects to a highlighted reaction
                        for (const rx of highlightedRxSet) {
                            const xz = MC.data.allReactionsXZ[rx];
                            if (xz) {
                                const rxKey = `${xz[0]}|${xz[1] * (parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1) * (MC.data.autoScaleZ || 1)}`;
                                if (key === rxKey) {
                                    hasHighlightedSegment = true;
                                    break;
                                }
                            }
                        }
                        if (hasHighlightedSegment) break;
                    }
                }

                if (hasHighlightedSegment) {
                    obj.layers.enable(1);

                    if (!materials[obj.uuid] || !materials[obj.uuid].bloomMaterial) {
                        materials[obj.uuid] = materials[obj.uuid] || {};
                        materials[obj.uuid].bloomMaterial = createBloomMaterial(obj.material);
                    }
                    obj.material = materials[obj.uuid].bloomMaterial;
                }
            }
        });
    }
}

function disableBloom() {
    // Disable bloom for all objects
    if (MC.scene.allReactionsInstancesMeshes) {
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) {
                obj.layers.disable(1);
                if (materials[obj.uuid] && materials[obj.uuid].originalMaterial) {
                    obj.material = materials[obj.uuid].originalMaterial;
                }
            }
        });
    }

    if (MC.scene.allReactionsLines) {
        MC.scene.allReactionsLines.traverse(obj => {
            if (obj.isLineSegments && materials[obj.uuid] && materials[obj.uuid].originalMaterial) {
                obj.layers.disable(1);
                obj.material = materials[obj.uuid].originalMaterial;
            }
        });
    }
}

// === COALESCED ACCORDION SCHEDULER ============================================
// New globals (on window):
// - __ACC_QUEUE: Map<pathwayUUID, {uuid,isOpening,duration,isSelect,hoveredReactionId}>
// - __ACC_RAF: requestAnimationFrame handle (0 when idle)
// - __ACC_LAST: Map<pathwayUUID, string> last processed signature to guard idempotence
if (!MC.animation.__ACC_QUEUE) MC.animation.__ACC_QUEUE = new Map();
if (!MC.animation.__ACC_LAST) MC.animation.__ACC_LAST = new Map();
if (!MC.animation.__ACC_RAF) MC.animation.__ACC_RAF = 0;

function animateAccordion(uuid, isOpening, duration = 500, isSelect, hoveredReactionId = null) {
    // Queue the latest request per pathway (last write wins)
    MC.animation.__ACC_QUEUE.set(uuid, { uuid, isOpening, duration, isSelect, hoveredReactionId });

    // Schedule one flush per frame
    if (!MC.animation.__ACC_RAF) {
        MC.animation.__ACC_RAF = requestAnimationFrame(() => {
            const queue = MC.animation.__ACC_QUEUE;
            MC.animation.__ACC_QUEUE = new Map();
            MC.animation.__ACC_RAF = 0;

            // Drain unique pathways once per frame
            queue.forEach((req) => {
                // Idempotence: if signature unchanged since last run, skip
                const sig = `${req.uuid}|${req.isOpening ? 1 : 0}|${req.isSelect ? 1 : 0}|${req.hoveredReactionId || ""}|${req.duration}`;
                const last = MC.animation.__ACC_LAST.get(req.uuid);
                if (last === sig) return;

                MC.animation.__ACC_LAST.set(req.uuid, sig);
                __animateAccordionCore(req.uuid, req.isOpening, req.duration, req.isSelect, req.hoveredReactionId);
            });
        });
    }
}


// ==============================================================================



function __animateAccordionCore(uuid, isOpening, duration = 500, isSelect, hoveredReactionId = null) {
    const __prof_t0_a = performance.now(); try {

        // ─────────────────────────────────────────────────────────────
        // EXISTING: Resolve target indices and early outs
        // ─────────────────────────────────────────────────────────────
        const mesh = MC.scene.allPathwaysMesh;
        const primaryIdx = MC.scene.pathwaysMeshesMap[uuid];
        if (primaryIdx == null) return;

        // ─────────────────────────────────────────────────────────────
        // NEW: Preserve selection when un-highlighting
        // If this call is an "unhighlight" (i.e., isOpening === false)
        // and the target is currently selected, we *skip* any visual
        // teardown so selected elements remain pulsing with labels,
        // leader lines, and their selection materials.
        //
        // This supports both:
        //  - pathway selections keyed by `uuid`
        //  - reaction selections keyed either by a composite string
        //    (e.g., "<pathwayId>|<sampleKey>|<reactionId>")
        //    or by searching a selection entry that starts with
        //    `${uuid}|` and ends with `|${hoveredReactionId}`.
        // No new helpers or globals are introduced.
        // ─────────────────────────────────────────────────────────────
        if (isOpening === false && !isSelect) {
            let __isSelected = false;

            if (Array.isArray(MC.selection.selection)) {
                // Case A: caller passed a composite uuid already (contains pipes)
                if (typeof uuid === 'string' && uuid.indexOf('|') !== -1) {
                    __isSelected = MC.selection.selection.includes(uuid);
                } else {
                    // Case B: reaction-specific unhighlight with separate reactionId
                    if (hoveredReactionId != null) {
                        __isSelected = MC.selection.selection.some(k =>
                            typeof k === 'string' &&
                            k.startsWith(uuid + '|') &&
                            k.endsWith('|' + hoveredReactionId)
                        );
                    }
                    // Case C: pathway-level selection (no reactionId)
                    if (!__isSelected) {
                        __isSelected = MC.selection.selection.some(k =>
                            (typeof k === 'string' && k === uuid) ||
                            (k && typeof k === 'object' && k.uuid === uuid && (k.reactionId == null))
                        );
                    }
                }
            }

            // If selected, bail out early: do NOT close accordion sections,
            // do NOT drop labels/leader lines, do NOT stop pulsing, and do NOT
            // lower materials for this target.
            if (__isSelected) {
                return;
            }
        }

        // ─────────────────────────────────────────────────────────────
        // ... keep your EXISTING logic below unchanged ...
        // (Accordion open/close animations, material fading for unselected,
        // highlight rings teardown for non-selected, labels/leader-lines off, etc.)
        // ─────────────────────────────────────────────────────────────

        if (!uuid) return;
        if (!window || typeof window !== 'object') return;

        const meshesMap = MC.scene.pathwaysMeshesMap;

        if (!meshesMap || typeof meshesMap !== 'object') return;
        if (!mesh) return;

        if (primaryIdx == null) return;

        // === Selection gate ==========================================================
        const pathwayUUID = uuid; // clarity
        const pathwaySelected = MC.selection._isPathwaySelected(pathwayUUID);
        const hasRxSelected = MC.selection._hasAnyReactionSelectedInPathway(pathwayUUID);
        const thisRxSelected = hoveredReactionId ? MC.selection._isReactionSelected(pathwayUUID, hoveredReactionId) : false;

        const keepOpen = !!(pathwaySelected || hasRxSelected || thisRxSelected);

        /*
        // If we are being asked to close (unhighlight) and this pathway is not “keepOpen”,
        // but there ARE selections elsewhere in the model, do nothing (let selections drive UI).
        if (!isOpening && !keepOpen) {
            if (typeof MC.selection._hasAnySelection === 'function' ? MC.selection._hasAnySelection() : false) {
                return; // Abort collapse; selected elements elsewhere will be reasserted by ui.js
            }
        }
*/


        // We'll drive visuals and targets with this:

        const effectiveOpen = !!(isOpening || keepOpen);



        // freezeAtMax: if we’re in a select operation OR the item is already selected, clamp pulses
        const freezeAtMax = !!(isSelect || keepOpen);

        const myEpoch = ++MC.animation._accordionEpoch;
        // Keep the real HOVER in charge of the highlight target.
        // Selection re-assertions should NOT steal _highlightIdx.
        if (effectiveOpen && (isOpening === true && isSelect !== true)) {
            MC.animation._highlightIdx = primaryIdx;
        }


        let highlightedRxSet = new Set();
        let secondaryPathwayIndices = [];

        // Treat reaction-hover ONLY for real hovers (not selection toggles)
        // 'hover' is true for both pathway hovers and reaction hovers
        const isHover = (isOpening === true && isSelect !== true);
        // Keep a separate flag that is true only when hovering a reaction
        const isReactionHover = isHover && !!hoveredReactionId;



        // Gather selected reactions (for this pathway), if any
        let selectedRxSet = null;
        if (MC.selection._selectionIndex) {
            selectedRxSet = new Set();
            for (const k of MC.selection._selectionIndex.keys()) {
                if (k.startsWith(`reaction|${uuid}|`)) {
                    const parts = k.split('|');
                    if (parts.length === 3) selectedRxSet.add(parts[2]);
                }
            }
        }




        // Add bloom effect when "effectively opening"
        if (effectiveOpen) {
            enableBloomForHighlightedObjects(highlightedRxSet, secondaryPathwayIndices);
        } else if (!(Array.isArray(MC.selection.selection) && MC.selection.selection.length)) {
            // Only disable bloom when nothing is selected globally
            disableBloom();
        }



        if (effectiveOpen) {
            if (isReactionHover && hoveredReactionId) {
                // Reaction highlight mode — MERGE hover with already-selected reactions in THIS pathway
                highlightedRxSet = new Set([hoveredReactionId]);

                // selectedRxSet is already built above for this pathway (keys like `reaction|${uuid}|${rid}`)
                if (selectedRxSet && selectedRxSet.size) {
                    for (const rid of selectedRxSet) highlightedRxSet.add(rid);
                }

                // Collect secondary carriers for ALL highlighted reactions (not just the hovered one)
                const carriers = new Set();
                highlightedRxSet.forEach(rid => {
                    const c = pathwayIndicesForReaction(rid);
                    c.delete(primaryIdx);   // keep primary separate
                    c.forEach(i => carriers.add(i));
                });
                secondaryPathwayIndices = Array.from(carriers);
            } else {
                // Pathway highlight mode
                const primaryPathwayName = MC.data.pathwayModels.find(m => m.id === uuid)?.name;

                // If some reactions in this pathway are *selected*, show exactly those.
                // Otherwise (e.g., pathway selected), show *all* reactions.
                if (selectedRxSet && selectedRxSet.size) {
                    highlightedRxSet = selectedRxSet;
                } else if (primaryPathwayName && MC.data.pathwayToReactionsMap[primaryPathwayName]) {
                    highlightedRxSet = MC.data.pathwayToReactionsMap[primaryPathwayName];
                }

                // Prune reactions explicitly unchecked while parent is selected
                if (highlightedRxSet && highlightedRxSet.size && MC.selection._selectionExclusions && MC.selection._selectionExclusions.size) {
                    for (const rid of MC.selection._selectionExclusions) {
                        // Keep explicitly selected reactions; drop only the unchecked ones
                        if (!selectedRxSet || !selectedRxSet.has(rid)) {
                            highlightedRxSet.delete(rid);
                        }
                    }
                }

                const seen = new Set();
                MC.data.pathwayModels.forEach((model) => {
                    const idxMesh = nameToPathwayIndex(model.name);
                    if (idxMesh == null || idxMesh === primaryIdx) return;
                    const secondaryReactions = MC.data.pathwayToReactionsMap[model.name];
                    if (!secondaryReactions) return;
                    for (const rx of secondaryReactions) {
                        if (highlightedRxSet.has(rx)) { seen.add(idxMesh); break; }
                    }
                });
                secondaryPathwayIndices = Array.from(seen);
            }
        }


        const xScale = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1;
        const yScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1;
        const zScale = (parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1) * (MC.data.autoScaleZ || 1);

        // Keep lines group scaling consistent with updateReactionsScale()
        if (MC.scene.allReactionsLines) {
            MC.scene.allReactionsLines.scale.set(xScale, yScale, zScale);
        }


        // Baseline that must never drift (captured once)
        ensurePathwaysBaseYs();
        const baseYs0 = MC.scene.pathwaysBaseYs;

        // Current Ys snapshot (we animate from here)
        const fromYs = MC.scene.pathwaysTransforms.map(t => t.pos.y);

        // Compute "open" target from the *baseline*, not from current
        const openYs = computeAccordionYs(baseYs0, primaryIdx, MC_UI.settingsGUIParameters.accordion_spacing || 0);

        const pathwayDummy = new THREE.Object3D();
        const reactionDummy = new THREE.Object3D();

        // Pathway/Reaction labels setup — do NOT hide labels that belong to selected items
        // Build selected pathway indices and selected reaction IDs once
        const _selPathIdx = new Set();
        const _selRxIds = new Set();

        if (MC.selection._selectionIndex && typeof MC.selection._selectionIndex.keys === 'function') {
            for (const k of MC.selection._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[puid] : null;
                    if (Number.isInteger(pidx)) _selPathIdx.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const pidx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[parts[1]] : null;
                        if (Number.isInteger(pidx)) _selPathIdx.add(pidx);
                        _selRxIds.add(parts[2]);
                    }
                }
            }
        }


        // Pathway labels setup (preserve selected)
        if (MC.labels._pathwayLabels) {
            MC.labels._pathwayLabels.forEach((lbl, idx) => {
                if (!_selPathIdx.has(idx)) lbl.visible = false;
            });
        }

        if (MC.labels._pathwayLeaders) {
            MC.labels._pathwayLeaders.forEach((leader, idx) => {
                if (!_selPathIdx.has(idx)) leader.visible = false;
            });
        }

        // Reaction labels setup (preserve selected)
        if (MC.labels._reactionLabels) {
            MC.labels._reactionLabels.forEach((label, rid) => {
                if (!_selRxIds.has(String(rid))) label.visible = false;
            });
        }

        // Collect indices to label for THIS pass (additive with selection via _selPathIdx)
        const _labelIndices = [];
        if (effectiveOpen) {
            if (MC.scene.pathwaysTransforms[primaryIdx]) _labelIndices.push(primaryIdx);
            secondaryPathwayIndices.forEach(idx => {
                if (MC.scene.pathwaysTransforms[idx]) _labelIndices.push(idx);
            });
        }
        // Also add any pre-selected pathway indices so their labels stay up
        _selPathIdx.forEach(idx => {
            if (MC.scene.pathwaysTransforms[idx]) _labelIndices.push(idx);
        });

        // --- Build GLOBAL selection sets early for UI (leaders+labels+reactions) ---
        // Keep previously selected primaries/leaders/labels styled while hovering others.
        const _selPrimaryIdxForUI = new Set();
        const _selRxGlobalForUI = new Set();
        if (MC.selection._selectionIndex && typeof MC.selection._selectionIndex.keys === 'function') {
            for (const k of MC.selection._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[puid] : null;
                    if (Number.isInteger(pidx)) _selPrimaryIdxForUI.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const pidx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[parts[1]] : null;
                        if (Number.isInteger(pidx)) _selPrimaryIdxForUI.add(pidx);
                        _selRxGlobalForUI.add(parts[2]);
                    }
                }
            }
        }
        const _primaryIdxSetForLabels = new Set(_selPrimaryIdxForUI);
        if (Number.isInteger(primaryIdx)) _primaryIdxSetForLabels.add(primaryIdx);

        // For rings: same union (hovered primary + all selected primaries)
        const _activePrimaryIdxForRings = new Set();
        if (Number.isInteger(primaryIdx)) _activePrimaryIdxForRings.add(primaryIdx);
        _selPrimaryIdxForUI.forEach(i => _activePrimaryIdxForRings.add(i));



        // Create/enable labels + leaders
        const _activeLabels = new Map();
        for (const idx of _labelIndices) {
            const name = MC.data.pathwayModels?.[idx]?.name ?? `Pathway ${idx}`;
            const lbl = getOrCreatePathwayLabel(idx, name);
            _activeLabels.set(idx, lbl);
        }

        const _activeLeaders = new Map();
        if (effectiveOpen) {
            for (const idx of _labelIndices) {
                const isPrimaryIdx = (idx === primaryIdx) || _selPrimaryIdxForUI.has(idx);
                const leader = getOrCreatePathwayLeader(idx, isPrimaryIdx, "right");
                _activeLeaders.set(idx, leader);
            }

        } else {
            if (MC.labels._pathwayLeaders) MC.labels._pathwayLeaders.forEach(l => { l.visible = false; });
        }



        // --- Primary & Secondary Highlight Setup ---
        // --- Primary & Secondary Highlight Setup (additive) ---
        const showPathwayHighlight = !!(
            isOpening ||
            pathwaySelected ||
            hasRxSelected ||
            thisRxSelected ||
            isReactionHover
        );

        // Build sets for primaries and secondaries we want visible simultaneously
        const _selPrimaryIdx = new Set();   // from global selection (pathways + parents of selected reactions)
        const _selRxGlobal = new Set();   // all selected reaction IDs (across all pathways)
        if (MC.selection._selectionIndex && typeof MC.selection._selectionIndex.keys === 'function') {
            for (const k of MC.selection._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[puid] : null;
                    if (Number.isInteger(pidx)) _selPrimaryIdx.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const pidx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[parts[1]] : null;
                        if (Number.isInteger(pidx)) _selPrimaryIdx.add(pidx);
                        _selRxGlobal.add(parts[2]);
                    }
                }
            }
        }

        // If this call should show a pathway highlight (hover/selected), include this primary too
        if (showPathwayHighlight && Number.isInteger(primaryIdx)) _selPrimaryIdx.add(primaryIdx);

        // 1) PRIMARY RINGS — draw one red ring per active primary
        if (MC.scene.primaryHighlightsPool) {
            // clear pool
            MC.scene.primaryHighlightsPool.children.forEach(h => { h.visible = false; h.userData.targetIdx = -1; });

            let used = 0;
            _activePrimaryIdxForRings.forEach((idx) => {
                const h = MC.scene.primaryHighlightsPool.children[used++];
                if (!h) return;
                const t = MC.scene.pathwaysTransforms[idx];
                if (!t) return;

                const baseWidth = (101 * t.scale.x * xScale) + 10;
                const baseDepth = ((MC.data.gridH || 101) * t.scale.y * zScale) + 10;

                h.visible = true;
                h.userData.targetIdx = idx;

                // Freeze selected primaries at max; the *currently hovered* primary (pathway OR reaction) pulses
                // Hovered primary pulses; previously-selected primaries stay fully grown (static)
                const isHoveredPrimary = (idx === primaryIdx) && isHover;

                //const freeze = !isHoveredPrimary;   // freeze all non-hovered primaries (selected ones)
                const freeze = false;
                h.userData.freeze = false;

                h.visible = true;                   // make sure it's not culled by visibility gates


                startHighlightPulse(h, baseWidth, baseDepth, false);


                if (freeze) {
                    if (typeof stopHighlightPulse === 'function') stopHighlightPulse(h);
                    h.userData.grow = 1;
                } else {
                    h.userData.grow = effectiveOpen ? 0 : 1;
                }
            });
        }

        // We no longer use the single global 'pathwayHighlight' when pooling is available
        if (pathwayHighlight) {
            pathwayHighlight.visible = false;
        }

        // 2) SECONDARY RINGS — union from (a) current context and (b) all selected reactions
        const secUnion = new Set(secondaryPathwayIndices);

        // Include carriers of all globally selected reactions
        _selRxGlobal.forEach(rid => {
            const carriers = pathwayIndicesForReaction(rid);
            carriers.forEach(i => secUnion.add(i));
        });

        // EXCLUDE primaries so the red-ring pathway never gets a green one too
        if (Number.isInteger(primaryIdx)) secUnion.delete(primaryIdx);
        _selPrimaryIdx.forEach(i => secUnion.delete(i));

        // Finalize
        secondaryPathwayIndices = Array.from(secUnion);


        // Draw green rings for all secondaries in the union
        // In your animateAccordion function, around line 1400, 
        // where you set up secondary highlights, modify it like this:

        // Draw green rings for all secondaries in the union
        MC.scene.secondaryHighlightsPool.children.forEach(h => h.visible = false);
        const activeSecondaries = [];
        if (secondaryPathwayIndices && secondaryPathwayIndices.length) {
            secondaryPathwayIndices.forEach((idx, i) => {
                const secondaryHighlight = MC.scene.secondaryHighlightsPool.children[i];
                if (!secondaryHighlight) return;
                const t = MC.scene.pathwaysTransforms[idx];
                if (!t) return;

                const baseWidth = (101 * t.scale.x * xScale) + 10;
                const baseDepth = ((MC.data.gridH || 101) * t.scale.y * zScale) + 10;

                secondaryHighlight.visible = true;

                // ── NEW: Store the target index so updateReactionsScale can find it later ──
                secondaryHighlight.userData.targetIdx = idx;

                startHighlightPulse(secondaryHighlight, baseWidth, baseDepth, true);

                activeSecondaries.push(secondaryHighlight);
            });
        }



        const roundKey = (x, z) => `${Math.round(x * 1000) / 1000}|${Math.round(z * 1000) / 1000}`;
        const highlightXZSet = new Set();
        if (effectiveOpen) {
            const addXZ = (rxId) => {
                const xz = _getReactionXZ(rxId);
                if (xz) highlightXZSet.add(roundKey(xz[0] * xScale, xz[1] * zScale));
            };
            for (const rx of highlightedRxSet) addXZ(rx);
            // Keep globally-selected reactions fully visible while hovering others
            if (_selRxGlobalForUI && _selRxGlobalForUI.size) {
                _selRxGlobalForUI.forEach(addXZ);
            }
        }


        // --- Reaction pulsing setup ---
        const pulsingReactionsByMesh = new Map();
        const reactionsGroup = MC.scene.allReactionsInstancesMeshes;
        if (reactionsGroup && !reactionsGroup.userData) reactionsGroup.userData = {};
        reactionsGroup.userData._inTween = true;

        const _hovXZ = _getReactionXZ(hoveredReactionId);
        if (!freezeAtMax && effectiveOpen && hoveredReactionId && _hovXZ) {

            const hoveredReactionKey = roundKey(
                _hovXZ[0] * xScale,
                _hovXZ[1] * zScale
            );
            const allowedPulsePathways = new Set([primaryIdx, ...secondaryPathwayIndices]);

            const _vennPulse = !!(MC.ui.venn?.enabled && MC.ui.venn._membership);
            reactionsGroup.traverse(obj => {
                if (!(obj.isInstancedMesh && obj.userData && obj.userData.basePositions)) return;
                const _pSrc = (_vennPulse && obj.userData.vennPositions) ? obj.userData.vennPositions : obj.userData.basePositions;

                for (let i = 0; i < obj.count; i++) {
                    const p = _pSrc[i];
                    const pIdx = Math.round(p.y);
                    if (!allowedPulsePathways.has(pIdx)) continue;

                    const key = roundKey(p.x * xScale, p.z * zScale);
                    if (key === hoveredReactionKey) {
                        let set = pulsingReactionsByMesh.get(obj);
                        if (!set) {
                            set = new Set();
                            pulsingReactionsByMesh.set(obj, set);
                        }
                        set.add(i);
                    }
                }
            });

            pulsingReactionsByMesh.forEach((indicesSet, meshObj) => {
                _attachReactionPulseOBR(meshObj, myEpoch, indicesSet);
            });
        } else {
            reactionsGroup.traverse(obj => {
                if (obj.isInstancedMesh && obj.userData && obj.userData._pulseEpoch !== undefined) {
                    _detachReactionPulseOBR(obj);
                }
            });
        }

        const animationStartTime = performance.now();

        //tween(duration, (u) => {
        tween(50, (u) => {

            // === Ensure selected primary rings keep pulsing ===
            if (!effectiveOpen && _activePrimaryIdxForRings && _activePrimaryIdxForRings.size) {
                MC.scene.primaryHighlightsPool?.children.forEach(h => {
                    if (h.visible && h.userData.targetIdx != null && _activePrimaryIdxForRings.has(h.userData.targetIdx)) {
                        // Re-trigger pulse for selected primaries even during unhighlight
                        if (!h.userData.pulsing) {
                            const t = MC.scene.pathwaysTransforms[h.userData.targetIdx];
                            if (t) {
                                const baseWidth = (101 * t.scale.x * xScale) + 10;
                                const baseDepth = ((MC.data.gridH || 101) * t.scale.y * zScale) + 10;
                                startHighlightPulse(h, baseWidth, baseDepth, false);
                            }
                        }
                    }
                });
            }

            if (MC.animation._accordionEpoch !== myEpoch) return;

            const elapsed = performance.now() - animationStartTime;
            // Freeze pulses at maximum when selecting; otherwise keep the sinus
            const pulseFactor = freezeAtMax ? 1 : (effectiveOpen ? (Math.sin(elapsed * 0.008) + 1) / 2 : 0);
            /*
                    const pulseFactor = (MC.animation.MC_PULSE_FREEZE)
                        ? 0                           // <- no pulsing cost at all (static)
                        : (freezeAtMax ? 1 : (effectiveOpen ? (Math.sin(elapsed * 0.008) + 1) / 2 : 0));
            
            */

            const toYs = effectiveOpen ? openYs : baseYs0;

            const animatedYs = new Float32Array(toYs.length);
            for (let i = 0; i < toYs.length; i++) {
                const from = fromYs[i];
                const to = toYs[i];
                animatedYs[i] = from + (to - from) * u;
            }

            // Animate Pathways
            for (let i = 0; i < baseYs0.length; i++) {
                const t = MC.scene.pathwaysTransforms[i];
                pathwayDummy.position.set(t.pos.x * xScale, animatedYs[i] * yScale, t.pos.z * zScale);
                pathwayDummy.scale.set(t.scale.x * xScale, t.scale.y * zScale, t.scale.z);
                pathwayDummy.rotation.set(Math.PI / 2, 0, 0);
                pathwayDummy.updateMatrix();
                mesh.setMatrixAt(i, pathwayDummy.matrix);
            }

            mesh.instanceMatrix.needsUpdate = true;

            const attr = mesh.geometry.attributes?.instancedOpacity;
            if (attr) {
                const isSecondarySet = new Set(secondaryPathwayIndices);

                // Check if we have any persisted selection globally
                const hasAnySelection =
                    (MC.selection._selectionIndex && typeof MC.selection._selectionIndex.size === 'number' && MC.selection._selectionIndex.size > 0) ||
                    (Array.isArray(MC.selection.selection) && MC.selection.selection.length > 0);

                if (hasAnySelection) {
                    // Build global primary and secondary sets from actual selections
                    const globalPrimary = new Set();
                    const globalSecondary = new Set();

                    for (const k of MC.selection._selectionIndex.keys()) {
                        if (k.startsWith('pathway|')) {
                            const uuidSel = k.split('|')[1];
                            const idx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[uuidSel] : null;
                            if (Number.isInteger(idx)) globalPrimary.add(idx);
                        } else if (k.startsWith('reaction|')) {
                            const parts = k.split('|');
                            if (parts.length === 3) {
                                const pUUID = parts[1];
                                const rid = parts[2];
                                const idx = MC.scene.pathwaysMeshesMap ? MC.scene.pathwaysMeshesMap[pUUID] : null;
                                if (Number.isInteger(idx)) globalPrimary.add(idx);

                                // Add carrier pathways as secondaries
                                const carriers = pathwayIndicesForReaction(rid);
                                carriers.forEach(i => { if (!globalPrimary.has(i)) globalSecondary.add(i); });
                            }
                        }
                    }

                    // If currently hovering, add those additively
                    if (effectiveOpen) {
                        if (Number.isInteger(primaryIdx)) globalPrimary.add(primaryIdx);
                        secondaryPathwayIndices.forEach(i => { if (!globalPrimary.has(i)) globalSecondary.add(i); });
                    }

                    // Apply additive visibility, scaled by the Pathways opacity slider
                    const pwOpacity = MC_UI.settingsGUIParameters.pathways_opacity;
                    for (let i = 0; i < mesh.count; i++) {
                        if (globalPrimary.has(i)) {
                            attr.setX(i, 0.5 * pwOpacity);
                        } else if (globalSecondary.has(i)) {
                            attr.setX(i, 0.1 * pwOpacity);
                        } else {
                            attr.setX(i, 0.01 * pwOpacity);
                        }
                    }
                } else {
                    // No persisted selection — original behavior, scaled by slider
                    const pwOpacity = MC_UI.settingsGUIParameters.pathways_opacity;
                    for (let i = 0; i < mesh.count; i++) {
                        if (effectiveOpen) {
                            if (i === primaryIdx) attr.setX(i, 0.5 * pwOpacity);
                            else if (isSecondarySet.has(i)) attr.setX(i, 0.1 * pwOpacity);
                            else attr.setX(i, 0.01 * pwOpacity);
                        } else {
                            attr.setX(i, 0.1 * pwOpacity);
                        }
                    }
                }

                attr.needsUpdate = true;
            }

            // Update pathway label positions
            updatePathwayLabelPositions(
                _activeLabels,
                MC.scene.pathwaysTransforms,
                animatedYs, xScale, yScale, zScale,
                primaryIdx,
                secondaryPathwayIndices,
                _primaryIdxSetForLabels
            );


            // Keep the 50px leaders glued to the pathway edge (Y uses animatedYs[idx] * yScale)
            updatePathwayLeaderPositions(_activeLeaders, MC.scene.pathwaysTransforms, animatedYs, xScale, yScale, zScale);

            // Snap pathway labels to the far ends of their leaders (keeps CSS2D px length exact)
            attachLabelsToLeaderEnds(_activeLabels, _activeLeaders, 6); // 6px gap after the 50px line

            // Minimal, overlap-free layout (chooses side + shortest feasible width)
            layoutPathwayLabelsMinimal(
                _activeLabels,
                _activeLeaders,
                MC.scene.pathwaysTransforms, animatedYs, xScale, yScale, zScale,
                { gapPx: 6, marginPx: 2, maxExtraPx: 360 }
            );


            // Build union for reaction labels: hovered + globally selected
            const labelRxSet = new Set(highlightedRxSet);
            if (_selRxGlobalForUI && _selRxGlobalForUI.size) {
                _selRxGlobalForUI.forEach(rid => labelRxSet.add(rid));
            }


            // – NEW: Update reaction label positions –
            if (effectiveOpen) {
                updateReactionLabelPositions(labelRxSet, animatedYs, xScale, zScale);
            } else {
                // FIXED: Only hide non-selected reaction labels when closing
                if (MC.labels._reactionLabels) {
                    MC.labels._reactionLabels.forEach((label, rid) => {
                        // Keep selected reaction labels visible
                        if (!_selRxIds.has(String(rid))) {
                            label.visible = false;
                        }
                    });
                }
                // Still update positions for selected labels
                if (_selRxIds && _selRxIds.size > 0) {
                    updateReactionLabelPositions(_selRxIds, animatedYs, xScale, zScale);
                }
            }

            // Animate Reactions with continuous pulsing
            const _vennAnim = !!(MC.ui.venn?.enabled && MC.ui.venn._membership);
            MC.scene.allReactionsInstancesMeshes.traverse(obj => {
                if (!(obj.isInstancedMesh && obj.userData.basePositions)) return;
                // Use derived Venn positions when active for both matching AND matrix writes
                const posSource = (_vennAnim && obj.userData.vennPositions) ? obj.userData.vennPositions : obj.userData.basePositions;
                const opacityAttr = obj.geometry.attributes?.instancedOpacity;
                if (!opacityAttr) return;

                // Build set of all selected reaction XZ keys for opacity check
                const selectedRxXZ = new Set();
                if (_selRxGlobalForUI && _selRxGlobalForUI.size) {
                    _selRxGlobalForUI.forEach(rid => {
                        const xz = _getReactionXZ(rid);
                        if (xz) {
                            const key = roundKey(xz[0] * xScale, xz[1] * zScale);
                            selectedRxXZ.add(key);
                        }
                    });
                }

                const hasAnySelection = (MC.selection._selectionIndex && MC.selection._selectionIndex.size > 0);

                for (let i = 0; i < obj.count; i++) {
                    const p = posSource[i];
                    const key = roundKey(p.x * xScale, p.z * zScale);
                    const isOverallHighlighted = highlightXZSet.has(key);
                    const isSelected = selectedRxXZ.has(key);

                    const set = pulsingReactionsByMesh.get(obj);
                    const shouldPulse = !!(set && set.has(i));

                    // Opacity priority: selected OR highlighted = full, else depends on mode.
                    // Scale by the user's Reactions opacity slider so the slider
                    // always controls the global brightness floor.
                    const rxOpacity = MC_UI.settingsGUIParameters.reactions_opacity;
                    if (isSelected || isOverallHighlighted) {
                        opacityAttr.setX(i, rxOpacity);
                    } else if (hasAnySelection) {
                        opacityAttr.setX(i, 0.1 * rxOpacity); // the others at 10% (Kaveh 2026-11-02)
                    } else {
                        opacityAttr.setX(i, effectiveOpen ? 0.1 * rxOpacity : rxOpacity);
                    }

                    const originalPathwayIndex = Math.round(p.y);
                    const newY = animatedYs[originalPathwayIndex] * yScale;
                    reactionDummy.position.set(p.x * xScale, newY, p.z * zScale);

                    if ((shouldPulse || isSelected) && (effectiveOpen || isSelected)) {
                        const maxScale = 1.0 + 1.3 * 1.0;
                        const scale = freezeAtMax ? maxScale : (1.0 + 1.3 * pulseFactor);
                        reactionDummy.scale.set(scale, scale, scale);
                    } else {
                        reactionDummy.scale.set(1, 1, 1);
                    }

                    reactionDummy.updateMatrix();
                    obj.setMatrixAt(i, reactionDummy.matrix);
                }
                obj.instanceMatrix.needsUpdate = true;
                opacityAttr.needsUpdate = true;
            });

            // Animate Lines
            MC.scene.allReactionsLines.children.forEach(lines => {
                const opacityAttr = lines.geometry.getAttribute('opacity');
                const positionAttr = lines.geometry.attributes.position;
                const segmentInfo = lines.userData.segmentInfo;
                if (!segmentInfo || !positionAttr || !opacityAttr) return;

                // Build set of selected reaction line keys
                const selectedLineKeys = new Set();
                if (_selRxGlobalForUI && _selRxGlobalForUI.size) {
                    _selRxGlobalForUI.forEach(rid => {
                        const xz = _getReactionXZ(rid);
                        if (xz) {
                            const key = roundKey(xz[0] * xScale, xz[1] * zScale);
                            selectedLineKeys.add(key);
                        }
                    });
                }

                const hasAnySelection = (MC.selection._selectionIndex && MC.selection._selectionIndex.size > 0);

                for (let i = 0; i < segmentInfo.length; i++) {
                    const info = segmentInfo[i];
                    const lineX = positionAttr.getX(i * 2);
                    const lineZ = positionAttr.getZ(i * 2);
                    const key = roundKey(lineX * xScale, lineZ * zScale);

                    const isHighlighted = highlightXZSet.has(key);
                    const isSelected = selectedLineKeys.has(key);

                    let alpha;
                    if (isSelected || isHighlighted) {
                        alpha = 1.0;
                    } else if (hasAnySelection) {
                        // When selections exist, dim all unselected lines (to 10% of their usual 0.1)
                        alpha = 0.01;
                    } else {
                        // Default: dim when opening, show when closed
                        alpha = effectiveOpen ? 0.01 : 0.1;
                    }

                    opacityAttr.setX(i * 2, alpha);
                    opacityAttr.setX(i * 2 + 1, alpha);

                    const newMinY = animatedYs[info.minY];
                    const newMaxY = animatedYs[info.maxY];
                    if (newMinY !== undefined && newMaxY !== undefined) {
                        positionAttr.setY(i * 2, newMinY);
                        positionAttr.setY(i * 2 + 1, newMaxY);
                    }
                }
                positionAttr.needsUpdate = true;
                opacityAttr.needsUpdate = true;
            });

            // Animate Pathway Highlights
            const growFactor = freezeAtMax ? 1 : (effectiveOpen ? u : (1 - u));

            if (pathwayHighlight && pathwayHighlight.visible) {
                const t = MC.scene.pathwaysTransforms[primaryIdx];
                const centerPos = new THREE.Vector3(t.pos.x * xScale, animatedYs[primaryIdx] * yScale, t.pos.z * zScale);
                pathwayHighlight.position.copy(centerPos);
                pathwayHighlight.userData.grow = growFactor;
            }

            // Update SECONDARY (green) highlights to follow their target indices
            if (MC.scene.secondaryHighlightsPool) {
                // Build set of selected secondary indices (carriers of selected reactions, excluding primaries)
                const selectedSecondaries = new Set();
                if (_selRxGlobalForUI && _selRxGlobalForUI.size) {
                    _selRxGlobalForUI.forEach(rid => {
                        const carriers = pathwayIndicesForReaction(rid);
                        carriers.forEach(idx => {
                            // Only count as secondary if not already a primary
                            if (!_selPrimaryIdxForUI.has(idx)) {
                                selectedSecondaries.add(idx);
                            }
                        });
                    });
                }

                MC.scene.secondaryHighlightsPool.children.forEach(h => {
                    if (!h.visible || h.userData.targetIdx == null || h.userData.targetIdx < 0) return;
                    const idx = h.userData.targetIdx;
                    const t = MC.scene.pathwaysTransforms[idx];
                    if (!t) return;

                    const centerPos = new THREE.Vector3(
                        t.pos.x * xScale,
                        animatedYs[idx] * yScale,
                        t.pos.z * zScale
                    );
                    h.position.copy(centerPos);

                    // Check if this secondary ring belongs to a selected reaction's carrier pathway
                    const isThisSecondarySelected = selectedSecondaries.has(idx);

                    if (isThisSecondarySelected) {
                        // Selected secondary rings stay fully grown and pulsing
                        h.userData.grow = 1;
                    } else {
                        // Non-selected secondary rings animate with the tween
                        h.userData.grow = growFactor;
                    }
                });
            }


            // Update pooled PRIMARY highlights (red) to follow their target indices
            if (MC.scene.primaryHighlightsPool) {
                MC.scene.primaryHighlightsPool.children.forEach(h => {
                    if (!h.visible || h.userData.targetIdx == null || h.userData.targetIdx < 0) return;
                    const idx = h.userData.targetIdx;
                    const t = MC.scene.pathwaysTransforms[idx];
                    if (!t) return;
                    const centerPos = new THREE.Vector3(
                        t.pos.x * xScale,
                        animatedYs[idx] * yScale,
                        t.pos.z * zScale
                    );
                    h.position.copy(centerPos);

                    // Check if this ring belongs to a selected pathway (keep it grown)
                    const isThisRingSelected = _selPrimaryIdxForUI.has(idx);

                    if (isThisRingSelected) {
                        // Selected rings stay fully grown and pulsing
                        h.userData.grow = 1;
                        h.visible = true;
                    } else {
                        // Non-selected rings animate with the tween
                        h.userData.grow = (h.userData && h.userData.freeze) ? 1 : growFactor;

                        // Hide completely when CLOSING and nearly invisible
                        // Don't hide when OPENING (effectiveOpen=true) to allow animation from 0→1
                        if (!effectiveOpen && growFactor < 0.05) {
                            h.visible = false;
                        }
                    }
                });
            }


            // Finalization at the end of the tween
            if (u > 0.99 && MC.animation._accordionEpoch === myEpoch) {
                const transforms = MC.scene.pathwaysTransforms || [];

                if (!isOpening && MC.selection.selection && MC.selection.selection.length > 0) {
                    return; // Don't close accordion when there are active selections
                }

                for (let i = 0; i < transforms.length; i++) {
                    transforms[i].pos.y = effectiveOpen ? openYs[i] : baseYs0[i];
                }

                if (reactionsGroup && reactionsGroup.userData) {
                    reactionsGroup.userData._inTween = false;
                }

                // Only skip cleanup if THIS pathway has selections (not just any pathway)
                const thisPathwayHasSelection = !!(pathwaySelected || hasRxSelected || thisRxSelected);
                if (!effectiveOpen && MC.animation._highlightIdx === primaryIdx && !thisPathwayHasSelection) {

                    // Add this to clear primary rings:
                    if (MC.scene.primaryHighlightsPool) {
                        MC.scene.primaryHighlightsPool.children.forEach(h => {
                            stopHighlightPulse(h);
                            h.visible = false;
                            h.userData.targetIdx = -1;
                        });
                    }

                    // Only perform closing cleanup when we're truly closing and not selected
                    stopHighlightPulse(pathwayHighlight);
                    pathwayHighlight.visible = false;

                    activeSecondaries.forEach(h => {
                        stopHighlightPulse(h);
                        h.visible = false;
                    });

                    if (reactionsGroup) {
                        reactionsGroup.traverse(obj => {
                            if (obj.isInstancedMesh && obj.userData && obj.userData._pulseEpoch !== undefined) {
                                _detachReactionPulseOBR(obj);
                            }
                        });
                    }

                    MC.animation._highlightIdx = null;

                    if (MC.labels._pathwayLabels) {
                        MC.labels._pathwayLabels.forEach(lbl => {
                            lbl.visible = false;
                            if (lbl.element) {
                                lbl.element.style.marginLeft = '0px';
                                lbl.element.style.marginRight = '0px';
                            }
                        });
                    }

                    if (MC.labels._pathwayLeaders) {
                        MC.labels._pathwayLeaders.forEach(l => { l.visible = false; });
                    }

                    if (MC.labels._reactionLabels) {
                        MC.labels._reactionLabels.forEach(label => { label.visible = false; });
                    }
                }

            }
        });

        // We infer type from existing maps to avoid introducing new globals.
        if (Array.isArray(MC.selection.selection) && MC.selection.selection.length) {
            for (let i = 0; i < MC.selection.selection.length; i++) {
                const entry = MC.selection.selection[i];
                let selKey = null;
                if (typeof entry === 'string') {
                    selKey = entry;
                } else if (entry && typeof entry === 'object') {
                    selKey = entry.key || entry.uuid || entry.id || null;
                }
                if (!selKey) continue;

                let selType = null;
                if (MC.scene.pathwaysMeshesMap && MC.scene.pathwaysMeshesMap[selKey] != null) {
                    selType = 'pathway';
                } else if (MC.scene.reactionsMeshesMap && MC.scene.reactionsMeshesMap[selKey] != null) {
                    selType = 'reaction';
                }

                if (selType) {
                    // Re-assert selection with the current path: no hover, selection = true
                    selectElement(selKey, selType, null, true);
                }
            }
        }
    }



    finally { if (window.__PROF && window.__PROF.mark) window.__PROF.mark('animateAccordion', performance.now() - __prof_t0_a); }
}


// hook into your fancytree hover
export function highlightElement(uuid, type, isHighlight) {

    const __prof_t0_h = performance.now(); try {

        // --- BEGIN: Hover gate (add at the very top of highlightElement) --------------
        /*
        Expected existing signature variants you already use:
            highlightElement(uuid, type, isHighlight, reactionId)
        or  highlightElement({ uuid, type, isHighlight, reactionId })
        The code below assumes you have variables:
            - uuid          : pathway UUID for the hovered element (even for reactions)
            - type          : "pathway" | "reaction"
            - isHighlight   : boolean (true on mouseenter, false on mouseleave)
            - reactionId    : string or null (when type === "reaction")
        If your parameter names differ, map them accordingly *right here* before the gate.
        */

        // Normalize (safe-guards; no replacements of your variables, only local reads)
        const __hover_uuid = uuid;
        const __hover_type = type;
        const __hover_rxId = (typeof reactionId !== 'undefined') ? reactionId : null;

        if (isHighlight === true) {
            // 1) Close previous hover (if any) so we never leave residuals behind.
            _closePreviousHoverIfAny();

            // 2) Open new hover — selection visuals remain thanks to your animateAccordion gating.
            _openNewHover(__hover_type, __hover_uuid, __hover_rxId);

            // Then continue with your existing highlight logic (opacity tweaks, labels, etc.)
        } else if (isHighlight === false) {
            // Mouse left: close only the hover layer for the last hovered thing.
            // Selected items will remain open; non-selected hover-only visuals will close.
            _closePreviousHoverIfAny();

            // Then continue with your existing "isHighlight === false" cleanup code if you have any.
        }
        // --- END: Hover gate ----------------------------------------------------------




        // Accordion disabled on hover — only fires on select (click).
        // Hover provides visual glow + tooltip only.
    }

    finally { if (window.__PROF && window.__PROF.mark) window.__PROF.mark('highlightElement', performance.now() - __prof_t0_h); }

}

MC.selection.selection = [];


export function selectElement(uuid, type, isHighlight = null, isSelect) {
    const __prof_t0_s = performance.now(); try {

        // ── LMB hold suppression gate (NEW) ───────────────────────────────────────
        // If the left mouse has been held for > threshold, we discard selection
        // calls from that moment, and we keep discarding until threshold ms after
        // the next mouseup. This gate is time-based and source-agnostic.
        if (typeof MC.animation._suppressSelectUntil === 'number') {
            const __now_s = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            if (__now_s <= MC.animation._suppressSelectUntil) {
                // Drop this selection call silently
                return;
            }
        }
        // ──────────────────────────────────────────────────────────────────────────

        // === No-op short-circuit to avoid re-applying identical selection states ===
        // We only use guards that already exist in your codebase.
        if (isSelect === true && type === "pathway") {
            if (MC.selection._isPathwaySelected && MC.selection._isPathwaySelected(uuid)) {
                return; // already selected; skip heavy work
            }
        }
        if (isSelect === false && type === "pathway") {
            if (MC.selection._isPathwaySelected && !MC.selection._isPathwaySelected(uuid)) {
                return; // already unselected; skip heavy work
            }
        }

        // Record or clear selection first
        if (type === "pathway") {
            if (isSelect === true) {
                // Add the pathway to selection
                MC.selection._addSelection('pathway', uuid, null);

                // === NEW: Add all child reactions of this pathway ===
                const pathwayName = MC.data.pathwayModels?.find(m => m.id === uuid)?.name;
                if (pathwayName && MC.data.pathwayToReactionsMap && MC.data.pathwayToReactionsMap[pathwayName]) {
                    const reactionSet = MC.data.pathwayToReactionsMap[pathwayName];
                    for (const reactionId of reactionSet) {
                        MC.selection._addSelection('reaction', uuid, reactionId);
                        // Remove from exclusions if it was there
                        if (MC.selection._selectionExclusions) {
                            MC.selection._selectionExclusions.delete(reactionId);
                        }
                    }
                }
            }
            if (isSelect === false) {
                // Add this to clear primary rings when deselecting:
                if (MC.scene.primaryHighlightsPool) {
                    MC.scene.primaryHighlightsPool.children.forEach(h => {
                        if (h.userData.targetIdx === MC.scene.pathwaysMeshesMap[uuid]) {
                            stopHighlightPulse(h);
                            h.visible = false;
                            h.userData.targetIdx = -1;
                        }
                    });
                }

                // Remove the pathway itself
                MC.selection._removeSelection('pathway', uuid, null);

                // === MODIFIED: Remove all child reactions of this pathway ===
                const pathwayName = MC.data.pathwayModels?.find(m => m.id === uuid)?.name;
                if (pathwayName && MC.data.pathwayToReactionsMap && MC.data.pathwayToReactionsMap[pathwayName]) {
                    const reactionSet = MC.data.pathwayToReactionsMap[pathwayName];
                    for (const reactionId of reactionSet) {
                        MC.selection._removeSelection('reaction', uuid, reactionId);
                        // Also remove from exclusions
                        if (MC.selection._selectionExclusions) {
                            MC.selection._selectionExclusions.delete(reactionId);
                        }
                    }
                } else {
                    // Fallback: remove any reaction selections under this pathway UUID
                    if (MC.selection._selectionIndex) {
                        const dropKeys = [];
                        for (const k of MC.selection._selectionIndex.keys()) {
                            if (k.startsWith(`reaction|${uuid}|`)) dropKeys.push(k);
                        }
                        if (dropKeys.length) {
                            // Drop from the Map
                            dropKeys.forEach(k => MC.selection._selectionIndex.delete(k));
                            // Prune the array mirror
                            MC.selection.selection = (MC.selection.selection || []).filter(
                                s => !(s.type === 'reaction' && s.pathwayUUID === uuid)
                            );
                        }
                    }
                }
            }

            animateAccordion(uuid, isHighlight, 500, isSelect, null);
            return;
        }

        if (type === "reaction") {
            // uuid is `${pathway_model.id}|${sampleKey}|${rx}`
            const parts = uuid.split('|');
            if (parts.length === 3) {
                const pathwayUUID = parts[0];
                const reactionID = parts[2];

                // Maintain reaction-level exclusions to coexist with parent pathway selection
                if (isSelect === true) {
                    MC.selection._addSelection('reaction', pathwayUUID, reactionID);
                    if (MC.selection._selectionExclusions) MC.selection._selectionExclusions.delete(reactionID);
                }

                if (isSelect === false) {
                    MC.selection._removeSelection('reaction', pathwayUUID, reactionID);
                    if (!MC.selection._selectionExclusions) MC.selection._selectionExclusions = new Set();
                    MC.selection._selectionExclusions.add(reactionID);

                    // Check if this was the last selected reaction under the pathway
                    const hasIndex = !!MC.selection._selectionIndex && typeof MC.selection._selectionIndex.keys === 'function';
                    let remaining = 0;
                    if (hasIndex) {
                        const prefix = `reaction|${pathwayUUID}|`;
                        for (const k of MC.selection._selectionIndex.keys()) {
                            if (k.startsWith(prefix)) {
                                remaining++;
                                if (remaining > 0) break; // early exit once we find any
                            }
                        }
                    } else if (Array.isArray(MC.selection.selection)) {
                        // Fallback if Map not present: check the array mirror
                        remaining = MC.selection.selection.some(
                            s => s.type === 'reaction' && s.pathwayUUID === pathwayUUID
                        ) ? 1 : 0;
                    }

                    if (remaining === 0) {
                        // Clear exclusions for this pathway's reactions
                        if (MC.selection._selectionExclusions && typeof MC.selection._selectionExclusions.forEach === 'function') {
                            const pathwayReactionIDs = new Set();
                            const pathwayName = MC.data.pathwayModels?.find(m => m.id === pathwayUUID)?.name;
                            if (pathwayName && MC.data.pathwayToReactionsMap && MC.data.pathwayToReactionsMap[pathwayName]) {
                                for (const rid of MC.data.pathwayToReactionsMap[pathwayName]) {
                                    pathwayReactionIDs.add(rid);
                                }
                            }
                            const toDelete = [];
                            MC.selection._selectionExclusions.forEach((val) => {
                                if (typeof val === 'string') {
                                    if (val.includes('|')) {
                                        if (val.startsWith(pathwayUUID + '|')) toDelete.push(val);
                                    } else {
                                        if (pathwayReactionIDs.has(val)) toDelete.push(val);
                                    }
                                }
                            });
                            toDelete.forEach(v => MC.selection._selectionExclusions.delete(v));
                        }

                        // Also remove pathway from selection if it was there
                        if (MC.selection._removeSelection) MC.selection._removeSelection('pathway', pathwayUUID, null);

                        // Close accordion directly (don't route through selectElement
                        // which short-circuits if pathway wasn't explicitly selected)
                        animateAccordion(pathwayUUID, false, 500, false, null);
                        return;
                    }
                }

                // Use the hovered reaction ID only for true hover (never for select/deselect).
                const hId = (isHighlight === true && isSelect !== true)
                    ? (typeof reactionID !== 'undefined' && reactionID !== null ? reactionID : MC.hover._hoveredReactionId)
                    : null;

                // IMPORTANT: When hovering, re-sync every already-selected pathway so their
                // rings/labels remain visible while we add the hovered overlay.
                if (isHighlight === true && isSelect !== true) {
                    if (MC.selection._selectionIndex && MC.selection._selectionIndex.size > 0) {
                        const toRefresh = new Set();
                        for (const k of MC.selection._selectionIndex.keys()) {
                            if (k.startsWith('pathway|')) {
                                const puuid = k.split('|')[1];
                                if (puuid && puuid !== pathwayUUID) toRefresh.add(puuid);
                            } else if (k.startsWith('reaction|')) {
                                const parts = k.split('|');
                                if (parts.length === 3) {
                                    const pUUIDsel = parts[1];
                                    if (pUUIDsel && pUUIDsel !== pathwayUUID) toRefresh.add(pUUIDsel);
                                }
                            }
                        }
                        // Refresh others first (to avoid a one-frame pop), then perform the hovered call below.
                        toRefresh.forEach(pid => animateAccordion(pid, true, 0, null, null));
                    }
                }

                // Now apply the hovered overlay additively for this pathway (hId can be null for non-reaction hover)
                animateAccordion(pathwayUUID, true, 0, null, hId);
            }
        }

        // ── KEGG cross-view entity selection ────────────────────────────
        if (type === 'kegg-compound' || type === 'kegg-pathway') {
            const entityId = uuid.replace('kegg-pw:', '');
            if (isSelect) {
                mcInteraction.selectEntity(entityId, MC.entityRegistry);
            } else {
                mcInteraction.deselectEntity();
            }
        }

        if (type === 'kegg-category') {
            const catName = uuid.replace('kegg-cat:', '');
            if (isSelect) {
                // Collect all compound IDs in this category
                const related = new Set();
                if (MC.entityRegistry) {
                    for (const e of MC.entityRegistry.ofCategory(catName)) {
                        related.add(e.keggId);
                        for (const relId of e.allRelated) related.add(relId);
                    }
                }
                // Breathe first compound, highlight all in category
                const firstCube = MC.scene.keggCubes?.children?.[0];
                if (firstCube?.isInstancedMesh) {
                    const cIds = firstCube.userData.compoundIds;
                    const cats = firstCube.userData.keggCategories;
                    let target = null;
                    if (cIds && cats) {
                        for (let i = 0; i < cIds.length; i++) {
                            if (cats[cIds[i]] === catName) {
                                target = { mesh: firstCube, id: i };
                                break;
                            }
                        }
                    }
                    _setBreatheTargets(target ? [target] : [], catName, related);
                }
            } else {
                _clearBreathe();
            }
        }

        // Cross-view for pathway reactions: also highlight related KEGG compounds
        if (type === 'reaction' && isSelect && MC.entityRegistry) {
            const parts = uuid.split('|');
            const rxId = parts.length >= 3 ? parts[2] : uuid;
            // Use _crossViewIds (handles R-number variants + _rev suffix)
            const cvIds = _crossViewIds(rxId);
            if (cvIds) {
                const keggCat = _keggCategoryForEntity(rxId);
                const expanded = _pathwayCompoundIds(cvIds);
                const lockTargets = [];
                const seen = new Set();
                for (const relId of cvIds) {
                    const cubes = mcInteraction.findCubesByDataId(relId);
                    for (const c of cubes) {
                        const k = `${c.mesh.uuid}:${c.id}`;
                        if (!seen.has(k)) { seen.add(k); lockTargets.push(c); }
                    }
                }
                if (lockTargets.length) {
                    _setBreatheTargets(lockTargets, keggCat, expanded);
                    mcInteraction.lockCrossView();
                }
            }
        }
        // Unlock cross-view when reaction or pathway is deselected
        if ((type === 'reaction' || type === 'pathway') && isSelect === false && mcInteraction.isLocked) {
            mcInteraction.unlockCrossView();
        }

    } finally {
        if (window.__PROF && window.__PROF.mark) window.__PROF.mark('selectElement', performance.now() - __prof_t0_s);
    }
}


// Selection helpers now live in MC.selection (MGS.2.state.js).
// Window shims provide backward-compatible MC.selection._mkSelKey() etc.



// ─────────────────────────────────────────────────────────────
// updateReactionsOpacity — material opacity + glow attributes
// ─────────────────────────────────────────────────────────────
export function updateReactionsOpacity() {
    const v = MC_UI.settingsGUIParameters.reactions_opacity;

    // 1) Materials: update opacity on prototype + all clones
    reactionMaterial.opacity = v;
    const matClones = MC.scene.reactionMaterialClones || [];
    for (let i = 0; i < matClones.length; i++) {
        matClones[i].opacity = v;
    }

    // Store on each InstancedMesh so mc-interaction reads base opacity
    const meshGroup = MC.scene.allReactionsInstancesMeshes;
    if (meshGroup) {
        meshGroup.traverse(obj => {
            if (obj.isInstancedMesh) obj.userData._baseOpacity = v;
        });
    }

    // 2) Glow per-instance attributes
    const geoClones = MC.scene.reactionGeometryClones || [];
    for (let i = 0; i < geoClones.length; i++) {
        const g = geoClones[i];
        if (!g) continue;

        const glowLen = g.getAttribute?.('instancedGlowLength')
            || g.attributes?.instancedGlowLength || null;
        const glowInt = g.getAttribute?.('instancedGlowIntensity')
            || g.attributes?.instancedGlowIntensity || null;

        if (glowLen?.array) {
            const a = glowLen.array;
            for (let k = 0; k < a.length; k++) a[k] = v * 2.5;
            glowLen.needsUpdate = true;
        }
        if (glowInt?.array) {
            const a = glowInt.array;
            for (let k = 0; k < a.length; k++) a[k] = v * 0.7;
            glowInt.needsUpdate = true;
        }
    }
}


// ─────────────────────────────────────────────────────────────
// REPLACE the whole updateLinksOpacity() with this version
// ─────────────────────────────────────────────────────────────
export function updateLinksOpacity() {
    const v = MC_UI.settingsGUIParameters.links_opacity;

    // 1) Keep existing behavior for any meshes that actually use linksMaterial
    //    (in case you also have box/capsule "links" somewhere else).
    if (typeof linksMaterial !== 'undefined' && linksMaterial) {
        linksMaterial.opacity = v;
        // linksMaterial.needsUpdate not required for MeshBasicMaterial opacity,
        // but harmless if you prefer to force a refresh:
        // linksMaterial.needsUpdate = true;
    }

    // 2) Reacton vertical "lines": these are LineSegments using a ShaderMaterial
    //    that reads per-vertex `opacity` attribute. We must update that buffer.
    const grp = MC.scene.allReactionsLines;
    if (!grp) return;

    grp.traverse(obj => {
        if (!obj.isLineSegments || !obj.geometry) return;

        const geo = obj.geometry;

        // Robustly obtain the opacity attribute/buffer
        const attr =
            (geo.getAttribute && geo.getAttribute('opacity')) ||
            (geo.attributes && geo.attributes.opacity) ||
            null;

        // Prefer the cached array you stored during build:
        const arr =
            (geo.userData && geo.userData.opacities) ||
            (attr && attr.array) ||
            null;

        if (!arr) return;

        // Fill every component with the same opacity
        // (handles itemSize 1 or >1 with a single pass).
        for (let i = 0; i < arr.length; i++) arr[i] = v;

        // Mark attribute dirty so the GPU buffer updates next frame.
        if (attr) attr.needsUpdate = true;
    });
}


// REPLACE the entire function body of updatePathwaysOpacity() with this:
export function updatePathwaysOpacity() {
    const v = MC_UI.settingsGUIParameters.pathways_opacity;

    // 1) Base material opacity (keeps behavior consistent with reactions)
    pathwayMaterial.opacity = v;

    // 2) If the InstancedMesh exists, propagate to its instancedOpacity attribute
    //    (this matches the "geometry attribute sync" pattern used for reactions)
    const mesh = MC.scene.allPathwaysMesh;
    if (mesh && mesh.geometry) {
        // Prefer the live attribute on the mesh (authoritative)
        const attr = (mesh.geometry.getAttribute && mesh.geometry.getAttribute('instancedOpacity'))
            || (mesh.geometry.attributes && mesh.geometry.attributes.instancedOpacity)
            || null;

        if (attr && attr.array) {
            const arr = attr.array;
            for (let i = 0; i < arr.length; i++) {
                arr[i] = v;
            }
            attr.needsUpdate = true;
        }

        // If you cached the Float32Array, keep it consistent as well
        if (MC.scene.pathwaysInstancedOpacity && MC.scene.pathwaysInstancedOpacity.length) {
            const arr2 = MC.scene.pathwaysInstancedOpacity;
            for (let i = 0; i < arr2.length; i++) {
                arr2[i] = v;
            }
            // mark the geometry attribute as dirty if present (already handled above)
            if (mesh.geometry?.attributes?.instancedOpacity) {
                mesh.geometry.attributes.instancedOpacity.needsUpdate = true;
            }
        }

        // Also ensure any cloned material on the mesh follows (InstancedMesh uses its own material clone)
        if (mesh.material) {
            if (Array.isArray(mesh.material)) {
                for (let i = 0; i < mesh.material.length; i++) {
                    if (mesh.material[i]) mesh.material[i].opacity = v;
                }
            } else {
                mesh.material.opacity = v;
            }
        }
    }
}


export function updateGridOpacity() {

    for (let i = 0; i < MC.scene.gridGroup.children.length; i++) {
        MC.scene.gridGroup.children[i].material.opacity = MC_UI.settingsGUIParameters.grid_opacity;
    }

}


export function updateReactionsScale() {
    const x = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale);
    const y = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale);
    const z = parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale);

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;

    // Persist current scale values — autoScaleZ makes the cube look cubic
    const autoZ = MC.data.autoScaleZ || 1;
    MC.settings.currentScaleX = x;
    MC.settings.currentScaleY = y;
    MC.settings.currentScaleZ = z * autoZ;

    // Always rescale the grid if it exists (safe even very early)
    if (MC.scene.gridGroup) {
        MC.scene.gridGroup.scale.set(MC.settings.currentScaleX, 1, MC.settings.currentScaleZ);
        // If your grid needs vertical scale too, swap 1 → MC.settings.currentScaleY
    }

    // Keep the lines group consistent if present
    if (MC.scene.allReactionsLines) {
        MC.scene.allReactionsLines.scale.set(MC.settings.currentScaleX, MC.settings.currentScaleY, MC.settings.currentScaleZ);
    }

    // If geometry isn’t ready yet, stop here safely.
    if (!MC.scene.pathwaysTransforms || !MC.scene.allPathwaysMesh) {
        return;
    }

    // ── Pathways instanced planes (keep your original transforms) ──
    const allPathwaysMesh = MC.scene.allPathwaysMesh;
    // (the rest of your existing function continues unchanged, starting from
    //  the loop over MC.scene.pathwaysTransforms and updating instance matrices)


    // ── Pathways instanced planes (keep your original transforms)

    for (let i = 0; i < MC.scene.pathwaysTransforms.length; i++) {
        const pathwayDummy = new THREE.Object3D();
        const originalPosition = MC.scene.pathwaysTransforms[i].pos;
        const originalScale = MC.scene.pathwaysTransforms[i].scale;

        const newPosition = originalPosition.clone();
        newPosition.x *= MC.settings.currentScaleX;
        newPosition.y *= MC.settings.currentScaleY;
        newPosition.z *= MC.settings.currentScaleZ;

        const newScale = originalScale.clone();
        newScale.x *= MC.settings.currentScaleX;
        newScale.y *= MC.settings.currentScaleZ; // (your planes are rotated; keep your Y→Z mapping)

        pathwayDummy.position.copy(newPosition);
        pathwayDummy.scale.copy(newScale);
        pathwayDummy.rotation.set(Math.PI / 2, 0, 0);

        pathwayDummy.updateMatrix();
        allPathwaysMesh.setMatrixAt(i, pathwayDummy.matrix);
    }

    allPathwaysMesh.instanceMatrix.needsUpdate = true;

    // ── Update Primary Highlight Pool positions and scales ──
    if (MC.scene.primaryHighlightsPool) {
        MC.scene.primaryHighlightsPool.children.forEach(highlight => {
            if (!highlight.visible || highlight.userData.targetIdx == null || highlight.userData.targetIdx < 0) return;

            const idx = highlight.userData.targetIdx;
            const t = MC.scene.pathwaysTransforms[idx];
            if (!t) return;

            // Update position with current scale
            const centerPos = new THREE.Vector3(
                t.pos.x * MC.settings.currentScaleX,
                t.pos.y * MC.settings.currentScaleY,
                t.pos.z * MC.settings.currentScaleZ
            );
            highlight.position.copy(centerPos);

            // Update the base width/depth for the highlight based on current scale
            const baseWidth = (101 * t.scale.x * MC.settings.currentScaleX) + 10;
            const baseDepth = ((MC.data.gridH || 101) * t.scale.y * MC.settings.currentScaleZ) + 10;

            // Update userData for pulse calculations
            highlight.userData.baseWidth = baseWidth;
            highlight.userData.baseDepth = baseDepth;

            // Apply current grow factor with new base dimensions
            const growFactor = highlight.userData.grow || 0;
            highlight.scale.set(
                baseWidth * growFactor,
                1,
                baseDepth * growFactor
            );
        });
    }

    // ── Update Secondary Highlight Pool positions and scales ──
    if (MC.scene.secondaryHighlightsPool) {
        MC.scene.secondaryHighlightsPool.children.forEach(highlight => {
            if (!highlight.visible) return;

            let targetIdx = highlight.userData.targetIdx;
            if (targetIdx == null || targetIdx < 0) return;

            const t = MC.scene.pathwaysTransforms[targetIdx];
            if (!t) return;

            // Update position with current scale
            const centerPos = new THREE.Vector3(
                t.pos.x * MC.settings.currentScaleX,
                t.pos.y * MC.settings.currentScaleY,
                t.pos.z * MC.settings.currentScaleZ
            );
            highlight.position.copy(centerPos);

            // Update the base width/depth for the highlight based on current scale
            const baseWidth = (101 * t.scale.x * MC.settings.currentScaleX) + 10;
            const baseDepth = ((MC.data.gridH || 101) * t.scale.y * MC.settings.currentScaleZ) + 10;

            // Update userData for pulse calculations
            highlight.userData.baseWidth = baseWidth;
            highlight.userData.baseDepth = baseDepth;

            // Apply current grow factor with new base dimensions
            const growFactor = highlight.userData.grow || 0;
            highlight.scale.set(
                baseWidth * growFactor,
                1,
                baseDepth * growFactor
            );
        });
    }

    // ── NEW: Update CSS2D Pathway Labels positions ──
    if (MC.labels._pathwayLabels) {
        MC.labels._pathwayLabels.forEach((label, idx) => {
            if (!label.visible) return;

            const t = MC.scene.pathwaysTransforms[idx];
            if (!t) return;

            // Get current Y from transforms (this might be modified by accordion)
            const currentY = t.pos.y;

            // Calculate base position (left side of the pathway plane) with current scale
            const baseX = (t.pos.x * MC.settings.currentScaleX) - ((101 * t.scale.x * MC.settings.currentScaleX) / 2) - LABEL_OFFSET;
            const baseY = currentY * MC.settings.currentScaleY;
            const baseZ = t.pos.z * MC.settings.currentScaleZ;

            label.position.set(baseX, baseY, baseZ);
        });
    }

    // ── NEW: Update CSS2D Pathway Leaders positions ──
    if (MC.labels._pathwayLeaders) {
        MC.labels._pathwayLeaders.forEach((leader, idx) => {
            if (!leader.visible) return;

            const t = MC.scene.pathwaysTransforms[idx];
            if (!t) return;

            // Half width of the pathway plane converted to *world* units (with current scale)
            const baseW = getPathwayPlaneBaseWidth();        // geometry-space width
            const halfW = (baseW * t.scale.x * MC.settings.currentScaleX) / 2;
            const cx = t.pos.x * MC.settings.currentScaleX;

            // Edge X (exact plane edge) 
            const xEdge = (leader.userData.side === "right") ? (cx + halfW) : (cx - halfW);

            // Apply current scale to Y and Z
            const y = t.pos.y * MC.settings.currentScaleY;
            const z = t.pos.z * MC.settings.currentScaleZ;

            leader.position.set(xEdge, y, z);
        });
    }

    // Venn state flag — declared before all sections that reference it
    const _vennActive = !!(MC.ui.venn?.enabled && MC.ui.venn._membership);

    // ── NEW: Update CSS2D Reaction Labels positions ──
    if (MC.labels._reactionLabels) {
        MC.labels._reactionLabels.forEach((label, reactionId) => {
            if (!label.visible) return;

            // Find all instances of this reaction and recalculate middle position
            const instances = [];
            if (MC.scene.allReactionsInstancesMeshes) {
                MC.scene.allReactionsInstancesMeshes.traverse(obj => {
                    if (obj.isInstancedMesh && obj.userData && obj.userData.basePositions && obj.userData.rxIdList) {
                        const _lSrc = (_vennActive && obj.userData.vennPositions) ? obj.userData.vennPositions : obj.userData.basePositions;
                        const rxIdList = obj.userData.rxIdList;

                        for (let i = 0; i < obj.count; i++) {
                            if (rxIdList[i] === reactionId) {
                                instances.push({
                                    position: _lSrc[i].clone()
                                });
                            }
                        }
                    }
                });
            }

            if (instances.length === 0) return;

            // Calculate the middle Y of all instances (using current transform Y positions)
            const pathwayYs = instances.map(inst => {
                const pathwayIdx = Math.round(inst.position.y);
                const t = MC.scene.pathwaysTransforms[pathwayIdx];
                return t ? t.pos.y : inst.position.y;
            });

            const minY = Math.min(...pathwayYs) * MC.settings.currentScaleY;
            const maxY = Math.max(...pathwayYs) * MC.settings.currentScaleY;
            const middleY = (minY + maxY) / 2;

            // Use the X and Z position of the first instance with current scale
            const firstInstance = instances[0];
            const x = firstInstance.position.x * MC.settings.currentScaleX;
            const z = firstInstance.position.z * MC.settings.currentScaleZ;

            // Position the label to the right of the reaction column (with scale offset)
            label.position.set(x + (1.5 * MC.settings.currentScaleX), middleY, z);
        });
    }

    // ── Reactions instanced meshes (FIXED: use current pathway transforms for Y positions)
    if (MC.scene.allReactionsInstancesMeshes) {
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (!obj.isInstancedMesh) return;
            const mesh = obj;
            const base = mesh.userData.basePositions;
            if (!base) return;
            // Use Venn-derived positions when Venn analysis is active
            const posSource = (_vennActive && mesh.userData.vennPositions) ? mesh.userData.vennPositions : base;

            const dummy = new THREE.Object3D();
            for (let i = 0; i < mesh.count; i++) {
                const p = posSource[i];

                // FIXED: Get the current Y position from pathway transforms
                // p.y contains the pathway index, so we need to look up the current transform
                const pathwayIdx = Math.round(p.y);
                const t = MC.scene.pathwaysTransforms[pathwayIdx];
                const currentY = t ? t.pos.y : p.y; // fallback to original if transform not found

                dummy.position.set(
                    p.x * MC.settings.currentScaleX,
                    currentY * MC.settings.currentScaleY,  // Use current transformed Y position
                    p.z * MC.settings.currentScaleZ
                );
                dummy.quaternion.set(0, 0, 0, 1);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                mesh.setMatrixAt(i, dummy.matrix);
            }
            mesh.instanceMatrix.needsUpdate = true;
        });
    }

    // ── Venn layout hook: rebuild bounding volumes after scale change ──
    // (Instance positions already updated from vennPositions above;
    //  volumes need rebuilding because they use scaled coordinates)
    if (_vennActive && typeof MC.functions.applyVennLayout === 'function') {
        // Only rebuild volumes, not the full layout — positions are current
        if (MC.functions._rebuildVennVolumes) MC.functions._rebuildVennVolumes();
    }

    // ── NEW: If labels are currently attached to leaders, reattach them with updated positions ──
    if (MC.labels._pathwayLabels && MC.labels._pathwayLeaders) {
        // Get currently active labels and leaders
        const activeLabels = new Map();
        const activeLeaders = new Map();

        MC.labels._pathwayLabels.forEach((label, idx) => {
            if (label.visible) activeLabels.set(idx, label);
        });

        MC.labels._pathwayLeaders.forEach((leader, idx) => {
            if (leader.visible) activeLeaders.set(idx, leader);
        });

        // Reattach labels to leader ends if both are active
        if (activeLabels.size > 0 && activeLeaders.size > 0) {
            attachLabelsToLeaderEnds(activeLabels, activeLeaders, 6);

            // Re-run the minimal layout solver to prevent overlaps with new positions
            layoutPathwayLabelsMinimal(
                activeLabels,
                activeLeaders,
                MC.scene.pathwaysTransforms,
                // Create animatedYs from current transform positions
                new Float32Array(MC.scene.pathwaysTransforms.map(t => t.pos.y)),
                MC.settings.currentScaleX,
                MC.settings.currentScaleY,
                MC.settings.currentScaleZ,
                { gapPx: 6, marginPx: 2, maxExtraPx: 360 }
            );
        }
    }

    // ──────────────────────────────────────────────────────────────────────────
    // NEW: Refresh highlights + labels/leaders to match the new scale
    //      (no visual mode changes; just a re-assert of the *current* state)
    // ──────────────────────────────────────────────────────────────────────────
    try {
        // STEP 1: Hide all labels/leaders/rings for non-selected items
        const _actuallySelected = new Set();

        if (MC.selection._selectionIndex && MC.selection._selectionIndex.size > 0) {
            // Build set of truly selected pathway indices and reaction IDs
            for (const k of MC.selection._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = MC.scene.pathwaysMeshesMap?.[puid];
                    if (Number.isInteger(pidx)) _actuallySelected.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const puid = parts[1];
                        const pidx = MC.scene.pathwaysMeshesMap?.[puid];
                        if (Number.isInteger(pidx)) _actuallySelected.add(pidx);
                    }
                }
            }
        }

        // Hide pathway labels/leaders for non-selected pathways
        if (MC.labels._pathwayLabels) {
            MC.labels._pathwayLabels.forEach((lbl, idx) => {
                if (!_actuallySelected.has(idx)) {
                    lbl.visible = false;
                }
            });
        }

        if (MC.labels._pathwayLeaders) {
            MC.labels._pathwayLeaders.forEach((leader, idx) => {
                if (!_actuallySelected.has(idx)) {
                    leader.visible = false;
                }
            });
        }

        // Hide reaction labels for non-selected reactions
        if (MC.labels._reactionLabels && MC.selection._selectionIndex) {
            const selectedRxIds = new Set();
            for (const k of MC.selection._selectionIndex.keys()) {
                if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) selectedRxIds.add(parts[2]);
                }
            }

            MC.labels._reactionLabels.forEach((label, rid) => {
                if (!selectedRxIds.has(String(rid))) {
                    label.visible = false;
                }
            });
        }

        // Hide non-selected rings
        if (MC.scene.primaryHighlightsPool) {
            MC.scene.primaryHighlightsPool.children.forEach(h => {
                if (h.userData.targetIdx != null && !_actuallySelected.has(h.userData.targetIdx)) {
                    h.visible = false;
                    h.userData.targetIdx = -1;
                }
            });
        }

        if (MC.scene.secondaryHighlightsPool) {
            MC.scene.secondaryHighlightsPool.children.forEach(h => {
                if (h.userData.targetIdx != null && !_actuallySelected.has(h.userData.targetIdx)) {
                    h.visible = false;
                    h.userData.targetIdx = -1;
                }
            });
        }

        // STEP 2: Clear stale hover state (critical fix!)
        if (MC.animation._highlightIdx != null && !_actuallySelected.has(MC.animation._highlightIdx)) {
            MC.animation._highlightIdx = null;
        }

        // STEP 3: Re-assert ONLY truly selected items
        if (Array.isArray(MC.selection.selection) && MC.selection.selection.length) {
            for (let i = 0; i < MC.selection.selection.length; i++) {
                const entry = MC.selection.selection[i];
                let selKey = null;
                if (typeof entry === 'string') {
                    selKey = entry;
                } else if (entry && typeof entry === 'object') {
                    selKey = entry.key || entry.uuid || entry.id || null;
                }
                if (!selKey) continue;

                let selType = null;
                if (MC.scene.pathwaysMeshesMap && MC.scene.pathwaysMeshesMap[selKey] != null) {
                    selType = 'pathway';
                } else if (MC.scene.reactionsMeshesMap && MC.scene.reactionsMeshesMap[selKey] != null) {
                    selType = 'reaction';
                }

                if (selType) {
                    // FIXED: Pass null for hover, not true
                    selectElement(selKey, selType, null, true);
                }
            }
        }

    } catch (err) {
        console.warn('updateReactionsScale: refresh warning:', err);
    }


    // Helper function to recompute bounds for an InstancedMesh
    function updateInstancedMeshBounds(mesh) {
        if (!mesh || !mesh.isInstancedMesh) return;

        // Invalidate cached bounds at the mesh level (not just geometry)
        mesh.boundingBox = null;
        mesh.boundingSphere = null;

        // For InstancedMesh, we need to manually compute bounds encompassing all instances
        const box = new THREE.Box3();
        const matrix = new THREE.Matrix4();
        const geomBox = mesh.geometry.boundingBox;

        if (!geomBox) {
            mesh.geometry.computeBoundingBox();
        }

        // Expand box to include all transformed instances
        for (let i = 0; i < mesh.count; i++) {
            mesh.getMatrixAt(i, matrix);
            const instanceBox = mesh.geometry.boundingBox.clone();
            instanceBox.applyMatrix4(matrix);
            box.union(instanceBox);
        }

        mesh.boundingBox = box;

        // Also compute bounding sphere from the box
        mesh.boundingSphere = new THREE.Sphere();
        box.getBoundingSphere(mesh.boundingSphere);

        // Critical: mark that the instance matrix buffer changed
        mesh.instanceMatrix.needsUpdate = true;
    }

    // 1) Update reaction cubes (InstancedMesh objects)
    if (MC.scene.allReactionsInstancesMeshes) {
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) {
                updateInstancedMeshBounds(obj);
            }
        });
    }

    // 2) Update reaction lines (LineSegments - simpler case)
    if (MC.scene.allReactionsLines) {
        MC.scene.allReactionsLines.traverse(obj => {
            if (obj.isLineSegments && obj.geometry) {
                obj.geometry.boundingBox = null;
                obj.geometry.boundingSphere = null;
                obj.geometry.computeBoundingBox();
                obj.geometry.computeBoundingSphere();
                // For line positions that changed
                const posAttr = obj.geometry.attributes.position;
                if (posAttr) posAttr.needsUpdate = true;
            }
        });
    }

    // 3) Update pathway plates (the main InstancedMesh)
    if (MC.scene.allPathwaysMesh) {
        updateInstancedMeshBounds(MC.scene.allPathwaysMesh);
    }

    // 4) Force the raycaster to recompute on next intersection check
    if (window.raycaster) {
        // Increase threshold slightly if objects are still hard to hit
        raycaster.params.Line.threshold = 0.1 * Math.max(x, y, z);
    }
}



// ── Hover interaction: delegate to shared mcInteraction singleton ────────────
// Register the pathway scene once containers are ready (deferred)
let _sceneRegistered = false;
function _ensureSceneRegistered() {
    if (_sceneRegistered) return;
    if (MC.scene.allReactionsInstancesMeshes) {
        mcInteraction.registerScene('pathways', {
            cubes: MC.scene.allReactionsInstancesMeshes,
            lines: MC.scene.allReactionsLines || null,
            idField: 'rxIdList'
        });
        _sceneRegistered = true;
    }
}

// Thin wrappers so render loop call sites stay unchanged
// ── MegaGraph neighborhood trigger (debounced from MetaDAG hover) ────────────
let _neighborhoodTimer = null;
let _wasOverMetaDAG = false;
let _cancelPending = false;       // guards _cancelNeighborhood from per-frame reset
function _triggerNeighborhood(cleanRNumber) {
    _cancelPending = false;       // new trigger supersedes pending cancel
    clearTimeout(_neighborhoodTimer);
    _neighborhoodTimer = setTimeout(() => {
        if (MC._renderMegaGraphNeighborhood) {
            MC._renderMegaGraphNeighborhood(cleanRNumber);
        }
    }, 80);
}
function _cancelNeighborhood() {
    if (_cancelPending) return;   // timer already running — don't reset every frame
    _cancelPending = true;
    clearTimeout(_neighborhoodTimer);
    _neighborhoodTimer = setTimeout(() => {
        _cancelPending = false;
        if (MC._restoreFullKeggNetwork) MC._restoreFullKeggNetwork();
    }, 200);
}

function _clearBreathe() {
    mcInteraction.clearBreathe();
    MC.hover._hoveredReaction = null;
}
function _setBreatheTargets(targets, category, highlightIds) {
    mcInteraction.setBreatheTargets(targets, category, highlightIds || null);
}

/** Gather cross-view highlight IDs from EntityRegistry for a given entity ID.
 *  Merges related IDs from both the raw entity (MetaDAG with EC suffix)
 *  and the clean entity (KEGG without suffix) so cross-view works in both directions.
 */
function _crossViewIds(entityId) {
    const registry = MC.entityRegistry;
    if (!registry || !entityId) return null;

    const ids = new Set();
    ids.add(entityId);

    // 1) Exact match (works for KEGG compound IDs like C00024,
    //    or MetaDAG reactions like R00289(2.7.7.64))
    const rawEntity = registry.get(entityId);
    if (rawEntity) {
        for (const relId of rawEntity.allRelated) ids.add(relId);
    }

    // 2) Also try clean R-number (strip EC suffix) — the KEGG graph
    //    registers reactions under clean IDs with compound relationships.
    //    Only use if the clean entity has compound links (substrate_of/product_of),
    //    not just a catalog stub — otherwise the expanded highlight set floods
    //    the dim logic and kills the pulse contrast.
    const m = entityId.match(/^(R\d{5})/);
    if (m && m[1] !== entityId) {
        const cleanId = m[1];
        const cleanEntity = registry.get(cleanId);
        if (cleanEntity) {
            const subs = cleanEntity.getRel('substrate_of');
            const prods = cleanEntity.getRel('product_of');
            if (subs.size > 0 || prods.size > 0) {
                ids.add(cleanId);
                for (const relId of cleanEntity.allRelated) ids.add(relId);
            }
        }
    }

    return ids.size > 1 ? ids : null;
}

/** Expand a set of entity IDs to include all compounds in the same KEGG pathways.
 *  Only expands through pathways whose members include compound IDs (C-prefixed),
 *  NOT MetaDAG pathways that only contain reaction IDs — expanding those floods
 *  the highlight set and kills dim/pulse contrast. */
function _pathwayCompoundIds(directIds) {
    if (!directIds || !MC.entityRegistry) return directIds;
    const expanded = new Set(directIds);
    for (const id of directIds) {
        const entity = MC.entityRegistry.get(id);
        if (!entity) continue;
        const pathways = entity.getRel('in_pathway');
        for (const pwId of pathways) {
            const pw = MC.entityRegistry.get(pwId);
            if (!pw) continue;
            const members = pw.getRel('contains');
            // Only expand KEGG-style pathways (members include C-prefixed compounds)
            let hasCompounds = false;
            for (const mid of members) {
                if (mid.startsWith('C')) { hasCompounds = true; break; }
            }
            if (!hasCompounds) continue;
            expanded.add(pwId);
            for (const mid of members) expanded.add(mid);
        }
    }
    return expanded;
}

/** Find KEGG category name for an entity via its related compounds */
function _keggCategoryForEntity(entityId) {
    const reg = MC.entityRegistry;
    if (!reg) return null;
    const e = reg.get(entityId);
    if (e?.metadata?.category) return e.metadata.category;
    if (e) {
        for (const relId of e.allRelated) {
            const rel = reg.get(relId);
            if (rel?.metadata?.category) return rel.metadata.category;
        }
    }
    const m = entityId.match(/^(R\d{5})/);
    if (m && m[1] !== entityId) {
        const clean = reg.get(m[1]);
        if (clean) {
            for (const relId of clean.allRelated) {
                const rel = reg.get(relId);
                if (rel?.metadata?.category) return rel.metadata.category;
            }
        }
    }
    return null;
}

function _tickBreathe(time) {
    _ensureSceneRegistered();
    mcInteraction.tick(time);
}
function _findCubesByReaction(reactionId) { return mcInteraction.findCubesByDataId(reactionId); }

// Tooltip wrappers
const _tooltip = {
    show(reactionId, pathwayName, sampleKey, mouseEvt) {
        mcInteraction.showTooltip(reactionId || '?', pathwayName || '', mouseEvt);
    },
    hide() { mcInteraction.hideTooltip(); }
};
let _lastMouseEvt = null; // kept for tooltip positioning in renderCube
// ─────────────────────────────────────────────────────────────────────────────

export function renderCube() {
    requestAnimationFrame(renderCube);

    // Breathe animation (per-frame scale oscillation on hovered cubes)
    _tickBreathe(performance.now() / 1000);

    // Rest while the MetaDAG window is closed or minimized: the mouse counts as gone
    const _resting = !!metadagPanel && !metadagPanel.showing;

    // Only raycast when mouse is over the MetaDAG panel — prevents fighting with KEGG panel loop
    const _doRaycast = !_resting && (!metadagPanel || metadagPanel.mouseOver);
    const _orbitBlock = metadagPanel?._orbiting ?? false;

    // Mouse left MetaDAG panel → restore full KEGG network immediately
    if (!_doRaycast && _wasOverMetaDAG) {
        if (_pathwayHover.indices.length) {
            _setPathwayHover([]);
            _tooltip.hide();
        }
        _cancelPending = false;
        clearTimeout(_neighborhoodTimer);
        if (MC._restoreFullKeggNetwork) {
            MC._restoreFullKeggNetwork();
        }
    }
    _wasOverMetaDAG = _doRaycast;
    if (_resting) {
        reportHover('metacube', null);
        return;
    }

    // Always use the currently active camera if you sometimes swap it
    const _cam = (window.activeCamera && window.activeCamera.isCamera) ? window.activeCamera : camera;
    if (_doRaycast && !_orbitBlock) raycaster.setFromCamera(mouse, _cam);

    // 1) Build a robust target list (don’t assume a single container name)
    const targets = [];
    // Preferred explicit containers if you have them:
    if (MC.scene.allReactionsInstancesMeshes && MC.scene.allReactionsInstancesMeshes.children) {
        targets.push(...MC.scene.allReactionsInstancesMeshes.children);
    }
    // NEW: Add reaction lines to raycast targets
    if (MC.scene.allReactionsLines && MC.scene.allReactionsLines.children) {
        targets.push(...MC.scene.allReactionsLines.children);
    }
    if (MC.scene.reactionsGroup && MC.scene.reactionsGroup.children) {
        targets.push(...MC.scene.reactionsGroup.children);
    }
    // KEGG cubes are now in the KEGG RenderPanel — raycasted there independently
    // Fallback: traverse the main scene for InstancedMesh that carry our metadata
    if (window.scene && targets.length === 0) {
        window.scene.traverse(obj => {
            if (obj && obj.isInstancedMesh && obj.userData && (obj.userData.rxIdList || obj.userData.reactionIds)) {
                targets.push(obj);
            }
        });
    }

    let hitFound = false;

    if (_doRaycast && !_orbitBlock && targets.length && MC.settings.raycast) {
        const hits = raycaster.intersectObjects(targets, true);

        // Two-pass approach: first look for non-line hits, then fall back to lines
        let selectedHit = null;
        let lineHit = null;

        for (let i = 0; i < hits.length; i++) {
            const h = hits[i];
            const obj = h.object;

            // Priority 1: InstancedMesh (reaction cubes)
            if (obj && obj.isInstancedMesh) {
                const instanceId = (h.instanceId ?? -1);
                if (instanceId >= 0) {
                    const rxIds = obj.userData.rxIdList || obj.userData.reactionIds;
                    if (rxIds && rxIds[instanceId]) {
                        selectedHit = h;
                        break; // Found a cube hit, use it immediately
                    }
                }
            }

            // Priority 2: LineSegments (only store, don't break yet)
            if (!lineHit && obj && obj.isLineSegments) {
                const segmentIndex = Math.floor((h.index ?? 0) / 2);
                const rxIds = obj.userData.rxIdList;
                const reactionId = rxIds ? rxIds[segmentIndex] : undefined;
                if (reactionId) {
                    lineHit = h; // Store but keep looking for cubes
                }
            }

        }

        // Use cube hit if found, otherwise fall back to line hit
        const finalHit = selectedHit || lineHit;

        if (finalHit) {
            const obj = finalHit.object;

            if (obj.isInstancedMesh) {
                const instanceId = (finalHit.instanceId ?? -1);
                const rxIds = obj.userData.rxIdList || obj.userData.reactionIds;
                const basePos = obj.userData.basePositions;
                const reactionId = rxIds ? rxIds[instanceId] : undefined;

                MC.hover._hoveredReaction = {
                    reactionId,
                    instanceId,
                    mesh: obj,
                    point: finalHit.point,
                    basePosition: basePos ? basePos[instanceId] : null,
                    sampleKey: (obj.parent && obj.parent.name) ? obj.parent.name : null
                };
                hitFound = true;

                // Breathe the hovered cube — only change target when it changes
                // Skip breathe updates when cross-view is locked (preserves frozen highlights)
                if (!mcInteraction.isLocked && (!mcInteraction._targets.length || mcInteraction._targets[0].mesh !== obj || mcInteraction._targets[0].id !== instanceId)) {
                    // Metabolic category: KEGG cubes have it in userData, MetaDAG derives from EntityRegistry
                    const entityId = rxIds[instanceId];
                    const keggCat = obj.userData.isKegg
                        ? obj.userData.keggCategories?.[entityId] || null
                        : _keggCategoryForEntity(entityId);
                    // Cross-view: gather related IDs + find related cubes in other panels
                    const related = _crossViewIds(entityId);
                    const targets = [{ mesh: obj, id: instanceId }];
                    // Add directly related cubes from other scenes (pulse targets)
                    if (related) {
                        for (const relId of related) {
                            if (relId === entityId) continue;
                            const crossCubes = mcInteraction.findCubesByDataId(relId);
                            for (const c of crossCubes) {
                                if (c.mesh !== obj) targets.push(c);
                            }
                        }
                    }
                    // Expand highlight set with pathway members (visible but not pulsing)
                    const expanded = _pathwayCompoundIds(related);
                    _setBreatheTargets(targets, keggCat, expanded);

                    // Cross-tooltip: show in the KEGG panel what's being highlighted (locked: its own box there)
                    const keggPanel = MC.scene.keggPanel;
                    if (keggPanel && related && targets.length > 1 && !MC._sonLocked?.()) {
                        const crossCount = targets.length - 1;
                        const cleanM = entityId.match(/^(R\d{5})/);
                        const cleanRx = cleanM ? cleanM[1] : entityId;
                        const rxDesc = MC.data.reactionsDescription?.[cleanRx] || '';
                        const catLabel = keggCat ? `\n${keggCat}` : '';
                        mcInteraction.showCrossTooltip(
                            `${cleanRx} → ${crossCount} compound${crossCount > 1 ? 's' : ''}`,
                            (rxDesc || '') + catLabel,
                            keggPanel._contentEl
                        );
                    } else {
                        mcInteraction.hideCrossTooltip();
                    }

                    // MegaGraph: render focused neighborhood in SON panel
                    if (MC.megaGraph) {
                        const rxM = entityId.match(/^(R\d{5})/);
                        if (rxM) _triggerNeighborhood(rxM[1]);
                    }
                }

                let compositeKey = null;
                const bp = basePos ? basePos[instanceId] : null;
                if (bp && Array.isArray(MC.data.pathwayModels) && MC.data.pathwayModels.length) {
                    const pathwayIdx = Math.round(bp.y);
                    const pathwayModel = MC.data.pathwayModels[pathwayIdx];
                    const sample = (obj.parent && obj.parent.name) ? obj.parent.name : null;
                    if (pathwayModel && sample && reactionId) {
                        compositeKey = `${pathwayModel.id}|${sample}|${reactionId}`;
                    }
                }

                if (compositeKey && MC.hover._lastRayUuid && MC.hover._lastRayUuid !== compositeKey && typeof highlightElement === 'function') {
                    const prev = MC.hover._lastRayUuid;
                }

                if (compositeKey && MC.hover._lastRayUuid !== compositeKey && typeof highlightElement === 'function') {
                    MC.hover._lastRayUuid = compositeKey;
                    highlightElement(compositeKey, 'reaction', true);
                }

            } else if (obj.isLineSegments) {
                const segmentIndex = Math.floor((finalHit.index ?? 0) / 2);
                const rxIds = obj.userData.rxIdList;
                const reactionId = rxIds ? rxIds[segmentIndex] : undefined;

                if (reactionId) {
                    // Breathe ALL cubes sharing this reaction across all samples
                    let allCubes;
                    if (obj.userData.keggEdges) {
                        // KEGG pipe: look up connected compound cubes
                        allCubes = [];
                        const edge = obj.userData.keggEdges[reactionId];
                        if (edge) {
                            for (const cId of edge.substrates.concat(edge.products)) {
                                allCubes.push(...mcInteraction.findCubesByDataId(cId));
                            }
                        }
                    } else {
                        allCubes = _findCubesByReaction(reactionId);
                    }
                    if (!mcInteraction.isLocked && allCubes.length && (!mcInteraction._targets.length || mcInteraction._targets[0].id !== allCubes[0].id || mcInteraction._targets.length !== allCubes.length)) {
                        const related = _crossViewIds(reactionId);
                        const expanded = _pathwayCompoundIds(related);
                        _setBreatheTargets(allCubes, null, expanded);
                    }

                    MC.hover._hoveredReaction = {
                        reactionId,
                        segmentIndex,
                        mesh: obj,
                        point: finalHit.point,
                        basePosition: null,
                        sampleKey: (obj.parent && obj.parent.name) ? obj.parent.name : null
                    };
                    hitFound = true;

                    let compositeKey = null;
                    const xz = MC.data.allReactionsXZ[reactionId];
                    if (xz && Array.isArray(MC.data.pathwayModels)) {
                        const pathwayIndices = pathwayIndicesForReaction(reactionId);
                        if (pathwayIndices.size > 0) {
                            const firstIdx = Array.from(pathwayIndices)[0];
                            const pathwayModel = MC.data.pathwayModels[firstIdx];
                            const sample = (obj.name || obj.parent?.name) || null;
                            if (pathwayModel && sample && reactionId) {
                                compositeKey = `${pathwayModel.id}|${sample}|${reactionId}`;
                            }
                        }
                    }

                    if (compositeKey && MC.hover._lastRayUuid !== compositeKey && typeof highlightElement === 'function') {
                        MC.hover._lastRayUuid = compositeKey;
                        highlightElement(compositeKey, 'reaction', true);
                    }
                }
            }
        }
    }

    // PRISM's Raw Data table follows the reaction under the mouse (a link has no pathway)
    {
        const hr = hitFound ? MC.hover._hoveredReaction : null;
        const pathway = hr?.basePosition ? MC.data.pathwayModels?.[Math.round(hr.basePosition.y)]?.name : undefined;
        const sample = hr?.mesh?.isLineSegments ? hr.mesh.name : hr?.sampleKey;
        reportHover('metacube', hr ? rowKeys(pathway, sample, hr.reactionId) : null);
    }

    // Tooltip: show on hit, hide on miss
    if (hitFound && MC.hover._hoveredReaction) {
        const hr = MC.hover._hoveredReaction;
        if (hr.mesh?.userData?.isKegg) {
            // KEGG tooltip: compound ID + name + metabolic category
            const kn = hr.mesh.userData.keggNames;
            const kc = hr.mesh.userData.keggCategories;
            const name = kn?.[hr.reactionId] || '';
            const cat = kc?.[hr.reactionId] || '';
            const label = name + (cat ? `\n${cat}` : '');
            _tooltip.show(hr.reactionId || '?', label, null, _lastMouseEvt);
        } else {
            let pName = '';
            if (hr.basePosition && Array.isArray(MC.data.pathwayModels)) {
                const pIdx = Math.round(hr.basePosition.y);
                const pm = MC.data.pathwayModels[pIdx];
                if (pm) pName = pm.name;
            } else if (MC.hover._lastRayUuid) {
                const pts = MC.hover._lastRayUuid.split('|');
                if (pts.length >= 1) {
                    const pm = MC.data.pathwayModels?.find(m => m.id === pts[0]);
                    if (pm) pName = pm.name;
                }
            }
            _tooltip.show(hr.reactionId || '?', pName, hr.sampleKey, _lastMouseEvt);
        }
    }

    // Ghost envelope replaced by screen-space hover lock zone (above raycast section)

    // Pathway hover: every plane the mouse ray crosses, cube or not
    const _crossed = (_doRaycast && !_orbitBlock && !mcInteraction.isLocked && MC.settings.raycast)
        ? _pathwaysUnderMouse()
        : [];

    if (!hitFound && _doRaycast && !_orbitBlock) {
        // The mouse over nothing: what it was over is forgotten, so a click here is on empty space
        // (it re-selected the last hovered reaction while the cross-view lock held, Kaveh
        // 2026-11-02); that lock (a reaction selected) keeps its highlights
        if (!_crossed.length) _tooltip.hide();
        if (!mcInteraction.isLocked) {
            _clearBreathe();
            mcInteraction.hideCrossTooltip();
            _cancelNeighborhood();
        }
        MC.hover._hoveredReaction = null;

        if (MC.hover._lastRayUuid && typeof highlightElement === 'function') {
            const prev = MC.hover._lastRayUuid;
            MC.hover._lastRayUuid = null;

            // Parse the composite key
            const parts = prev.split('|');
            const isThisElementSelected = parts.length === 3 &&
                MC.selection._isReactionSelected &&
                MC.selection._isReactionSelected(parts[0], parts[2]);

            // Only unhighlight if THIS specific element is NOT selected
            if (!isThisElementSelected) {
                highlightElement(prev, 'reaction', false);

                // === NEW: Re-assert all active selections after closing hover ===
                const hasAnySelection = Array.isArray(MC.selection.selection) && MC.selection.selection.length > 0;
                if (hasAnySelection) {
                    // Re-trigger animations for all selected items to restore their visuals
                    MC.selection.selection.forEach(entry => {
                        if (entry.type === 'pathway') {
                            animateAccordion(entry.pathwayUUID, true, 0, true, null);
                        } else if (entry.type === 'reaction') {
                            // Build composite key for reactions
                            const pathwayModel = MC.data.pathwayModels?.find(m => m.id === entry.pathwayUUID);
                            if (pathwayModel) {
                                animateAccordion(entry.pathwayUUID, true, 0, true, entry.reactionId);
                            }
                        }
                    });
                }
            }
        }
    }





    if (_doRaycast && !_orbitBlock) _setPathwayHover(_crossed, { tooltip: !hitFound });
    _followPathwayHover();
    _updateSelectionNotice();
    _updateViewTitle();

    orbitControls.update();

    // Per-frame: flip pathway leaders to the camera-facing edge
    _updateLeaderSidesForCamera();

    // Use composer for all rendering (including pathways)
    if (composer) {
        composer.render();
    } else {
        // Fallback to regular rendering if composer isn't ready
        renderer.render(pathwaysScene, camera);
        renderer.render(mainScene, camera);
    }

    // Always render labels on top (they use CSS2DRenderer)
    labelRenderer.render(labelsScene, camera);
}

/**
 * Recursively dispose of an object and its children:
 *   - geometries
 *   - materials (including textures & maps)
 *   - any GPU resources on the material
 */
function disposeObject(obj) {
    // Dispose geometry
    if (obj.geometry) {
        obj.geometry.dispose();
    }

    // Dispose material(s)
    if (obj.material) {
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        materials.forEach(material => {
            // Dispose textures & maps on the material
            for (const key in material) {
                const value = material[key];
                if (value && typeof value.dispose === 'function') {
                    value.dispose();
                }
            }
            // Finally dispose the material itself
            material.dispose();
        });
    }

    // Recurse into children
    obj.children.forEach(child => disposeObject(child));
}

/**
 * Clears the entire scene: removes all children and disposes of their resources.
 * Optionally also clears the renderer’s internal lists.
 *
 * @param {THREE.Scene}    scene
 * @param {THREE.WebGLRenderer} [renderer] — if provided, will also clear its render lists
 */
function clearReactionsSet(reactionSet, renderer) {
    // Remove & dispose every child
    while (reactionSet.children.length > 0) {
        const child = reactionSet.children[0];
        reactionSet.remove(child);
        disposeObject(child);
    }

    // Convenient shortcut in r125+ to remove children—but you still need to dispose
    // scene.clear();

    // If you have a renderer, wipe its cached render lists so nothing lingers
    if (renderer && renderer.info && renderer.renderLists) {
        renderer.renderLists.dispose();
    }
}

export function clearAll() {
    // Remove & dispose every child
    clearReactionsSet(reactionsSet, renderer);

    // Clean up reaction labels
    if (MC.labels._reactionLabels) {
        MC.labels._reactionLabels.forEach(label => {
            if (label.parent) labelsScene.remove(label);
            if (label.element) label.element.remove();
        });
        MC.labels._reactionLabels.clear();
    }
}

// === REPLACEMENT: safer raycast-selection click handler ======================
// Location: MGS.2.GUI.js (replace the existing document.body 'click' listener)

function _installClickSelection() {
    // Helper: clicks inside UI elements we must ignore entirely
    function isInUI(el) {
        return !!(el.closest &&
            el.closest(
                [
                    '#sceneGraphTree',          // FancyTree panel
                    '.ui-menu',                 // jQuery-UI autocomplete dropdown
                    '.ui-dialog',               // dialog panels
                    '.prism-menubar'            // PRISM MenuBar
                ].join(', ')
            )
        );
    }

    // Resolve your renderer canvas (adjust if you mount a different element)
    function getCanvas() {
        // Prefer the actual three.js renderer if available
        if (window.renderer && window.renderer.domElement) return window.renderer.domElement;
        // Fallback to first canvas
        return document.querySelector('canvas');
    }

    let _clickDownAt = 0;
    document.body.addEventListener('mousedown', (e) => {
        if (e.button === 0) _clickDownAt = performance.now();
    }, true);

    document.body.addEventListener('click', function (evt) {
        // Selecting takes quick clicks (< 250ms hold), not drags/orbits
        const quick = performance.now() - _clickDownAt <= 250;

        // Only clicks on MetaCube's own elements (on its page: the whole page)
        if (!evt.target?.closest?.('.metacube')) return;

        // 1) Ignore clicks on checkboxes (as you already did)
        if (evt.target && evt.target.type === 'checkbox') return;

        // 2) Ignore clicks inside any UI control/overlay so FancyTree & dialogs behave normally
        if (isInUI(evt.target)) return;

        // 3) Only act when the click actually happened on the 3D canvas
        const canvas = getCanvas();
        if (!canvas || !canvas.isConnected) return;

        const path = (typeof evt.composedPath === 'function') ? evt.composedPath() : [];
        const clickedCanvas = path.length ? path.includes(canvas) : canvas.contains(evt.target);
        // The MetaSON view's clicks are its own (MGS.2.GUI.js _onKeggPanelClick)
        const sonCanvas = MC.scene.keggPanel?.canvas;
        if (sonCanvas && (path.includes(sonCanvas) || evt.target === sonCanvas)) return;

        // Get the fancytree instance
        const tree = $("#sceneGraphTree").fancytree("getTree");
        if (!tree) return;

        // Shift adds to the selection, Alt removes from it, a plain click replaces it (Kaveh 2026-11-02)
        const mode = _clickMode(evt);

        if (MC.hover._lastRayUuid == null) {
            const onMetaDAG = !!renderer && (path.includes(renderer.domElement) || evt.target === renderer.domElement);
            // A click on a plane: the first pathway the ray crosses
            if (onMetaDAG && _pathwayHover.indices.length) {
                const ids = _pathwayHover.indices.map((i) => MC.data.pathwayModels[i]?.id);
                if (quick) _applySelection(tree, _nodesByKeys(tree, ids), mode);
                return;
            }
            // Click on empty space: unlock cross-view if active; a plain click unselects everything
            // unless the camera moved for 200 ms during this press (Kaveh 2026-11-02)
            if (quick && mcInteraction.isLocked) mcInteraction.unlockCrossView();
            if (onMetaDAG && mode === 'replace' && !_cameraMovedDuringPress()) {
                _unselectAll(tree);
                MC._sonUnlock?.(); // the MetaSON view's lock too, whatever made it (Kaveh 2026-11-02)
            }
            return;
        }

        if (!quick) return;

        // <pathway>|<sample's group>|<reaction>: the sampling sites of the sample's species blink on PRISM's map
        sampleClicked(MC.hover._lastRayUuid.split("|")[1]);

        // ═══ FIX: Find the EXACT node using the full composite key ═══
        const exactNode = tree.getNodeByKey(MC.hover._lastRayUuid);
        if (exactNode) {
            _applySelection(tree, [exactNode], mode); // fires your existing select handlers
            exactNode.render();         // immediate UI refresh
        } else {
            // Fallback: if exact node not found, try finding by reaction ID
            const parts = MC.hover._lastRayUuid.split("|");
            const nodes = tree.findAll(parts[2]);
            if (nodes && nodes.length) {

                _applySelection(tree, nodes, mode);
                for (let i = 0; i < nodes.length; i++) {
                    const n = nodes[i];
                    n.render();
                    highlightElement(n.key, 'reaction', null, false);
                }
                /*const n = nodes[0];
                n.toggleSelected();
                n.render();*/
            }
        }
    }, { passive: true });
}


// === MICRO-PROFILER (TEMP) ===================================================
function _installProfiler() {
    // (1) Create or extend the global profiler object
    if (!window.__PROF) window.__PROF = {};
    const PROF = window.__PROF;

    // Core state & helpers (idempotent: only define if missing)
    if (typeof PROF.enabled !== 'boolean') PROF.enabled = false;           // flip to false to silence
    if (!PROF.buckets) PROF.buckets = new Map();                          // name -> { total, calls, max }
    if (!PROF.mark) {
        PROF.mark = function mark(name, dt) {
            if (!PROF.enabled) return;
            const b = PROF.buckets.get(name) || { total: 0, calls: 0, max: 0 };
            b.total += dt;
            b.calls += 1;
            if (dt > b.max) b.max = dt;
            PROF.buckets.set(name, b);
        };
    }
    if (!PROF.wrap) {
        PROF.wrap = function wrap(obj, fnName, label = fnName) {
            if (!obj || !obj[fnName] || obj[fnName].__wrapped__) return;
            const orig = obj[fnName];
            function wrapped(/* ...args */) {
                const t0 = performance.now();
                try { return orig.apply(this, arguments); }
                finally { PROF.mark(label, performance.now() - t0); }
            }
            wrapped.__wrapped__ = true;
            obj[fnName] = wrapped;
        };
    }
    if (PROF.tableInterval == null) PROF.tableInterval = null;

    if (!PROF.startTable) {
        PROF.startTable = function startTable(intervalMs = 1000, autoClear = false) {
            if (PROF.tableInterval) return;
            PROF.tableInterval = setInterval(() => {
                if (!PROF.enabled) return;
                const arr = [];
                PROF.buckets.forEach((v, k) => {
                    arr.push({
                        name: k,
                        total_ms: +v.total.toFixed(2),
                        calls: v.calls,
                        avg_ms: +(v.total / Math.max(1, v.calls)).toFixed(3),
                        max_ms: +v.max.toFixed(3),
                    });
                });
                arr.sort((a, b) => b.total_ms - a.total_ms);
                if (autoClear) console.clear();
                if (arr.length) {
                    console.table(arr.slice(0, 10));
                } else {
                    // Keep a heartbeat so you know the profiler is running
                    console.debug('[PROF] alive — no samples yet');
                }
            }, intervalMs);
        };
    }

    if (!PROF.stopTable) {
        PROF.stopTable = function stopTable() {
            if (PROF.tableInterval) {
                clearInterval(PROF.tableInterval);
                PROF.tableInterval = null;
            }
        };
    }

    // (2) Explicitly expose the ES module exports to window (no behavior change)
    //     This makes wrapping reliable even if bundling/module scoping hid the symbols.
    try { window.animateAccordion = window.animateAccordion || animateAccordion; } catch (e) { }
    try { window.highlightElement = window.highlightElement || highlightElement; } catch (e) { }
    try { window.selectElement = window.selectElement || selectElement; } catch (e) { }

    // Helpers commonly hit after highlight/select → accordion flow:
    try { window.startHighlightPulse = window.startHighlightPulse || startHighlightPulse; } catch (e) { }
    try { window.stopHighlightPulse = window.stopHighlightPulse || stopHighlightPulse; } catch (e) { }
    try { window.updateReactionLabelPositions = window.updateReactionLabelPositions || updateReactionLabelPositions; } catch (e) { }
    try { window.updatePathwayLabelPositions = window.updatePathwayLabelPositions || updatePathwayLabelPositions; } catch (e) { }
    try { window.updatePathwayLeaderPositions = window.updatePathwayLeaderPositions || updatePathwayLeaderPositions; } catch (e) { }
    try { window.updateReactionLeaderPositions = window.updateReactionLeaderPositions || updateReactionLeaderPositions; } catch (e) { }
    try { window.attachLabelsToLeaderEnds = window.attachLabelsToLeaderEnds || attachLabelsToLeaderEnds; } catch (e) { }
    try { window.updateReactionsOpacity = window.updateReactionsOpacity || updateReactionsOpacity; } catch (e) { }
    try { window.updatePathwaysOpacity = window.updatePathwaysOpacity || updatePathwaysOpacity; } catch (e) { }
    try { window.updateLinksOpacity = window.updateLinksOpacity || updateLinksOpacity; } catch (e) { }
    try { window.updateReactionsScale = window.updateReactionsScale || updateReactionsScale; } catch (e) { }
    try { window.enableBloomForHighlightedObjects = window.enableBloomForHighlightedObjects || enableBloomForHighlightedObjects; } catch (e) { }

    // (3) Wrap target functions (safe to call repeatedly; wrap() is idempotent)
    // Top-level entry points:
    PROF.wrap(window, 'highlightElement');
    PROF.wrap(window, 'selectElement');
    PROF.wrap(window, 'animateAccordion');

    // Hot helpers down the highlight/select path:
    [
        'startHighlightPulse',
        'stopHighlightPulse',
        'updateReactionLabelPositions',
        'updatePathwayLabelPositions',
        'updatePathwayLeaderPositions',
        'updateReactionLeaderPositions',
        'attachLabelsToLeaderEnds',
        'updateReactionsOpacity',
        'updatePathwaysOpacity',
        'updateLinksOpacity',
        'updateReactionsScale',
        'enableBloomForHighlightedObjects',
    ].forEach(fn => { try { PROF.wrap(window, fn); } catch (e) { } });

    // (4) Begin periodic console table (prints even if __PROF pre-existed)
    PROF.startTable(750 /*ms*/, false /*autoClear*/);
}
// ============================================================================
// ─────────────────────────────────────────────────────────────────────────────
// LMB hold-based selection suppression (NEW)
//  - If left mouse is held > 1000 ms, suppress any selectElement() calls
//    *since the 1000 ms threshold* and continue suppressing until 1000 ms
//    after the subsequent left-button mouseup.
// ─────────────────────────────────────────────────────────────────────────────
function __injectSelectSuppressionGate() {
    // Internal timer handle
    let __lmbHoldTimer = null;

    // Helper (no external references elsewhere)
    function __now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }

    // Start tracking on LMB down
    document.addEventListener('mousedown', function __lmbDownHandler(e) {
        if (e && e.button === 0) {
            MC.animation._lmbDown = true;
            MC.animation._lmbDownAt = __now();

            if (__lmbHoldTimer) { clearTimeout(__lmbHoldTimer); __lmbHoldTimer = null; }
            // At threshold, begin suppression "since then"
            __lmbHoldTimer = setTimeout(() => {
                if (MC.animation._lmbDown) {
                    const t = __now();
                    // Begin suppression from this moment forward
                    if (t > MC.animation._suppressSelectUntil) {
                        MC.animation._suppressSelectUntil = t; // immediate block (selects since now are dropped)
                    }
                }
            }, MC.animation.__SELECT_SUPPRESS_MS);
        }
    }, true);

    // On LMB up, extend suppression window by +threshold if the hold exceeded threshold
    document.addEventListener('mouseup', function __lmbUpHandler(e) {
        if (e && e.button === 0) {
            const t = __now();
            if (__lmbHoldTimer) { clearTimeout(__lmbHoldTimer); __lmbHoldTimer = null; }

            const held = MC.animation._lmbDownAt ? (t - MC.animation._lmbDownAt) : 0;
            // If we crossed the hold threshold (or suppression is already active), keep blocking for +threshold
            if (held >= MC.animation.__SELECT_SUPPRESS_MS || t <= MC.animation._suppressSelectUntil) {
                MC.animation._suppressSelectUntil = t + MC.animation.__SELECT_SUPPRESS_MS;
            }

            MC.animation._lmbDown = false;
            MC.animation._lmbDownAt = 0;
        }
    }, true);
}


/**
 * What this module did as it loaded, run once by MetaCube's start (start.js):
 * the KEGG catalogues, the page listeners, click selection, the profiler and
 * the hold-to-suppress gate.
 */
export async function startGeometry() {
    MC.data.pathwaysDescription = await loadPathwaysFromServer();
    MC.data.reactionsDescription = await loadReactionsFromServer();
    window.addEventListener('resize', onWindowResize, false);
    document.addEventListener('mousemove', e => { _lastMouseEvt = e; }, { passive: true });
    _installClickSelection();
    _installProfiler();
    __injectSelectSuppressionGate();
}
