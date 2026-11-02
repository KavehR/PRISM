/**
 * MGS.2.state.js — Metacube shared state singleton
 *
 * Centralizes all window.* globals into a structured MC namespace.
 * Object.defineProperty shims keep existing window.* access working.
 * Leaf-only module — no imports from geometry/GUI/ui to avoid cycles.
 */

export const MC = {

    // ── Project & data models ──────────────────────────────────────
    data: {
        currentProject:      null,   // MCProject (assigned by GUI.js)
        currentSample:       null,   // Sample    (assigned by GUI.js)
        allProjects:         [],
        pathwayModels:       [],
        uniqueReactions:     [],
        pathwayToReactionsMap: {},
        pathwaysDescription: null,   // loaded async in geometry.js
        reactionsDescription: null,  // loaded async in geometry.js
        allPathways:         [],
        allPathwaysNames:    [],
        pathwaysPositions:   [],
        allReactionsXZ:      [],
        reactionsInstances:  [],
    },

    // ── Three.js scene objects ─────────────────────────────────────
    scene: {
        allReactionsInstancesMeshes: null,  // THREE.Group
        allReactionsLines:          null,   // THREE.Group
        allPathwaysMesh:            null,   // InstancedMesh
        allPathwaysInstancesMeshes: [],
        gridGroup:                  null,   // THREE.Group
        primaryHighlightsPool:      null,   // THREE.Group
        secondaryHighlightsPool:    null,   // THREE.Group
        pathwaysMeshesMap:          {},     // uuid → index
        reactionMaterialClones:     [],
        reactionGeometryClones:     [],
        reactionLinesClones:        [],
        pathwaysTransforms:         [],
        pathwaysBaseYs:             null,   // Float32Array, set during animation
        pathwaysInstancedOpacity:   null,   // array, set during render
        reactionsMeshesMap:         {},
        reactionsGroup:             null,   // THREE.Group
        allReactionsInstances:      [],
    },

    // ── UI controls & boolean ops ──────────────────────────────────
    ui: {
        ui:                    null,   // UI class instance
        _settingsCtrls:        {},
        booleans:              { booleans: false },
        booleansCtrl:          null,
        ctrlA:                 null,   // jQuery selectmenu wrapper
        ctrlB:                 null,
        booleanOperator:       null,
        operand_A:             null,
        operand_B:             null,
        updateOperandsEnabled: null,   // function, assigned by GUI.js
        __wasBooleanTreeOnce:  false,

        // Venn / N-sample overlap analysis (mutually exclusive with booleans)
        venn: {
            enabled: false,
            mode: 'atLeastK',         // 'core','unique','exactK','atLeastK','exact' (starts on all: k 1)
            k: 1,
            selectedSamples: [],      // sample group IDs currently checked
            displayMode: 'isolate',   // 'isolate' or 'highlight'
            exactCombo: null,         // signature string for exact-combination mode
            colors: [],               // its levels' boxes, by N - k (0: in all N): '#rrggbb' picked, else the default
            layout: 'flower',         // 'flower' (a petal per sample) or 'nested' (the in ≥ k boxes)
            petalColors: {},          // the flower's petals, by sample id: '#rrggbb' picked, else the default
            _membership: null,        // cached membership result
            _boundingVolumes: [],     // THREE.Mesh[] for transparent cuboids
        },
        vennCtrl: null,
        __wasVennTreeOnce: false,
    },

    // ── Selection state & helpers ──────────────────────────────────
    selection: {
        selection:            [],
        _selectionIndex:      new Map(),
        _selectionExclusions: new Set(),

        _mkSelKey(type, pathwayUUID, reactionId = null) {
            return type === 'pathway'
                ? `pathway|${pathwayUUID}`
                : `reaction|${pathwayUUID}|${reactionId}`;
        },

        _addSelection(type, pathwayUUID, reactionId = null) {
            const s = MC.selection;
            const key = s._mkSelKey(type, pathwayUUID, reactionId);
            if (!s._selectionIndex.has(key)) {
                s.selection.push({ type, pathwayUUID, reactionId });
                s._selectionIndex.set(key, true);
            }
        },

        _removeSelection(type, pathwayUUID, reactionId = null) {
            const s = MC.selection;
            const key = s._mkSelKey(type, pathwayUUID, reactionId);
            if (s._selectionIndex.has(key)) {
                s._selectionIndex.delete(key);
                s.selection = s.selection.filter(
                    e => s._mkSelKey(e.type, e.pathwayUUID, e.reactionId) !== key
                );
            }
        },

        _isPathwaySelected(pathwayUUID) {
            return MC.selection._selectionIndex.has(`pathway|${pathwayUUID}`);
        },

        _hasAnyReactionSelectedInPathway(pathwayUUID) {
            for (const k of MC.selection._selectionIndex.keys()) {
                if (k.startsWith(`reaction|${pathwayUUID}|`)) return true;
            }
            return false;
        },

        _isReactionSelected(pathwayUUID, reactionId) {
            return MC.selection._selectionIndex.has(
                `reaction|${pathwayUUID}|${reactionId}`
            );
        },

        _hasAnySelection: null,  // function ref, may be set externally
    },

    // ── Sort & scale settings ──────────────────────────────────────
    settings: {
        sortReactionsBy: 'reaction',
        sortPathwaysBy:  'pathway',
        currentScaleX:   undefined,
        currentScaleY:   undefined,
        currentScaleZ:   undefined,
        raycast:         true,
        _pathwayPlaneBaseWidth: null,  // cached layout metric
    },

    // ── Hover tracking ─────────────────────────────────────────────
    hover: {
        _hoveredReaction: null,
        _lastRayUuid:     null,
        _hoverCtx:        { type: null, pathwayUUID: null, reactionId: null },
        _hoveredReactionId: null,
    },

    // ── CSS2D label maps ───────────────────────────────────────────
    labels: {
        _reactionLabels:      new Map(),
        _pathwayLabels:       new Map(),
        _pathwayLeaders:      new Map(),
        _reactionIdToNodeKey: new Map(),
    },

    // ── Animation, scheduler, perf switches ────────────────────────
    animation: {
        _accordionEpoch:      0,
        _highlightIdx:        null,
        __ACC_QUEUE:          new Map(),
        __ACC_LAST:           new Map(),
        __ACC_RAF:            0,
        _lmbDown:             false,
        _lmbDownAt:           0,
        _suppressSelectUntil: 0,
        __SELECT_SUPPRESS_MS: 1000,
        MC_ANIM_OFF:          false,
        MC_LABELS_OFF:        false,
        MC_PULSE_FREEZE:      false,
    },

    // ── Cross-module function references ───────────────────────────
    functions: {
        rebuildGeometry:                    null,
        exitBooleanTreeMode:                null,
        ensureSceneGraphMatchesBooleanMode: null,
        __buildSceneGraphSourceNormal:      null,
        __buildSceneGraphSourceBoolean:     null,
        getVennFilteredRows:                null,   // returns { rows, layerColors } for geometry builder
        computeVennMembership:              null,   // recomputes membership from current project
        applyVennLayout:                    null,   // full derived spatial layout (called after rebuildGeometry when Venn active)
        _refreshVennSampleCheckboxes:       null,   // UI refresh
        _refreshVennComboDropdown:          null,   // UI refresh
    },
};

// ── Where MetaCube puts its elements ───────────────────────────────
// Its page's body; inside PRISM, its .metacube root (plugin.js)

let _root = null;
export const mcRoot = () => _root ?? document.body;
export function setMcRoot(el) {
    _root = el;
}

// ── Window shims ───────────────────────────────────────────────────
// Proxy every MC property to window.* so existing code is unaffected.

function _shim(prop, obj) {
    Object.defineProperty(window, prop, {
        get()  { return obj[prop]; },
        set(v) { obj[prop] = v; },
        configurable: true,
        enumerable:   true,
    });
}

// The names declared above, set up once by MetaCube's start (start.js)
const _SHIMMED = Object.values(MC).flatMap((sub) => Object.keys(sub).map((key) => [key, sub]));

export function installWindowShims() {
    for (const [key, sub] of _SHIMMED) _shim(key, sub);
}
