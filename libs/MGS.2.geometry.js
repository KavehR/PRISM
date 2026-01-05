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

// === TEMP PERF SWITCHES (safe to remove later) ===============================
// Turn *all* pulses/tweens off (rings, reaction pulse). Keeps visuals static.
if (window.MC_ANIM_OFF === undefined) window.MC_ANIM_OFF = false;
// Skip CSS2D label layout/position updates in highlight path.
if (window.MC_LABELS_OFF === undefined) window.MC_LABELS_OFF = false; // set true if labels heavy
// Freeze any per-frame “pulseFactor” at 0 (or at max if you prefer) in loops.
if (window.MC_PULSE_FREEZE === undefined) window.MC_PULSE_FREEZE = false;

export let mainScene, labelsScene, pathwaysScene;
export let renderer, labelRenderer, camera, orbitControls, raycaster, mouse;

// ─────────────────────────────────────────────────────────────
// Raycast hover state (module-scope, NOT redeclared anywhere else)
// ─────────────────────────────────────────────────────────────
if (!window._hoveredReaction) window._hoveredReaction = null; // external read-only contract

// Last UUID we triggered via raycast (prevents redundant calls)
if (!window._lastRayUuid) window._lastRayUuid = null;


// Map reactionId -> FancyTree node.key (composite uuid used by highlightElement)
if (!window._reactionIdToNodeKey) window._reactionIdToNodeKey = new Map();

window.pathwaysMeshesMap = window.pathwaysMeshesMap || {};

window.raycast = window.raycast || true;





export const gridRes = 100;

let pathwayHighlight;

let depthWrite = true;

window.allPathways = [];
window.allPathwaysNames = [];

window.pathwaysPositions = [];
window.allReactionsXZ = [];
window.reactionsInstances = [];

window.allPathwaysInstancesMeshes = [];

window.rebuildGeometry = rebuildGeometry;

//window.sortBy = "pathway";
window.sortReactionsBy = "reaction";

window.sortPathwaysBy = "pathway";

window.reactionMaterialClones = [];
window.reactionGeometryClones = [];
window.reactionLinesClones = [];

// === Hover tracking (non-breaking) ============================================
// Tracks the last hovered context so we can properly close hover-only visuals.
if (!window._hoverCtx) {
    window._hoverCtx = {
        type: null,            // "pathway" | "reaction"
        pathwayUUID: null,     // string
        reactionId: null       // string | null
    };
}


// Returns true if THIS pathway must stay open because of selection state.
function _isPathwayOpenBySelection(pathwayUUID) {
    if (!pathwayUUID) return false;
    try {
        const pathwaySelected = !!window._isPathwaySelected(pathwayUUID);
        const hasRxSelected = !!window._hasAnyReactionSelectedInPathway(pathwayUUID);
        return (pathwaySelected || hasRxSelected);
    } catch (e) {
        console.warn('[hover] _isPathwayOpenBySelection error:', e);
        return false;
    }
}



function _closePreviousHoverIfAny() {
    const h = window._hoverCtx;
    if (!h || !h.pathwayUUID) return;

    // If selection requires this pathway to remain open, re-assert "open" instead of closing it.
    let shouldStayOpen = false;
    try {
        shouldStayOpen = _isPathwayOpenBySelection(h.pathwayUUID);

        // Extra guard: if the hovered item was a reaction AND that reaction is selected, keep open.
        if (!shouldStayOpen && h.type === 'reaction' && h.reactionId) {
            try {
                if (typeof window._isReactionSelected === 'function') {
                    shouldStayOpen = !!window._isReactionSelected(h.pathwayUUID, h.reactionId);
                }
            } catch (e) {
                // ignore
            }
        }
    } catch (e) {
        console.warn('[hover] selection check failed:', e);
    }

    try {
        // Re-assert the correct visual state for that pathway:
        // - if selected (or has selected reactions) => isOpening = true
        // - otherwise => close hover-only visuals (isOpening = false)
        animateAccordion(
            h.pathwayUUID,
            /* isOpening */ !!shouldStayOpen,
            /* duration  */ 0,
            /* isSelect  */ false,
            /* hoveredReactionId */ null
        );
    } catch (e) {
        console.warn('[hover] Failed to reconcile previous hover:', e);
    }

    // Clear hover state
    window._hoverCtx.type = null;
    window._hoverCtx.pathwayUUID = null;
    window._hoverCtx.reactionId = null;
}


// Open hover visuals for a new hovered item (records the hover context first).
function _openNewHover(type, pathwayUUID, reactionId) {
    // Record hover state BEFORE applying visuals so subsequent calls can close it.
    window._hoverCtx.type = type || null;
    window._hoverCtx.pathwayUUID = pathwayUUID || null;
    window._hoverCtx.reactionId = reactionId || null;

    try {
        // We "open" hover on that pathway.
        // Passing hoveredReactionId lets your animateAccordion keep/open the proper rings/labels.
        animateAccordion(pathwayUUID, /*isOpening*/ true, /*duration*/ 0, /*isSelect*/ false, /*hoveredReactionId*/ reactionId || null);
    } catch (e) {
        console.warn('[hover] Failed to open new hover:', e);
    }
}




export const reactionGeometry = new THREE.BoxGeometry(1.0, 1.0, 1.0);
export const linkGeometry = new THREE.BoxGeometry(1.0, 1.0, 1.0);
export const pathwayGeometry = new THREE.PlaneGeometry(101, 101, 1, 1);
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
        // Fetch the file. The path is relative to your HTML file.
        const response = await fetch('libs/kegg_pathways.json');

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

window.pathwaysDescription = await loadPathwaysFromServer();

async function loadReactionsFromServer() {
    try {
        // Fetch the file. The path is relative to your HTML file.
        const response = await fetch('libs/kegg_reactions.json');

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

window.reactionsDescription = await loadReactionsFromServer();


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
    if (window.allReactionsInstancesMeshes) {
        window.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) {
                materials[obj.uuid] = obj.material;
            }
        });
    }

    // Store line materials (with null check)
    if (window.allReactionsLines) {
        window.allReactionsLines.traverse(obj => {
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
            // Keep your existing glow shader modifications
            shader.vertexShader = shader.vertexShader.replace(
                '#include <common>',
                /*glsl*/`
#include <common>

// Attributes for opacity and glow passed per-instance
attribute float instancedOpacity;
attribute float instancedGlowLength;
attribute float instancedGlowIntensity;

// Varyings to pass data from vertex to fragment shader
varying float vInstanceOpacity;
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

// Apply the final color along with the per-instance opacity.
gl_FragColor = vec4( finalColor, diffuseColor.a * vInstanceOpacity );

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
export function openTaxonomyGraph() {

    ui.initTaxonomyGraphDialog();
}

export function setupScenes() {

    renderer = new THREE.WebGLRenderer(); //console.info("WebGLRenderer created");
    renderer.setPixelRatio(window.devicePixelRatio); //console.info("renderer / device window pixel ratio synced");
    renderer.setSize(window.innerWidth, window.innerHeight); //console.info("renderer to window size set");

    const sceneContainer = document.getElementById("sceneContainer");


    pathwayMaterial.opacity = MC_UI.settingsGUIParameters.pathways_opacity;
    // Create a canvas and get its WebGL2 rendering context


    // 4b) Append Three.js canvas into that
    sceneContainer.appendChild(renderer.domElement);

    // 4c) Size it to fit the container
    renderer.setSize(
        sceneContainer.clientWidth,
        sceneContainer.clientHeight
    );


    labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0px';
    document.body.appendChild(labelRenderer.domElement);




    raycaster = new THREE.Raycaster();
    raycaster.params.Line.threshold = 0.5;
    mouse = new THREE.Vector2();


    // ─────────────────────────────────────────────────────────────
    // CSS2D label hover → gate raycasting
    // Place this block once, after renderers are appended to the DOM
    // ─────────────────────────────────────────────────────────────
    (function initCss2DHoverRaycastGate() {
        // Make sure the flag exists and defaults to true
        if (typeof window.raycast !== 'boolean') window.raycast = true;

        // Match your label DOMs (adjust only if your classes differ)
        const LABEL_HOVER_SELECTOR = '.reactionLabel__content, .pathwayLabel__content';

        // We use pointer events in capture phase so it works with nested elements
        document.addEventListener('pointerover', function (e) {
            const el = e.target && e.target.closest ? e.target.closest(LABEL_HOVER_SELECTOR) : null;
            if (el) {
                window.raycast = false;
            }
        }, true);

        document.addEventListener('pointerout', function (e) {
            // When leaving, ensure the new hovered element (relatedTarget) isn't still inside a label
            const toEl = e.relatedTarget && (e.relatedTarget.closest ? e.relatedTarget.closest(LABEL_HOVER_SELECTOR) : null);
            if (!toEl) {
                setTimeout("window.raycast = true;", 1000);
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

    // Also listen on CSS2D overlay if present (often sits above canvas)
    if (labelRenderer && labelRenderer.domElement) {
        // Ensure CSS does NOT block events unless you need DOM interactivity there:
        // labelRenderer.domElement.style.pointerEvents = 'none'; // ← uncomment if you do NOT click labels
        labelRenderer.domElement.addEventListener('pointermove', (e) => _updateMouseFromEvent(e, labelRenderer.domElement), { passive: true });
    }

    // Safety net: window-level (helps if something else overlays the canvas)
    window.addEventListener('pointermove', (e) => {
        // Use canvas rect for normalization (consistent NDC)
        _updateMouseFromEvent(e, renderer.domElement);
    }, { passive: true });




    camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 1, 10000);

    camera.position.set(-360, 168, 240);

    camera.near = 0.5;
    camera.far = 10000;
    camera.updateProjectionMatrix();



    orbitControls = new OrbitControls(camera, labelRenderer.domElement);

    orbitControls.object.position.set(-100, 100, 150);
    orbitControls.target = new THREE.Vector3(50, 30, 50);

    orbitControls.addEventListener('start', () => {


    });
    orbitControls.addEventListener('end', () => {

    });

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
    //ui.initTaxonomyGraphDialog();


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

    window.gridGroup = createGrid(gridDimensions, gridMin, gridMax, gridLines, gridColor, 1.0);

    const axesHelper = new THREE.AxesHelper(5);

    axesHelper.setColors("rgba(255,0,0,1)", "rgba(0,255,0,1)", "rgba(0,0,255,1)");

    axesHelper.position.set(0, 0, 0);

    mainScene.add(axesHelper);

    mainScene.add(window.gridGroup);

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

    window.secondaryHighlightsPool = new THREE.Group();
    const poolSize = 50; // Max number of simultaneous secondary highlights
    for (let i = 0; i < poolSize; i++) {
        const secondary = new Line2(highlightGeom.clone(), secondaryHighlightMat);
        secondary.visible = false;
        secondary.renderOrder = 998; // Just below primary
        secondary.frustumCulled = false;
        secondary.geometry.applyMatrix4(swapXZMatrix);
        window.secondaryHighlightsPool.add(secondary);
    }
    mainScene.add(window.secondaryHighlightsPool);

    // --- NEW: Pool of primary (red) highlighters to support additive selection+hover ---
    if (!window.primaryHighlightsPool) {
        window.primaryHighlightsPool = new THREE.Group();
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
            window.primaryHighlightsPool.add(prim);
        }
        mainScene.add(window.primaryHighlightsPool);
    }


    // --- END NEW ---


}


// Add this after setupScenes() function
export function initPostProcessing() {
    setupPostProcessing();
}


export function createGrid(dimensions, gridMin, gridMax, gridLines, gridColor, gridOpacity) {

    const linesGroup = new THREE.Group();

    for (var i = 0; i < dimensions.length; i++) {

        //console.log(dimensions[i]);

        if (dimensions[i] === "X") {

            for (var j = 0; j <= gridLines; j++) {

                var lineMaterial = new THREE.LineBasicMaterial({ color: gridColor[i], opacity: MC_UI.settingsGUIParameters.grid_opacity, transparent: true, depthWrite: depthWrite });
                const points = [];

                points.push(new THREE.Vector3(j, 0.0, 0));
                points.push(new THREE.Vector3(j, 0.0, gridLines));

                const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
                const line = new THREE.Line(lineGeometry, lineMaterial);

                linesGroup.add(line);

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
                gridLabel2.position.set(j, -1, 102);
                gridLabel2.center.set(0, 1);
                gridLabel2.visible = false;

                labelsScene.add(gridLabel2);

            }



        }

        if (dimensions[i] === "Z") {

            for (var j = 0; j <= gridLines; j++) {
                var lineMaterial = new THREE.LineBasicMaterial({ color: gridColor[i], opacity: MC_UI.settingsGUIParameters.grid_opacity, transparent: true });

                const points = [];

                points.push(new THREE.Vector3(0, 0.0, j));
                points.push(new THREE.Vector3(gridLines, 0.0, j));

                const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
                const line = new THREE.Line(lineGeometry, lineMaterial);
                linesGroup.add(line);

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
                gridLabel2.position.set(102, -1, j);
                gridLabel2.center.set(0, 1);
                gridLabel2.visible = false;

                labelsScene.add(gridLabel2);

            }


        }



    }


    linesGroup.position.set(0, -0.5, 0);

    linesGroup.renderOrder = 1;

    return linesGroup;

}


export function buildGeometry() {
    samplesReady = false;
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
    if (!window.allReactionsInstancesMeshes) return false;

    clearGroup(window.allReactionsInstancesMeshes);
    clearGroup(window.allReactionsLines);

    samplesReady = false;
    updatePathways();
    updateReactions();

    // Reinitialize post-processing with new geometry
    initPostProcessing();

    return new Promise((resolve, reject) => {
        setTimeout(() => {
            samplesReady = true;
            resolve();
        }, 0);
    });
}

// Add this function to handle window resize
function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.setSize(window.innerWidth, window.innerHeight);

    // Update composer and bloom pass sizes
    if (composer) {
        composer.setSize(window.innerWidth, window.innerHeight);
    }
    if (bloomPass) {
        bloomPass.setSize(window.innerWidth, window.innerHeight);
    }
}

// Add the event listener in setupScenes()
window.addEventListener('resize', onWindowResize, false);


export function updatePathways() {

    // ── 1) Gather & sort pathways ──────────────────────────
    const rows = [];
    window.currentProject.children.forEach(child => {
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
    const mode = window.sortPathwaysBy;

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

    window.allPathwaysNames = names;
    window.pathwaysPositions = Object.fromEntries(names.map((p, i) => [p, i]));

    window.pathwayToReactionsMap = {};
    for (const [pw, rx] of rows) {
        if (!window.pathwayToReactionsMap[pw]) {
            window.pathwayToReactionsMap[pw] = new Set();
        }
        window.pathwayToReactionsMap[pw].add(rx);
    }


    // ── 2) Ensure stable Pathway models ────────────────────
    // Always reorder models to match the new `names` order.
    // Reuse existing instances when possible (preserves IDs & tree nodes).
    if (!window.pathwayModels) window.pathwayModels = [];

    const existingByName = Object.fromEntries(
        window.pathwayModels.map(m => [m.name, m])
    );

    // Rebuild the array in the *current* sorted order.
    window.pathwayModels = names.map(pw => {
        let m = existingByName[pw];
        if (!m) {
            m = new bioModels.Pathway(pw, "");
            m.title = pw;
        }
        return m;
    });

    // ── 3) Tear down old InstancedMesh ─────────────────────
    if (window.allPathwaysMesh) {
        pathwaysSet.remove(window.allPathwaysMesh);
        window.allPathwaysMesh.geometry.dispose();
        const mat = window.allPathwaysMesh.material;
        Array.isArray(mat) ? mat.forEach(m => m.dispose()) : mat.dispose();
        window.allPathwaysMesh = null;
    }

    // ── 4) Build new InstancedMesh ─────────────────────────
    const count = names.length;

    const mesh = new THREE.InstancedMesh(
        pathwayGeometry, pathwayMaterial.clone(), count
    );

    const opacities = new Float32Array(count).fill(0.1);
    mesh.geometry.setAttribute('instancedOpacity', new THREE.InstancedBufferAttribute(opacities, 1));
    window.pathwaysInstancedOpacity = opacities; // optional: store reference for external access

    mesh.renderOrder = 0;
    mesh.frustumCulled = false;
    mesh.material.transparent = true;
    mesh.material.depthWrite = false;
    mesh.material.depthTest = false;
    mesh.material.needsUpdate = true;


    if (!mesh.material.userData.patchedForOpacity) {
        mesh.material.onBeforeCompile = shader => {
            shader.vertexShader = shader.vertexShader.replace(
                '#include <common>',
                `
        #include <common>
        attribute float instancedOpacity;
        varying float vInstanceOpacity;
        `
            ).replace(
                '#include <begin_vertex>',
                `
        #include <begin_vertex>
        vInstanceOpacity = instancedOpacity;
        `
            );
            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <common>',
                `
        #include <common>
        varying float vInstanceOpacity;
        `
            );

            // PATCH output alpha!
            shader.fragmentShader = shader.fragmentShader.replace(
                '#include <dithering_fragment>',
                `
        // PATCHED: set opacity by vInstanceOpacity
        gl_FragColor = vec4( outgoingLight, diffuseColor.a * vInstanceOpacity);
        `
            );

            //console.log("shader.fragmentShader", shader.fragmentShader);
        };

        mesh.material.userData.patchedForOpacity = true;


    }




    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    pathwaysSet.add(mesh);
    window.allPathwaysMesh = mesh;

    window.pathwaysMeshesMap = {};
    window.pathwaysTransforms = [];

    // ── 5) Update scene graph and record transforms ────────
    const tree = $("#sceneGraphTree").fancytree("getTree");
    const rootNode = tree.getNodeByKey("mcproject");
    const sampleNodes = rootNode.children || [];
    const samples = window.currentProject.children;
    const dummy = new THREE.Object3D();

    window.pathwayModels.forEach((model, idx) => {

        const pw = model.name;

        // a) record index & transform
        window.pathwaysMeshesMap[model.id] = idx;
        dummy.rotation.set(Math.PI / 2, 0, 0);

        // --- Compute extents from reactions of this pathway (like in buildGroup) ---
        const rxList = pwToList[pw] || [];
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let i = 0; i < rxList.length; i++) {
            const xz = window.allReactionsXZ[rxList[i]];
            if (!xz) continue;
            const x = xz[0], z = xz[1];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }

        const xScale = MC_UI.settingsGUIParameters.reactions_X_scale || 1;
        const yScale = MC_UI.settingsGUIParameters.reactions_Y_scale || 1;
        const zScale = MC_UI.settingsGUIParameters.reactions_Z_scale || 1;
        const gridCellSize = (typeof window.gridCellSize === 'number' ? window.gridCellSize : 0.01);
        const hasExtent = Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minZ) && Number.isFinite(maxZ);

        const midX = hasExtent ? (minX + maxX) * 0.5 : (gridRes * 0.5);
        const midZ = hasExtent ? (minZ + maxZ) * 0.5 : (gridRes * 0.5);
        const scaleX = hasExtent ? Math.max((maxX - minX) * gridCellSize, 0.0001) : 1;
        const scaleZ = hasExtent ? Math.max((maxZ - minZ) * gridCellSize, 0.0001) : 1;

        // Position pathway plate at reaction span center (Z in world uses zScale)
        dummy.position.set(midX * xScale, window.pathwaysPositions[pw], midZ * zScale);

        // Keep cached transforms consistent with buildGroup()
        if (!window.pathwaysTransforms[idx]) {
            window.pathwaysTransforms[idx] = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), scale: new THREE.Vector3() };
        }

        // Store UN-SCALED base transforms. Rendering paths will apply the *current* scale.
        window.pathwaysTransforms[idx].quat.copy(dummy.quaternion);
        window.pathwaysTransforms[idx].pos.set(midX, window.pathwaysPositions[pw], midZ);
        window.pathwaysTransforms[idx].scale.set(scaleX, scaleZ, 1);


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



export function updateReactions() {
    // Read the authoritative current scale set by updateReactionsScale()
    const xScale = Number.isFinite(window.currentScaleX)
        ? window.currentScaleX
        : (parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1);

    const yScale = Number.isFinite(window.currentScaleY)
        ? window.currentScaleY
        : (parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1);

    const zScale = Number.isFinite(window.currentScaleZ)
        ? window.currentScaleZ
        : (parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1);


    // ──────────────────────────────────────────────────────────────────────────
    // UI helpers (LOCAL to this function; no globals added)
    // Build sampleKey → fancytree node map (aligned with window.currentProject.children)
    const tree = $("#sceneGraphTree").fancytree("getTree");
    const rootNode = tree.getNodeByKey("mcproject");
    const sampleNodes = (rootNode && rootNode.children) ? rootNode.children : [];
    const sampleNodeByKey = {};
    if (window.currentProject && Array.isArray(window.currentProject.children)) {
        window.currentProject.children.forEach((child, i) => {
            const node = sampleNodes[i];
            if (node) sampleNodeByKey[child.key] = node;
        });
    }

    // pathwayName → model (so we can get model.id quickly)
    const pathwayModelByName = {};
    if (Array.isArray(window.pathwayModels)) {
        window.pathwayModels.forEach(m => { pathwayModelByName[m.name] = m; });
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
    window.currentProject.children.forEach(child => {
        child.children[0].data.forEach(row => {
            if (!row[0].startsWith("unknown")) allRows.push(row);
        });
    });

    // 1) Sort unique reactions (UNCHANGED except bugfixes for typos in 'uniqueReactions' vars)
    const mode = window.sortReactionsBy;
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
    window.allReactionsXZ = {};
    uniqueRx.forEach((rx, i) => {
        window.allReactionsXZ[rx] = [i % W, Math.floor(i / W)];
    });
    window.uniqueReactions = uniqueRx;

    // 3) Tear down old (UNCHANGED)
    if (window.allReactionsInstancesMeshes) {
        clearGroup(window.allReactionsInstancesMeshes);
    } else {
        window.allReactionsInstancesMeshes = new THREE.Group();
        mainScene.add(window.allReactionsInstancesMeshes);
    }

    if (window.allReactionsLines) {
        clearGroup(window.allReactionsLines);
    } else {
        window.allReactionsLines = new THREE.Group();
        mainScene.add(window.allReactionsLines);
    }

    window.allReactionsInstances = [];

    // small helper to build one group from rows
    function buildGroup(sampleKey, rows) {
        const instances = {};
        const pathwayExtents = {};

        // ── NEW: For UI insertion, collect reactions per pathway for this sample
        const reactionsPerPathway = {};

        rows.forEach(([pw, , rx]) => {
            const [x, z] = window.allReactionsXZ[rx];
            const y = window.pathwaysPositions[pw];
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

        window.allReactionsInstances.push(instances);

        const grp = new THREE.Group();
        grp.name = sampleKey;
        window.allReactionsInstancesMeshes.add(grp);

        const total = Object.values(instances).reduce((s, o) => s + o.ys.length, 0);
        reactionMaterial.opacity = MC_UI.settingsGUIParameters.reactions_opacity;

        // Clone the material for safe shader patching
        const geometryClone = reactionGeometry.clone();
        const reactionMaterialClone = reactionMaterial.clone();

        window.reactionGeometryClones.push(geometryClone);

        window.reactionMaterialClones.push(reactionMaterialClone);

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
                // -- VERTEX SHADER MODIFICATIONS --
                shader.vertexShader = shader.vertexShader.replace(
                    '#include <common>',
            /*glsl*/`
#include <common>

// Attributes for opacity and glow passed per-instance
attribute float instancedOpacity;
attribute float instancedGlowLength;
attribute float instancedGlowIntensity;

// Varyings to pass data from vertex to fragment shader
varying float vInstanceOpacity;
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

// Apply the final color along with the per-instance opacity.
gl_FragColor = vec4( finalColor, diffuseColor.a * vInstanceOpacity );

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

            const lines = new THREE.LineSegments(
                geo,
                new THREE.ShaderMaterial({
                    uniforms: {},
                    vertexShader: `
                        attribute float opacity;
                        attribute vec3 color;
                        varying float vOpacity;
                        varying vec3 vColor;
                        void main() {
                            vOpacity = opacity;
                            vColor = color;
                            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                        }
                    `,
                    fragmentShader: `
                        varying float vOpacity;
                        varying vec3 vColor;
                        void main() {
                            gl_FragColor = vec4(vColor, vOpacity );
                            if (gl_FragColor.a < 0.01) discard;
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

            window.allReactionsLines.add(lines);
        }

        window.gridCellSize = 0.01;

        // Pathway extent updates (UNCHANGED)
        if (window.allPathwaysMesh && window.pathwaysMeshesMap && window.pathwaysTransforms) {
            const mesh = window.allPathwaysMesh;
            const dummy = new THREE.Object3D();
            Object.entries(pathwayExtents).forEach(([pw, ext]) => {
                const idx = window.pathwaysMeshesMap[window.pathwayModels.find(m => m.name === pw).id];
                const pathwayY = window.pathwaysTransforms[idx].pos.y;

                const midX = ((ext.minX + ext.maxX) / 2.0);
                const midZ = ((ext.minZ + ext.maxZ) / 2.0);
                const scaleX = ((ext.maxX - ext.minX) || 1) * gridCellSize;
                const scaleZ = ((ext.maxZ - ext.minZ) || 1) * gridCellSize;

                window.pathwaysTransforms[idx].scale.set(scaleX, scaleZ, 1);
                window.pathwaysTransforms[idx].pos.set(midX, pathwayY, midZ);

                dummy.position.set(midX * xScale, pathwayY * yScale, midZ * zScale);
                dummy.rotation.set(Math.PI / 2, 0, 0);
                dummy.scale.set(scaleX * xScale, scaleZ * zScale, 1 * yScale);
                dummy.updateMatrix();
                mesh.setMatrixAt(idx, dummy.matrix);
            });
            mesh.instanceMatrix.needsUpdate = true;
        }


    }



    // 4) Build per-sample or boolean mode (UNCHANGED)
    const isBooleanMode = !!(window.booleans && (typeof window.booleans === 'object' ? window.booleans.booleans : window.booleans));
    if (!isBooleanMode) {
        window.currentProject.children.forEach(child => {
            const sampleKey = child.key; // Sample.id
            const rows = child.children[0].data.filter(r => window.uniqueReactions.includes(r[2]));
            buildGroup(sampleKey, rows);
        });

    } else {
        const op = window.booleanOperator && window.booleanOperator.selectEl ? window.booleanOperator.selectEl.value : '';
        const idA = window.ctrlA && window.ctrlA.selectEl ? window.ctrlA.selectEl.value : '';
        const idB = window.ctrlB && window.ctrlB.selectEl ? window.ctrlB.selectEl.value : '';

        if (!op || !idA) {
            // Nothing to build
            return;
        }

        const filterRows = (id) => {
            const parent = window.currentProject.children.find(c => c.id === id);
            if (!parent || !parent.children || !parent.children[0] || !Array.isArray(parent.children[0].data)) return [];
            const raw = parent.children[0].data;
            return Array.isArray(window.uniqueReactions)
                ? raw.filter(r => window.uniqueReactions.includes(r[2]))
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
        const mesh = window.allReactionsInstancesMeshes.getObjectByName(uuid);
        const lines = window.allReactionsLines.getObjectByName(uuid);

        if (mesh) mesh.visible = !isHidden;
        if (lines) lines.visible = !isHidden;
    }
    else if (type === "pathway") {
        const index = window.pathwaysMeshesMap[uuid];
        if (index === undefined || index === null) return;

        const pathwayDummy = new THREE.Object3D();
        const t = window.pathwaysTransforms[index];
        const xScale = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1;
        const yScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1;
        const zScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1;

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
        window.allPathwaysMesh.setMatrixAt(index, pathwayDummy.matrix);
        window.allPathwaysMesh.instanceMatrix.needsUpdate = true;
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
if (window._accordionEpoch == null) window._accordionEpoch = 0; // monotonic counter
if (window._highlightIdx == null) window._highlightIdx = null; // last opened idx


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
    targetHighlight.userData.animEpoch = window._accordionEpoch;

    // Per-frame pulse: opacity + slight scale wobble
    targetHighlight.onBeforeRender = function () {
        if (this.userData.animEpoch !== window._accordionEpoch) return;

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

    if (targetHighlight.userData.animEpoch !== window._accordionEpoch) return;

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
      font-family: mainFont !important;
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
if (!window._reactionLabels) window._reactionLabels = new Map();

/**
 * Create (or reuse) a CSS2D label for a given reaction
 */
function getOrCreateReactionLabel(reactionId, reactionName, labelColor = null) {
    ensureReactionLabelCSS();

    let entry = window._reactionLabels.get(reactionId);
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
        if (window.reactionsDescription && window.reactionsDescription[reactionId.slice(0, 6)]) {
            inner.innerHTML = reactionName + " X:" + allReactionsXZ[reactionName][0] + " Z:" + allReactionsXZ[reactionName][1] + "<br>" + window.reactionsDescription[reactionId.slice(0, 6)];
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
            n.toggleSelected(); // fires your existing select handlers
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
        window._reactionLabels.set(reactionId, entry);

    } else {
        if (entry.element) {
            const content = entry.element.querySelector('.reactionLabel__content') || entry.element;

            // Keep your current text behavior
            if (window.reactionsDescription && window.reactionsDescription[reactionId.slice(0, 6)]) {
                content.innerHTML = reactionName + " X:" + allReactionsXZ[reactionName][0] + " Z:" + allReactionsXZ[reactionName][1] + "<br><span style='font-size:8px;'>" + window.reactionsDescription[reactionId.slice(0, 6)].replace(";", ";<br>") + "</span>";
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
    if (window.MC_LABELS_OFF) return;
    if (!highlightedRxSet || highlightedRxSet.size === 0) return;

    // Hide all reaction labels first
    window._reactionLabels.forEach(label => {
        label.visible = false;
    });

    // For each highlighted reaction, position its label
    highlightedRxSet.forEach(reactionId => {
        // Find all instances of this reaction
        const instances = [];
        window.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh && obj.userData && obj.userData.basePositions && obj.userData.rxIdList) {
                const basePositions = obj.userData.basePositions;
                const rxIdList = obj.userData.rxIdList;

                for (let i = 0; i < obj.count; i++) {
                    if (rxIdList[i] === reactionId) {
                        instances.push({
                            position: basePositions[i].clone(),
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
        const labelColor = `hsl(${hue}, 100%, 50%)`;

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
    font-family: mainFont !important;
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
if (!window._pathwayLabels) window._pathwayLabels = new Map();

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
if (!window._pathwayLeaders) window._pathwayLeaders = new Map();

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

    let entry = window._pathwayLeaders.get(pathwayIndex);
    if (!entry) {
        const div = document.createElement('div');
        div.className = 'pathwayLeader';
        const leader = new CSS2DObject(div);
        // Anchor to line start: right side uses (0, 0.5), left side uses (1, 0.5)
        leader.center.set(side === "right" ? 0 : 1, 0.5);
        leader.userData = { originalIndex: pathwayIndex, side };
        labelsScene.add(leader);
        window._pathwayLeaders.set(pathwayIndex, leader);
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
    if (window._pathwayPlaneBaseWidth != null) return window._pathwayPlaneBaseWidth;
    const geo = window.allPathwaysMesh?.geometry;
    if (geo) {
        if (!geo.boundingBox) geo.computeBoundingBox();
        const bb = geo.boundingBox;
        if (bb) {
            window._pathwayPlaneBaseWidth = (bb.max.x - bb.min.x); // geometry-space width
            return window._pathwayPlaneBaseWidth;
        }
    }
    // Fallback to previous assumption
    window._pathwayPlaneBaseWidth = 101;
    return window._pathwayPlaneBaseWidth;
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

/////////////////////////////////////////////////////

function getOrCreatePathwayLabel(pathwayIndex, pathwayName) {
    ensurePathwayLabelCSS();

    let entry = window._pathwayLabels.get(pathwayIndex);
    if (!entry) {
        // Parent container matches .reactionLabel structure
        const div = document.createElement('div');
        div.className = 'pathwayLabel';

        // Inner content: this is what scales on hover (like .reactionLabel__content)
        const inner = document.createElement('div');
        inner.className = 'pathwayLabel__content';

        // Name + optional description (keep your existing keying logic)
        const descKey = pathwayName ? pathwayName.slice(0, 5) : null;
        if (window.pathwaysDescription && descKey && window.pathwaysDescription[descKey]) {
            inner.innerHTML = pathwayName + "<br>" + window.pathwaysDescription[descKey];
        } else {
            inner.textContent = pathwayName ?? "";
        }

        div.appendChild(inner);

        const label = new CSS2DObject(div);
        label.center.set(0, 0.5);                 // keep your left-center anchor
        label.userData = { originalIndex: pathwayIndex };

        labelsScene.add(label);
        entry = label;
        window._pathwayLabels.set(pathwayIndex, entry);

    } else {
        // Update existing element content safely
        if (entry.element) {
            const inner = entry.element.querySelector('.pathwayLabel__content') || entry.element;
            const descKey = pathwayName ? pathwayName.slice(0, 5) : null;

            if (window.pathwaysDescription && descKey && window.pathwaysDescription[descKey]) {
                inner.innerHTML = pathwayName + "<br>" + window.pathwaysDescription[descKey];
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
        if (window._accordionEpoch !== this.userData._pulseEpoch) return;

        // During the accordion tween, positions/matrices are already updated there.
        // We skip here while tween is active to avoid fighting writes.
        const grp = window.allReactionsInstancesMeshes;
        if (grp && grp.userData && grp.userData._inTween) return;

        // Continuous ping-pong 1..10 scale
        const now = performance.now();
        const pulseFactor = (Math.sin(now * 0.008) + 1) / 2; // 0..1
        const scale = 1.0 + 1.3 * pulseFactor;

        const xScale = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1;
        const yScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1;
        const zScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1;
        const basePositions = this.userData.basePositions; // you already fill this elsewhere
        if (!basePositions || !this.userData._pulseIndices || !window.pathwaysTransforms) return;

        // Recompute Y from current transforms so pulse stays glued after accordion settles
        const transforms = window.pathwaysTransforms;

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
    const zScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1;
    const basePositions = instanceMesh.userData.basePositions;
    const transforms = window.pathwaysTransforms;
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
    const models = window.pathwayModels || [];
    const idByName = new Map();
    for (const m of models) {
        const n = (m && (m.name || m.title)) || null;
        if (n) idByName.set(n, m.id);
    }
    const id = idByName.get(pwName);
    if (id == null) return null;
    const idx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[id] : null;
    return (idx == null ? null : idx);
}

// ──────────────────────────────────────────────────────────────
// Collect pathway indices that contain a given reaction id
// by scanning currentProject children rows: [pathwayName, ?, reactionId]
// ──────────────────────────────────────────────────────────────
function pathwayIndicesForReaction(rxId) {
    const result = new Set();
    if (!rxId || !window.currentProject) return result;

    window.currentProject.children.forEach(child => {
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
    const trs = window.pathwaysTransforms || [];
    if (!window.pathwaysBaseYs || window.pathwaysBaseYs.length !== trs.length) {
        window.pathwaysBaseYs = new Float32Array(trs.length);
        for (let i = 0; i < trs.length; i++) {
            window.pathwaysBaseYs[i] = trs[i].pos.y; // capture current as baseline
        }
    }
}


function enableBloomForHighlightedObjects(highlightedRxSet, secondaryPathwayIndices) {
    // Enable bloom for reaction cubes (with null check)
    if (window.allReactionsInstancesMeshes) {
        window.allReactionsInstancesMeshes.traverse(obj => {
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
    if (window.allReactionsLines) {
        window.allReactionsLines.traverse(obj => {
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
                            const xz = window.allReactionsXZ[rx];
                            if (xz) {
                                const rxKey = `${xz[0]}|${xz[1] * parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1}`;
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
    if (window.allReactionsInstancesMeshes) {
        window.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) {
                obj.layers.disable(1);
                if (materials[obj.uuid] && materials[obj.uuid].originalMaterial) {
                    obj.material = materials[obj.uuid].originalMaterial;
                }
            }
        });
    }

    if (window.allReactionsLines) {
        window.allReactionsLines.traverse(obj => {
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
if (!window.__ACC_QUEUE) window.__ACC_QUEUE = new Map();
if (!window.__ACC_LAST) window.__ACC_LAST = new Map();
if (!window.__ACC_RAF) window.__ACC_RAF = 0;

function animateAccordion(uuid, isOpening, duration = 500, isSelect, hoveredReactionId = null) {
    // Queue the latest request per pathway (last write wins)
    window.__ACC_QUEUE.set(uuid, { uuid, isOpening, duration, isSelect, hoveredReactionId });

    // Schedule one flush per frame
    if (!window.__ACC_RAF) {
        window.__ACC_RAF = requestAnimationFrame(() => {
            const queue = window.__ACC_QUEUE;
            window.__ACC_QUEUE = new Map();
            window.__ACC_RAF = 0;

            // Drain unique pathways once per frame
            queue.forEach((req) => {
                // Idempotence: if signature unchanged since last run, skip
                const sig = `${req.uuid}|${req.isOpening ? 1 : 0}|${req.isSelect ? 1 : 0}|${req.hoveredReactionId || ""}|${req.duration}`;
                const last = window.__ACC_LAST.get(req.uuid);
                if (last === sig) return;

                window.__ACC_LAST.set(req.uuid, sig);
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
        const mesh = window.allPathwaysMesh;
        const primaryIdx = window.pathwaysMeshesMap[uuid];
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

            if (Array.isArray(window.selection)) {
                // Case A: caller passed a composite uuid already (contains pipes)
                if (typeof uuid === 'string' && uuid.indexOf('|') !== -1) {
                    __isSelected = window.selection.includes(uuid);
                } else {
                    // Case B: reaction-specific unhighlight with separate reactionId
                    if (hoveredReactionId != null) {
                        __isSelected = window.selection.some(k =>
                            typeof k === 'string' &&
                            k.startsWith(uuid + '|') &&
                            k.endsWith('|' + hoveredReactionId)
                        );
                    }
                    // Case C: pathway-level selection (no reactionId)
                    if (!__isSelected) {
                        __isSelected = window.selection.some(k =>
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

        const meshesMap = window.pathwaysMeshesMap;

        if (!meshesMap || typeof meshesMap !== 'object') return;
        if (!mesh) return;

        if (primaryIdx == null) return;

        // === Selection gate ==========================================================
        const pathwayUUID = uuid; // clarity
        const pathwaySelected = window._isPathwaySelected(pathwayUUID);
        const hasRxSelected = window._hasAnyReactionSelectedInPathway(pathwayUUID);
        const thisRxSelected = hoveredReactionId ? window._isReactionSelected(pathwayUUID, hoveredReactionId) : false;

        const keepOpen = !!(pathwaySelected || hasRxSelected || thisRxSelected);

        /*
        // If we are being asked to close (unhighlight) and this pathway is not “keepOpen”,
        // but there ARE selections elsewhere in the model, do nothing (let selections drive UI).
        if (!isOpening && !keepOpen) {
            if (typeof window._hasAnySelection === 'function' ? window._hasAnySelection() : false) {
                return; // Abort collapse; selected elements elsewhere will be reasserted by ui.js
            }
        }
*/


        // We'll drive visuals and targets with this:

        const effectiveOpen = !!(isOpening || keepOpen);



        // freezeAtMax: if we’re in a select operation OR the item is already selected, clamp pulses
        const freezeAtMax = !!(isSelect || keepOpen);

        const myEpoch = ++window._accordionEpoch;
        // Keep the real HOVER in charge of the highlight target.
        // Selection re-assertions should NOT steal _highlightIdx.
        if (effectiveOpen && (isOpening === true && isSelect !== true)) {
            window._highlightIdx = primaryIdx;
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
        if (window._selectionIndex) {
            selectedRxSet = new Set();
            for (const k of window._selectionIndex.keys()) {
                if (k.startsWith(`reaction|${uuid}|`)) {
                    const parts = k.split('|');
                    if (parts.length === 3) selectedRxSet.add(parts[2]);
                }
            }
        }




        // Add bloom effect when "effectively opening"
        if (effectiveOpen) {
            enableBloomForHighlightedObjects(highlightedRxSet, secondaryPathwayIndices);
        } else if (!(Array.isArray(window.selection) && window.selection.length)) {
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
                const primaryPathwayName = window.pathwayModels.find(m => m.id === uuid)?.name;

                // If some reactions in this pathway are *selected*, show exactly those.
                // Otherwise (e.g., pathway selected), show *all* reactions.
                if (selectedRxSet && selectedRxSet.size) {
                    highlightedRxSet = selectedRxSet;
                } else if (primaryPathwayName && window.pathwayToReactionsMap[primaryPathwayName]) {
                    highlightedRxSet = window.pathwayToReactionsMap[primaryPathwayName];
                }

                // Prune reactions explicitly unchecked while parent is selected
                if (highlightedRxSet && highlightedRxSet.size && window._selectionExclusions && window._selectionExclusions.size) {
                    for (const rid of window._selectionExclusions) {
                        // Keep explicitly selected reactions; drop only the unchecked ones
                        if (!selectedRxSet || !selectedRxSet.has(rid)) {
                            highlightedRxSet.delete(rid);
                        }
                    }
                }

                const seen = new Set();
                window.pathwayModels.forEach((model) => {
                    const idxMesh = nameToPathwayIndex(model.name);
                    if (idxMesh == null || idxMesh === primaryIdx) return;
                    const secondaryReactions = window.pathwayToReactionsMap[model.name];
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
        const zScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1;

        // Keep lines group scaling consistent with updateReactionsScale()
        if (window.allReactionsLines) {
            window.allReactionsLines.scale.set(xScale, yScale, zScale);
        }


        // Baseline that must never drift (captured once)
        ensurePathwaysBaseYs();
        const baseYs0 = window.pathwaysBaseYs;

        // Current Ys snapshot (we animate from here)
        const fromYs = window.pathwaysTransforms.map(t => t.pos.y);

        // Compute "open" target from the *baseline*, not from current
        const openYs = computeAccordionYs(baseYs0, primaryIdx, MC_UI.settingsGUIParameters.accordion_spacing || 0);

        const pathwayDummy = new THREE.Object3D();
        const reactionDummy = new THREE.Object3D();

        // Pathway/Reaction labels setup — do NOT hide labels that belong to selected items
        // Build selected pathway indices and selected reaction IDs once
        const _selPathIdx = new Set();
        const _selRxIds = new Set();

        if (window._selectionIndex && typeof window._selectionIndex.keys === 'function') {
            for (const k of window._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[puid] : null;
                    if (Number.isInteger(pidx)) _selPathIdx.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const pidx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[parts[1]] : null;
                        if (Number.isInteger(pidx)) _selPathIdx.add(pidx);
                        _selRxIds.add(parts[2]);
                    }
                }
            }
        }


        // Pathway labels setup (preserve selected)
        if (window._pathwayLabels) {
            window._pathwayLabels.forEach((lbl, idx) => {
                if (!_selPathIdx.has(idx)) lbl.visible = false;
            });
        }

        if (window._pathwayLeaders) {
            window._pathwayLeaders.forEach((leader, idx) => {
                if (!_selPathIdx.has(idx)) leader.visible = false;
            });
        }

        // Reaction labels setup (preserve selected)
        if (window._reactionLabels) {
            window._reactionLabels.forEach((label, rid) => {
                if (!_selRxIds.has(String(rid))) label.visible = false;
            });
        }

        // Collect indices to label for THIS pass (additive with selection via _selPathIdx)
        const _labelIndices = [];
        if (effectiveOpen) {
            if (window.pathwaysTransforms[primaryIdx]) _labelIndices.push(primaryIdx);
            secondaryPathwayIndices.forEach(idx => {
                if (window.pathwaysTransforms[idx]) _labelIndices.push(idx);
            });
        }
        // Also add any pre-selected pathway indices so their labels stay up
        _selPathIdx.forEach(idx => {
            if (window.pathwaysTransforms[idx]) _labelIndices.push(idx);
        });

        // --- Build GLOBAL selection sets early for UI (leaders+labels+reactions) ---
        // Keep previously selected primaries/leaders/labels styled while hovering others.
        const _selPrimaryIdxForUI = new Set();
        const _selRxGlobalForUI = new Set();
        if (window._selectionIndex && typeof window._selectionIndex.keys === 'function') {
            for (const k of window._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[puid] : null;
                    if (Number.isInteger(pidx)) _selPrimaryIdxForUI.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const pidx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[parts[1]] : null;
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
            const name = window.pathwayModels?.[idx]?.name ?? `Pathway ${idx}`;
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
            if (window._pathwayLeaders) window._pathwayLeaders.forEach(l => { l.visible = false; });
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
        if (window._selectionIndex && typeof window._selectionIndex.keys === 'function') {
            for (const k of window._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[puid] : null;
                    if (Number.isInteger(pidx)) _selPrimaryIdx.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const pidx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[parts[1]] : null;
                        if (Number.isInteger(pidx)) _selPrimaryIdx.add(pidx);
                        _selRxGlobal.add(parts[2]);
                    }
                }
            }
        }

        // If this call should show a pathway highlight (hover/selected), include this primary too
        if (showPathwayHighlight && Number.isInteger(primaryIdx)) _selPrimaryIdx.add(primaryIdx);

        // 1) PRIMARY RINGS — draw one red ring per active primary
        if (window.primaryHighlightsPool) {
            // clear pool
            window.primaryHighlightsPool.children.forEach(h => { h.visible = false; h.userData.targetIdx = -1; });

            let used = 0;
            _activePrimaryIdxForRings.forEach((idx) => {
                const h = window.primaryHighlightsPool.children[used++];
                if (!h) return;
                const t = window.pathwaysTransforms[idx];
                if (!t) return;

                const baseWidth = (101 * t.scale.x * xScale) + 10;
                const baseDepth = (101 * t.scale.y * zScale) + 10;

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
        window.secondaryHighlightsPool.children.forEach(h => h.visible = false);
        const activeSecondaries = [];
        if (secondaryPathwayIndices && secondaryPathwayIndices.length) {
            secondaryPathwayIndices.forEach((idx, i) => {
                const secondaryHighlight = window.secondaryHighlightsPool.children[i];
                if (!secondaryHighlight) return;
                const t = window.pathwaysTransforms[idx];
                if (!t) return;

                const baseWidth = (101 * t.scale.x * xScale) + 10;
                const baseDepth = (101 * t.scale.y * zScale) + 10;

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
                const xz = window.allReactionsXZ[rxId];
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
        const reactionsGroup = window.allReactionsInstancesMeshes;
        if (reactionsGroup && !reactionsGroup.userData) reactionsGroup.userData = {};
        reactionsGroup.userData._inTween = true;

        if (!freezeAtMax && effectiveOpen && hoveredReactionId && window.allReactionsXZ[hoveredReactionId]) {

            const hoveredReactionKey = roundKey(
                window.allReactionsXZ[hoveredReactionId][0] * xScale,
                window.allReactionsXZ[hoveredReactionId][1] * zScale
            );
            const allowedPulsePathways = new Set([primaryIdx, ...secondaryPathwayIndices]);

            reactionsGroup.traverse(obj => {
                if (!(obj.isInstancedMesh && obj.userData && obj.userData.basePositions)) return;
                const basePositions = obj.userData.basePositions;

                for (let i = 0; i < obj.count; i++) {
                    const p = basePositions[i];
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
                window.primaryHighlightsPool?.children.forEach(h => {
                    if (h.visible && h.userData.targetIdx != null && _activePrimaryIdxForRings.has(h.userData.targetIdx)) {
                        // Re-trigger pulse for selected primaries even during unhighlight
                        if (!h.userData.pulsing) {
                            const t = window.pathwaysTransforms[h.userData.targetIdx];
                            if (t) {
                                const baseWidth = (101 * t.scale.x * xScale) + 10;
                                const baseDepth = (101 * t.scale.y * zScale) + 10;
                                startHighlightPulse(h, baseWidth, baseDepth, false);
                            }
                        }
                    }
                });
            }

            if (window._accordionEpoch !== myEpoch) return;

            const elapsed = performance.now() - animationStartTime;
            // Freeze pulses at maximum when selecting; otherwise keep the sinus
            const pulseFactor = freezeAtMax ? 1 : (effectiveOpen ? (Math.sin(elapsed * 0.008) + 1) / 2 : 0);
            /*
                    const pulseFactor = (window.MC_PULSE_FREEZE)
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
                const t = window.pathwaysTransforms[i];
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
                    (window._selectionIndex && typeof window._selectionIndex.size === 'number' && window._selectionIndex.size > 0) ||
                    (Array.isArray(window.selection) && window.selection.length > 0);

                if (hasAnySelection) {
                    // Build global primary and secondary sets from actual selections
                    const globalPrimary = new Set();
                    const globalSecondary = new Set();

                    for (const k of window._selectionIndex.keys()) {
                        if (k.startsWith('pathway|')) {
                            const uuidSel = k.split('|')[1];
                            const idx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[uuidSel] : null;
                            if (Number.isInteger(idx)) globalPrimary.add(idx);
                        } else if (k.startsWith('reaction|')) {
                            const parts = k.split('|');
                            if (parts.length === 3) {
                                const pUUID = parts[1];
                                const rid = parts[2];
                                const idx = window.pathwaysMeshesMap ? window.pathwaysMeshesMap[pUUID] : null;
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

                    // Apply additive visibility: primary(0.5) > secondary(0.1) > background(0.01)
                    for (let i = 0; i < mesh.count; i++) {
                        if (globalPrimary.has(i)) {
                            attr.setX(i, 0.5);
                        } else if (globalSecondary.has(i)) {
                            attr.setX(i, 0.1);
                        } else {
                            attr.setX(i, 0.01);
                        }
                    }
                } else {
                    // No persisted selection — original behavior
                    for (let i = 0; i < mesh.count; i++) {
                        if (effectiveOpen) {
                            if (i === primaryIdx) attr.setX(i, 0.5);
                            else if (isSecondarySet.has(i)) attr.setX(i, 0.1);
                            else attr.setX(i, 0.01);
                        } else {
                            attr.setX(i, 0.1);
                        }
                    }
                }

                attr.needsUpdate = true;
            }

            // Update pathway label positions
            updatePathwayLabelPositions(
                _activeLabels,
                window.pathwaysTransforms,
                animatedYs, xScale, yScale, zScale,
                primaryIdx,
                secondaryPathwayIndices,
                _primaryIdxSetForLabels
            );


            // Keep the 50px leaders glued to the pathway edge (Y uses animatedYs[idx] * yScale)
            updatePathwayLeaderPositions(_activeLeaders, window.pathwaysTransforms, animatedYs, xScale, yScale, zScale);

            // Snap pathway labels to the far ends of their leaders (keeps CSS2D px length exact)
            attachLabelsToLeaderEnds(_activeLabels, _activeLeaders, 6); // 6px gap after the 50px line

            // Minimal, overlap-free layout (chooses side + shortest feasible width)
            layoutPathwayLabelsMinimal(
                _activeLabels,
                _activeLeaders,
                window.pathwaysTransforms, animatedYs, xScale, yScale, zScale,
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
                if (window._reactionLabels) {
                    window._reactionLabels.forEach((label, rid) => {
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
            window.allReactionsInstancesMeshes.traverse(obj => {
                if (!(obj.isInstancedMesh && obj.userData.basePositions)) return;
                const basePositions = obj.userData.basePositions;
                const opacityAttr = obj.geometry.attributes?.instancedOpacity;
                if (!opacityAttr) return;

                // Build set of all selected reaction XZ keys for opacity check
                const selectedRxXZ = new Set();
                if (_selRxGlobalForUI && _selRxGlobalForUI.size) {
                    _selRxGlobalForUI.forEach(rid => {
                        const xz = window.allReactionsXZ[rid];
                        if (xz) {
                            const key = roundKey(xz[0] * xScale, xz[1] * zScale);
                            selectedRxXZ.add(key);
                        }
                    });
                }

                const hasAnySelection = (window._selectionIndex && window._selectionIndex.size > 0);

                for (let i = 0; i < obj.count; i++) {
                    const p = basePositions[i];
                    const key = roundKey(p.x * xScale, p.z * zScale);
                    const isOverallHighlighted = highlightXZSet.has(key);
                    const isSelected = selectedRxXZ.has(key);

                    const set = pulsingReactionsByMesh.get(obj);
                    const shouldPulse = !!(set && set.has(i));

                    // Opacity priority: selected OR highlighted = 1.0, else depends on mode
                    if (isSelected || isOverallHighlighted) {
                        opacityAttr.setX(i, 1.0);
                    } else if (hasAnySelection) {
                        // When selections exist, dim all unselected reactions
                        opacityAttr.setX(i, 0.001);
                    } else {
                        // Default: dim when opening accordion, full when closed
                        opacityAttr.setX(i, effectiveOpen ? 0.001 : 1.0);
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
            window.allReactionsLines.children.forEach(lines => {
                const opacityAttr = lines.geometry.getAttribute('opacity');
                const positionAttr = lines.geometry.attributes.position;
                const segmentInfo = lines.userData.segmentInfo;
                if (!segmentInfo || !positionAttr || !opacityAttr) return;

                // Build set of selected reaction line keys
                const selectedLineKeys = new Set();
                if (_selRxGlobalForUI && _selRxGlobalForUI.size) {
                    _selRxGlobalForUI.forEach(rid => {
                        const xz = window.allReactionsXZ[rid];
                        if (xz) {
                            const key = roundKey(xz[0] * xScale, xz[1] * zScale);
                            selectedLineKeys.add(key);
                        }
                    });
                }

                const hasAnySelection = (window._selectionIndex && window._selectionIndex.size > 0);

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
                        // When selections exist, dim all unselected lines
                        alpha = 0.001;
                    } else {
                        // Default: dim when opening, show when closed
                        alpha = effectiveOpen ? 0.001 : 0.1;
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
                const t = window.pathwaysTransforms[primaryIdx];
                const centerPos = new THREE.Vector3(t.pos.x * xScale, animatedYs[primaryIdx] * yScale, t.pos.z * zScale);
                pathwayHighlight.position.copy(centerPos);
                pathwayHighlight.userData.grow = growFactor;
            }

            // Update SECONDARY (green) highlights to follow their target indices
            if (window.secondaryHighlightsPool) {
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

                window.secondaryHighlightsPool.children.forEach(h => {
                    if (!h.visible || h.userData.targetIdx == null || h.userData.targetIdx < 0) return;
                    const idx = h.userData.targetIdx;
                    const t = window.pathwaysTransforms[idx];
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
            if (window.primaryHighlightsPool) {
                window.primaryHighlightsPool.children.forEach(h => {
                    if (!h.visible || h.userData.targetIdx == null || h.userData.targetIdx < 0) return;
                    const idx = h.userData.targetIdx;
                    const t = window.pathwaysTransforms[idx];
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
            if (u > 0.99 && window._accordionEpoch === myEpoch) {
                const transforms = window.pathwaysTransforms || [];

                if (!isOpening && window.selection && window.selection.length > 0) {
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
                if (!effectiveOpen && window._highlightIdx === primaryIdx && !thisPathwayHasSelection) {

                    // Add this to clear primary rings:
                    if (window.primaryHighlightsPool) {
                        window.primaryHighlightsPool.children.forEach(h => {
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

                    window._highlightIdx = null;

                    if (window._pathwayLabels) {
                        window._pathwayLabels.forEach(lbl => {
                            lbl.visible = false;
                            if (lbl.element) {
                                lbl.element.style.marginLeft = '0px';
                                lbl.element.style.marginRight = '0px';
                            }
                        });
                    }

                    if (window._pathwayLeaders) {
                        window._pathwayLeaders.forEach(l => { l.visible = false; });
                    }

                    if (window._reactionLabels) {
                        window._reactionLabels.forEach(label => { label.visible = false; });
                    }
                }

            }
        });

        // We infer type from existing maps to avoid introducing new globals.
        if (Array.isArray(window.selection) && window.selection.length) {
            for (let i = 0; i < window.selection.length; i++) {
                const entry = window.selection[i];
                let selKey = null;
                if (typeof entry === 'string') {
                    selKey = entry;
                } else if (entry && typeof entry === 'object') {
                    selKey = entry.key || entry.uuid || entry.id || null;
                }
                if (!selKey) continue;

                let selType = null;
                if (window.pathwaysMeshesMap && window.pathwaysMeshesMap[selKey] != null) {
                    selType = 'pathway';
                } else if (window.reactionsMeshesMap && window.reactionsMeshesMap[selKey] != null) {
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




        if (type === "pathway") {
            // When a pathway is hovered, pass null for the reaction ID
            animateAccordion(uuid, isHighlight, 500, null, null);
        }
        // NEW LOGIC for handling reaction hovers
        if (type === "reaction") {
            // The reaction's uuid is a composite key: `${pathway_model.id}|${sampleKey}|${rx}`
            const parts = uuid.split('|');
            if (parts.length === 3) {
                const pathwayUUID = parts[0];
                const reactionID = parts[2];

                // Trigger the animation for the parent pathway, but also pass the specific reaction ID
                animateAccordion(pathwayUUID, isHighlight, 500, null, reactionID);
            }
        }
    }

    finally { if (window.__PROF && window.__PROF.mark) window.__PROF.mark('highlightElement', performance.now() - __prof_t0_h); }

}

window.selection = [];


export function selectElement(uuid, type, isHighlight = null, isSelect) {
    const __prof_t0_s = performance.now(); try {

        // ── LMB hold suppression gate (NEW) ───────────────────────────────────────
        // If the left mouse has been held for > threshold, we discard selection
        // calls from that moment, and we keep discarding until threshold ms after
        // the next mouseup. This gate is time-based and source-agnostic.
        if (typeof window._suppressSelectUntil === 'number') {
            const __now_s = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            if (__now_s <= window._suppressSelectUntil) {
                // Drop this selection call silently
                return;
            }
        }
        // ──────────────────────────────────────────────────────────────────────────

        // === No-op short-circuit to avoid re-applying identical selection states ===
        // We only use guards that already exist in your codebase.
        if (isSelect === true && type === "pathway") {
            if (window._isPathwaySelected && window._isPathwaySelected(uuid)) {
                return; // already selected; skip heavy work
            }
        }
        if (isSelect === false && type === "pathway") {
            if (window._isPathwaySelected && !window._isPathwaySelected(uuid)) {
                return; // already unselected; skip heavy work
            }
        }

        // Record or clear selection first
        if (type === "pathway") {
            if (isSelect === true) {
                // Add the pathway to selection
                window._addSelection('pathway', uuid, null);

                // === NEW: Add all child reactions of this pathway ===
                const pathwayName = window.pathwayModels?.find(m => m.id === uuid)?.name;
                if (pathwayName && window.pathwayToReactionsMap && window.pathwayToReactionsMap[pathwayName]) {
                    const reactionSet = window.pathwayToReactionsMap[pathwayName];
                    for (const reactionId of reactionSet) {
                        window._addSelection('reaction', uuid, reactionId);
                        // Remove from exclusions if it was there
                        if (window._selectionExclusions) {
                            window._selectionExclusions.delete(reactionId);
                        }
                    }
                }
            }
            if (isSelect === false) {
                // Add this to clear primary rings when deselecting:
                if (window.primaryHighlightsPool) {
                    window.primaryHighlightsPool.children.forEach(h => {
                        if (h.userData.targetIdx === window.pathwaysMeshesMap[uuid]) {
                            stopHighlightPulse(h);
                            h.visible = false;
                            h.userData.targetIdx = -1;
                        }
                    });
                }

                // Remove the pathway itself
                window._removeSelection('pathway', uuid, null);

                // === MODIFIED: Remove all child reactions of this pathway ===
                const pathwayName = window.pathwayModels?.find(m => m.id === uuid)?.name;
                if (pathwayName && window.pathwayToReactionsMap && window.pathwayToReactionsMap[pathwayName]) {
                    const reactionSet = window.pathwayToReactionsMap[pathwayName];
                    for (const reactionId of reactionSet) {
                        window._removeSelection('reaction', uuid, reactionId);
                        // Also remove from exclusions
                        if (window._selectionExclusions) {
                            window._selectionExclusions.delete(reactionId);
                        }
                    }
                } else {
                    // Fallback: remove any reaction selections under this pathway UUID
                    if (window._selectionIndex) {
                        const dropKeys = [];
                        for (const k of window._selectionIndex.keys()) {
                            if (k.startsWith(`reaction|${uuid}|`)) dropKeys.push(k);
                        }
                        if (dropKeys.length) {
                            // Drop from the Map
                            dropKeys.forEach(k => window._selectionIndex.delete(k));
                            // Prune the array mirror
                            window.selection = (window.selection || []).filter(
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
                    window._addSelection('reaction', pathwayUUID, reactionID);
                    if (window._selectionExclusions) window._selectionExclusions.delete(reactionID);
                }

                if (isSelect === false) {
                    window._removeSelection('reaction', pathwayUUID, reactionID);
                    if (!window._selectionExclusions) window._selectionExclusions = new Set();
                    window._selectionExclusions.add(reactionID);

                    // Check if this was the last selected reaction under the pathway
                    const hasIndex = !!window._selectionIndex && typeof window._selectionIndex.keys === 'function';
                    let remaining = 0;
                    if (hasIndex) {
                        const prefix = `reaction|${pathwayUUID}|`;
                        for (const k of window._selectionIndex.keys()) {
                            if (k.startsWith(prefix)) {
                                remaining++;
                                if (remaining > 0) break; // early exit once we find any
                            }
                        }
                    } else if (Array.isArray(window.selection)) {
                        // Fallback if Map not present: check the array mirror
                        remaining = window.selection.some(
                            s => s.type === 'reaction' && s.pathwayUUID === pathwayUUID
                        ) ? 1 : 0;
                    }

                    if (remaining === 0) {
                        // === MODIFIED: Clear exclusions for this pathway's reactions ===
                        if (window._selectionExclusions && typeof window._selectionExclusions.forEach === 'function') {
                            // Build the set of reactionIDs that belong to this pathway
                            const pathwayReactionIDs = new Set();
                            const pathwayName = window.pathwayModels?.find(m => m.id === pathwayUUID)?.name;
                            if (pathwayName && window.pathwayToReactionsMap && window.pathwayToReactionsMap[pathwayName]) {
                                for (const rid of window.pathwayToReactionsMap[pathwayName]) {
                                    pathwayReactionIDs.add(rid);
                                }
                            }

                            // Collect entries to remove to avoid mutating the Set during iteration
                            const toDelete = [];
                            window._selectionExclusions.forEach((val) => {
                                if (typeof val === 'string') {
                                    if (val.includes('|')) {
                                        // Fully-qualified stored value: `${pathway}|${sample}|${rx}`
                                        if (val.startsWith(pathwayUUID + '|')) toDelete.push(val);
                                    } else {
                                        // Bare reactionID stored; remove if it belongs to this pathway
                                        if (pathwayReactionIDs.has(val)) toDelete.push(val);
                                    }
                                }
                            });
                            toDelete.forEach(v => window._selectionExclusions.delete(v));
                        }

                        // Unselect the parent pathway and stop here to avoid double accordion animations
                        selectElement(pathwayUUID, "pathway", false, false);
                        return;
                    }
                }

                // Use the hovered reaction ID only for true hover (never for select/deselect).
                const hId = (isHighlight === true && isSelect !== true)
                    ? (typeof reactionID !== 'undefined' && reactionID !== null ? reactionID : window._hoveredReactionId)
                    : null;

                // IMPORTANT: When hovering, re-sync every already-selected pathway so their
                // rings/labels remain visible while we add the hovered overlay.
                if (isHighlight === true && isSelect !== true) {
                    if (window._selectionIndex && window._selectionIndex.size > 0) {
                        const toRefresh = new Set();
                        for (const k of window._selectionIndex.keys()) {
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

    } finally {
        if (window.__PROF && window.__PROF.mark) window.__PROF.mark('selectElement', performance.now() - __prof_t0_s);
    }
}


// === Selection helpers ======================================================
(function ensureSelectionInfra() {
    if (!Array.isArray(window.selection)) window.selection = [];
    if (!window._selectionIndex) window._selectionIndex = new Map(); // key -> true

    if (!window._selectionExclusions) window._selectionExclusions = new Set(); // reactionId-only


    // Keying rules:
    // - Pathways:  key = `pathway|${uuid}`
    // - Reactions: key = `reaction|${pathwayUUID}|${reactionId}`
    window._mkSelKey = function (type, pathwayUUID, reactionId = null) {
        return type === 'pathway'
            ? `pathway|${pathwayUUID}`
            : `reaction|${pathwayUUID}|${reactionId}`;
    };

    window._addSelection = function (type, pathwayUUID, reactionId = null) {
        const key = window._mkSelKey(type, pathwayUUID, reactionId);
        if (!window._selectionIndex.has(key)) {
            window.selection.push({ type, pathwayUUID, reactionId });
            window._selectionIndex.set(key, true);
        }
    };

    window._removeSelection = function (type, pathwayUUID, reactionId = null) {
        const key = window._mkSelKey(type, pathwayUUID, reactionId);
        if (window._selectionIndex.has(key)) {
            window._selectionIndex.delete(key);
            // prune array (small n, fine)
            window.selection = window.selection.filter(
                s => window._mkSelKey(s.type, s.pathwayUUID, s.reactionId) !== key
            );
        }
    };

    window._isPathwaySelected = function (pathwayUUID) {
        return window._selectionIndex.has(`pathway|${pathwayUUID}`);
    };

    window._hasAnyReactionSelectedInPathway = function (pathwayUUID) {
        // quick scan using Map keys
        for (const k of window._selectionIndex.keys()) {
            if (k.startsWith(`reaction|${pathwayUUID}|`)) return true;
        }
        return false;
    };

    window._isReactionSelected = function (pathwayUUID, reactionId) {
        return window._selectionIndex.has(`reaction|${pathwayUUID}|${reactionId}`);
    };
})();



// ─────────────────────────────────────────────────────────────
// REPLACE the whole updateReactionsOpacity() function with this
// ─────────────────────────────────────────────────────────────
export function updateReactionsOpacity() {
    const v = MC_UI.settingsGUIParameters.reactions_opacity;

    // 1) Materials: keep existing opacity behavior
    reactionMaterial.opacity = v;
    const matClones = window.reactionMaterialClones || [];
    for (let i = 0; i < matClones.length; i++) {
        matClones[i].opacity = v;
    }

    // 2) Geometries: set per-instance glow length attribute
    const geoClones = window.reactionGeometryClones || [];
    for (let i = 0; i < geoClones.length; i++) {
        const g = geoClones[i];
        if (!g) continue;

        // robustly fetch the attribute
        const attr = (g.getAttribute && g.getAttribute('instancedGlowLength'))
            || (g.attributes && g.attributes.instancedGlowLength)
            || null;
        if (!attr || !attr.array) continue;

        const attr2 = (g.getAttribute && g.getAttribute('instancedGlowIntensity'))
            || (g.attributes && g.attributes.instancedGlowLength)
            || null;
        if (!attr2 || !attr2.array) continue;

        // fill every component with the same value (handles any itemSize)
        const arr = attr.array;
        const arr2 = attr2.array;
        for (let k = 0; k < arr.length; k++) {
            arr[k] = v * 2.5;
            arr2[k] = v * 0.7;
        }
        attr.needsUpdate = true;
        attr2.needsUpdate = true;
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
    const grp = window.allReactionsLines;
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
    const mesh = window.allPathwaysMesh;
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
        if (window.pathwaysInstancedOpacity && window.pathwaysInstancedOpacity.length) {
            const arr2 = window.pathwaysInstancedOpacity;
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

    for (let i = 0; i < window.gridGroup.children.length; i++) {
        window.gridGroup.children[i].material.opacity = MC_UI.settingsGUIParameters.grid_opacity;
    }

}


export function updateReactionsScale() {
    const x = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale);
    const y = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale);
    const z = parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale);

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;

    // Persist current scale values
    window.currentScaleX = x;
    window.currentScaleY = y;
    window.currentScaleZ = z;

    // Always rescale the grid if it exists (safe even very early)
    if (window.gridGroup) {
        window.gridGroup.scale.set(window.currentScaleX, 1, window.currentScaleZ);
        // If your grid needs vertical scale too, swap 1 → window.currentScaleY
    }

    // Keep the lines group consistent if present
    if (window.allReactionsLines) {
        window.allReactionsLines.scale.set(window.currentScaleX, window.currentScaleY, window.currentScaleZ);
    }

    // If geometry isn’t ready yet, stop here safely.
    if (!window.pathwaysTransforms || !window.allPathwaysMesh) {
        return;
    }

    // ── Pathways instanced planes (keep your original transforms) ──
    const allPathwaysMesh = window.allPathwaysMesh;
    // (the rest of your existing function continues unchanged, starting from
    //  the loop over window.pathwaysTransforms and updating instance matrices)


    // ── Pathways instanced planes (keep your original transforms)

    for (let i = 0; i < window.pathwaysTransforms.length; i++) {
        const pathwayDummy = new THREE.Object3D();
        const originalPosition = window.pathwaysTransforms[i].pos;
        const originalScale = window.pathwaysTransforms[i].scale;

        const newPosition = originalPosition.clone();
        newPosition.x *= window.currentScaleX;
        newPosition.y *= window.currentScaleY;
        newPosition.z *= window.currentScaleZ;

        const newScale = originalScale.clone();
        newScale.x *= window.currentScaleX;
        newScale.y *= window.currentScaleZ; // (your planes are rotated; keep your Y→Z mapping)

        pathwayDummy.position.copy(newPosition);
        pathwayDummy.scale.copy(newScale);
        pathwayDummy.rotation.set(Math.PI / 2, 0, 0);

        pathwayDummy.updateMatrix();
        allPathwaysMesh.setMatrixAt(i, pathwayDummy.matrix);
    }

    allPathwaysMesh.instanceMatrix.needsUpdate = true;

    // ── Update Primary Highlight Pool positions and scales ──
    if (window.primaryHighlightsPool) {
        window.primaryHighlightsPool.children.forEach(highlight => {
            if (!highlight.visible || highlight.userData.targetIdx == null || highlight.userData.targetIdx < 0) return;

            const idx = highlight.userData.targetIdx;
            const t = window.pathwaysTransforms[idx];
            if (!t) return;

            // Update position with current scale
            const centerPos = new THREE.Vector3(
                t.pos.x * window.currentScaleX,
                t.pos.y * window.currentScaleY,
                t.pos.z * window.currentScaleZ
            );
            highlight.position.copy(centerPos);

            // Update the base width/depth for the highlight based on current scale
            const baseWidth = (101 * t.scale.x * window.currentScaleX) + 10;
            const baseDepth = (101 * t.scale.y * window.currentScaleZ) + 10;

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
    if (window.secondaryHighlightsPool) {
        window.secondaryHighlightsPool.children.forEach(highlight => {
            if (!highlight.visible) return;

            let targetIdx = highlight.userData.targetIdx;
            if (targetIdx == null || targetIdx < 0) return;

            const t = window.pathwaysTransforms[targetIdx];
            if (!t) return;

            // Update position with current scale
            const centerPos = new THREE.Vector3(
                t.pos.x * window.currentScaleX,
                t.pos.y * window.currentScaleY,
                t.pos.z * window.currentScaleZ
            );
            highlight.position.copy(centerPos);

            // Update the base width/depth for the highlight based on current scale
            const baseWidth = (101 * t.scale.x * window.currentScaleX) + 10;
            const baseDepth = (101 * t.scale.y * window.currentScaleZ) + 10;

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
    if (window._pathwayLabels) {
        window._pathwayLabels.forEach((label, idx) => {
            if (!label.visible) return;

            const t = window.pathwaysTransforms[idx];
            if (!t) return;

            // Get current Y from transforms (this might be modified by accordion)
            const currentY = t.pos.y;

            // Calculate base position (left side of the pathway plane) with current scale
            const baseX = (t.pos.x * window.currentScaleX) - ((101 * t.scale.x * window.currentScaleX) / 2) - LABEL_OFFSET;
            const baseY = currentY * window.currentScaleY;
            const baseZ = t.pos.z * window.currentScaleZ;

            label.position.set(baseX, baseY, baseZ);
        });
    }

    // ── NEW: Update CSS2D Pathway Leaders positions ──
    if (window._pathwayLeaders) {
        window._pathwayLeaders.forEach((leader, idx) => {
            if (!leader.visible) return;

            const t = window.pathwaysTransforms[idx];
            if (!t) return;

            // Half width of the pathway plane converted to *world* units (with current scale)
            const baseW = getPathwayPlaneBaseWidth();        // geometry-space width
            const halfW = (baseW * t.scale.x * window.currentScaleX) / 2;
            const cx = t.pos.x * window.currentScaleX;

            // Edge X (exact plane edge) 
            const xEdge = (leader.userData.side === "right") ? (cx + halfW) : (cx - halfW);

            // Apply current scale to Y and Z
            const y = t.pos.y * window.currentScaleY;
            const z = t.pos.z * window.currentScaleZ;

            leader.position.set(xEdge, y, z);
        });
    }

    // ── NEW: Update CSS2D Reaction Labels positions ──
    if (window._reactionLabels) {
        window._reactionLabels.forEach((label, reactionId) => {
            if (!label.visible) return;

            // Find all instances of this reaction and recalculate middle position
            const instances = [];
            if (window.allReactionsInstancesMeshes) {
                window.allReactionsInstancesMeshes.traverse(obj => {
                    if (obj.isInstancedMesh && obj.userData && obj.userData.basePositions && obj.userData.rxIdList) {
                        const basePositions = obj.userData.basePositions;
                        const rxIdList = obj.userData.rxIdList;

                        for (let i = 0; i < obj.count; i++) {
                            if (rxIdList[i] === reactionId) {
                                instances.push({
                                    position: basePositions[i].clone()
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
                const t = window.pathwaysTransforms[pathwayIdx];
                return t ? t.pos.y : inst.position.y;
            });

            const minY = Math.min(...pathwayYs) * window.currentScaleY;
            const maxY = Math.max(...pathwayYs) * window.currentScaleY;
            const middleY = (minY + maxY) / 2;

            // Use the X and Z position of the first instance with current scale
            const firstInstance = instances[0];
            const x = firstInstance.position.x * window.currentScaleX;
            const z = firstInstance.position.z * window.currentScaleZ;

            // Position the label to the right of the reaction column (with scale offset)
            label.position.set(x + (1.5 * window.currentScaleX), middleY, z);
        });
    }

    // ── Reactions instanced meshes (FIXED: use current pathway transforms for Y positions)
    if (window.allReactionsInstancesMeshes) {
        window.allReactionsInstancesMeshes.traverse(obj => {
            if (!obj.isInstancedMesh) return;
            const mesh = obj;
            const base = mesh.userData.basePositions;
            if (!base) return;

            const dummy = new THREE.Object3D();
            for (let i = 0; i < mesh.count; i++) {
                const p = base[i];

                // FIXED: Get the current Y position from pathway transforms
                // p.y contains the pathway index, so we need to look up the current transform
                const pathwayIdx = Math.round(p.y);
                const t = window.pathwaysTransforms[pathwayIdx];
                const currentY = t ? t.pos.y : p.y; // fallback to original if transform not found

                dummy.position.set(
                    p.x * window.currentScaleX,
                    currentY * window.currentScaleY,  // Use current transformed Y position
                    p.z * window.currentScaleZ
                );
                dummy.quaternion.set(0, 0, 0, 1);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                mesh.setMatrixAt(i, dummy.matrix);
            }
            mesh.instanceMatrix.needsUpdate = true;
        });
    }

    // ── NEW: If labels are currently attached to leaders, reattach them with updated positions ──
    if (window._pathwayLabels && window._pathwayLeaders) {
        // Get currently active labels and leaders
        const activeLabels = new Map();
        const activeLeaders = new Map();

        window._pathwayLabels.forEach((label, idx) => {
            if (label.visible) activeLabels.set(idx, label);
        });

        window._pathwayLeaders.forEach((leader, idx) => {
            if (leader.visible) activeLeaders.set(idx, leader);
        });

        // Reattach labels to leader ends if both are active
        if (activeLabels.size > 0 && activeLeaders.size > 0) {
            attachLabelsToLeaderEnds(activeLabels, activeLeaders, 6);

            // Re-run the minimal layout solver to prevent overlaps with new positions
            layoutPathwayLabelsMinimal(
                activeLabels,
                activeLeaders,
                window.pathwaysTransforms,
                // Create animatedYs from current transform positions
                new Float32Array(window.pathwaysTransforms.map(t => t.pos.y)),
                window.currentScaleX,
                window.currentScaleY,
                window.currentScaleZ,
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

        if (window._selectionIndex && window._selectionIndex.size > 0) {
            // Build set of truly selected pathway indices and reaction IDs
            for (const k of window._selectionIndex.keys()) {
                if (k.startsWith('pathway|')) {
                    const puid = k.split('|')[1];
                    const pidx = window.pathwaysMeshesMap?.[puid];
                    if (Number.isInteger(pidx)) _actuallySelected.add(pidx);
                } else if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) {
                        const puid = parts[1];
                        const pidx = window.pathwaysMeshesMap?.[puid];
                        if (Number.isInteger(pidx)) _actuallySelected.add(pidx);
                    }
                }
            }
        }

        // Hide pathway labels/leaders for non-selected pathways
        if (window._pathwayLabels) {
            window._pathwayLabels.forEach((lbl, idx) => {
                if (!_actuallySelected.has(idx)) {
                    lbl.visible = false;
                }
            });
        }

        if (window._pathwayLeaders) {
            window._pathwayLeaders.forEach((leader, idx) => {
                if (!_actuallySelected.has(idx)) {
                    leader.visible = false;
                }
            });
        }

        // Hide reaction labels for non-selected reactions
        if (window._reactionLabels && window._selectionIndex) {
            const selectedRxIds = new Set();
            for (const k of window._selectionIndex.keys()) {
                if (k.startsWith('reaction|')) {
                    const parts = k.split('|');
                    if (parts.length === 3) selectedRxIds.add(parts[2]);
                }
            }

            window._reactionLabels.forEach((label, rid) => {
                if (!selectedRxIds.has(String(rid))) {
                    label.visible = false;
                }
            });
        }

        // Hide non-selected rings
        if (window.primaryHighlightsPool) {
            window.primaryHighlightsPool.children.forEach(h => {
                if (h.userData.targetIdx != null && !_actuallySelected.has(h.userData.targetIdx)) {
                    h.visible = false;
                    h.userData.targetIdx = -1;
                }
            });
        }

        if (window.secondaryHighlightsPool) {
            window.secondaryHighlightsPool.children.forEach(h => {
                if (h.userData.targetIdx != null && !_actuallySelected.has(h.userData.targetIdx)) {
                    h.visible = false;
                    h.userData.targetIdx = -1;
                }
            });
        }

        // STEP 2: Clear stale hover state (critical fix!)
        if (window._highlightIdx != null && !_actuallySelected.has(window._highlightIdx)) {
            window._highlightIdx = null;
        }

        // STEP 3: Re-assert ONLY truly selected items
        if (Array.isArray(window.selection) && window.selection.length) {
            for (let i = 0; i < window.selection.length; i++) {
                const entry = window.selection[i];
                let selKey = null;
                if (typeof entry === 'string') {
                    selKey = entry;
                } else if (entry && typeof entry === 'object') {
                    selKey = entry.key || entry.uuid || entry.id || null;
                }
                if (!selKey) continue;

                let selType = null;
                if (window.pathwaysMeshesMap && window.pathwaysMeshesMap[selKey] != null) {
                    selType = 'pathway';
                } else if (window.reactionsMeshesMap && window.reactionsMeshesMap[selKey] != null) {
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
    if (window.allReactionsInstancesMeshes) {
        window.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) {
                updateInstancedMeshBounds(obj);
            }
        });
    }

    // 2) Update reaction lines (LineSegments - simpler case)
    if (window.allReactionsLines) {
        window.allReactionsLines.traverse(obj => {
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
    if (window.allPathwaysMesh) {
        updateInstancedMeshBounds(window.allPathwaysMesh);
    }

    // 4) Force the raycaster to recompute on next intersection check
    if (window.raycaster) {
        // Increase threshold slightly if objects are still hard to hit
        raycaster.params.Line.threshold = 0.1 * Math.max(x, y, z);
    }
}



export function renderCube() {
    requestAnimationFrame(renderCube);

    // Always use the currently active camera if you sometimes swap it
    const _cam = (window.activeCamera && window.activeCamera.isCamera) ? window.activeCamera : camera;
    raycaster.setFromCamera(mouse, _cam);

    // Optional: ensure layers match (comment out if you use layers non-default)
    // raycaster.layers.mask = _cam.layers.mask;



    // 1) Build a robust target list (don’t assume a single container name)
    const targets = [];
    // Preferred explicit containers if you have them:
    if (window.allReactionsInstancesMeshes && window.allReactionsInstancesMeshes.children) {
        targets.push(...window.allReactionsInstancesMeshes.children);
    }
    // NEW: Add reaction lines to raycast targets
    if (window.allReactionsLines && window.allReactionsLines.children) {
        targets.push(...window.allReactionsLines.children);
    }
    if (window.reactionsGroup && window.reactionsGroup.children) {
        targets.push(...window.reactionsGroup.children);
    }
    // Fallback: traverse the main scene for InstancedMesh that carry our metadata
    if (window.scene && targets.length === 0) {
        window.scene.traverse(obj => {
            if (obj && obj.isInstancedMesh && obj.userData && (obj.userData.rxIdList || obj.userData.reactionIds)) {
                targets.push(obj);
            }
        });
    }

    let hitFound = false;



    if (targets.length && window.raycast) {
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

                window._hoveredReaction = {
                    reactionId,
                    instanceId,
                    mesh: obj,
                    point: finalHit.point,
                    basePosition: basePos ? basePos[instanceId] : null,
                    sampleKey: (obj.parent && obj.parent.name) ? obj.parent.name : null
                };
                hitFound = true;

                let compositeKey = null;
                const bp = basePos ? basePos[instanceId] : null;
                if (bp && Array.isArray(window.pathwayModels) && window.pathwayModels.length) {
                    const pathwayIdx = Math.round(bp.y);
                    const pathwayModel = window.pathwayModels[pathwayIdx];
                    const sample = (obj.parent && obj.parent.name) ? obj.parent.name : null;
                    if (pathwayModel && sample && reactionId) {
                        compositeKey = `${pathwayModel.id}|${sample}|${reactionId}`;
                    }
                }

                if (compositeKey && window._lastRayUuid && window._lastRayUuid !== compositeKey && typeof highlightElement === 'function') {
                    const prev = window._lastRayUuid;
                }

                if (compositeKey && window._lastRayUuid !== compositeKey && typeof highlightElement === 'function') {
                    window._lastRayUuid = compositeKey;
                    highlightElement(compositeKey, 'reaction', true);
                }

            } else if (obj.isLineSegments) {
                const segmentIndex = Math.floor((finalHit.index ?? 0) / 2);
                const rxIds = obj.userData.rxIdList;
                const reactionId = rxIds ? rxIds[segmentIndex] : undefined;

                if (reactionId) {
                    window._hoveredReaction = {
                        reactionId,
                        segmentIndex,
                        mesh: obj,
                        point: finalHit.point,
                        basePosition: null,
                        sampleKey: (obj.parent && obj.parent.name) ? obj.parent.name : null
                    };
                    hitFound = true;

                    let compositeKey = null;
                    const xz = window.allReactionsXZ[reactionId];
                    if (xz && Array.isArray(window.pathwayModels)) {
                        const pathwayIndices = pathwayIndicesForReaction(reactionId);
                        if (pathwayIndices.size > 0) {
                            const firstIdx = Array.from(pathwayIndices)[0];
                            const pathwayModel = window.pathwayModels[firstIdx];
                            const sample = (obj.name || obj.parent?.name) || null;
                            if (pathwayModel && sample && reactionId) {
                                compositeKey = `${pathwayModel.id}|${sample}|${reactionId}`;
                            }
                        }
                    }

                    if (compositeKey && window._lastRayUuid !== compositeKey && typeof highlightElement === 'function') {
                        window._lastRayUuid = compositeKey;
                        highlightElement(compositeKey, 'reaction', true);
                    }
                }
            }
        }
    }

    if (!hitFound) {
        window._hoveredReaction = null;

        if (window._lastRayUuid && typeof highlightElement === 'function') {
            const prev = window._lastRayUuid;
            window._lastRayUuid = null;

            // Parse the composite key
            const parts = prev.split('|');
            const isThisElementSelected = parts.length === 3 &&
                window._isReactionSelected &&
                window._isReactionSelected(parts[0], parts[2]);

            // Only unhighlight if THIS specific element is NOT selected
            if (!isThisElementSelected) {
                highlightElement(prev, 'reaction', false);

                // === NEW: Re-assert all active selections after closing hover ===
                const hasAnySelection = Array.isArray(window.selection) && window.selection.length > 0;
                if (hasAnySelection) {
                    // Re-trigger animations for all selected items to restore their visuals
                    window.selection.forEach(entry => {
                        if (entry.type === 'pathway') {
                            animateAccordion(entry.pathwayUUID, true, 0, true, null);
                        } else if (entry.type === 'reaction') {
                            // Build composite key for reactions
                            const pathwayModel = window.pathwayModels?.find(m => m.id === entry.pathwayUUID);
                            if (pathwayModel) {
                                animateAccordion(entry.pathwayUUID, true, 0, true, entry.reactionId);
                            }
                        }
                    });
                }
            }
        }
    }





    orbitControls.update();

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
    if (window._reactionLabels) {
        window._reactionLabels.forEach(label => {
            if (label.parent) labelsScene.remove(label);
            if (label.element) label.element.remove();
        });
        window._reactionLabels.clear();
    }
}

// === REPLACEMENT: safer raycast-selection click handler ======================
// Location: MGS.2.GUI.js (replace the existing document.body 'click' listener)

(function () {
    // Helper: clicks inside UI elements we must ignore entirely
    function isInUI(el) {
        return !!(el.closest &&
            el.closest(
                [
                    '#sceneGraphTree',          // FancyTree panel
                    '.ui-menu',                 // jQuery-UI menu container
                    '.ui-selectmenu-menu',      // jQuery-UI selectmenu popup
                    '.ui-selectmenu-button',    // jQuery-UI selectmenu button
                    '.ui-dialog',               // jQuery-UI dialogs
                    '.lil-gui'                  // lil-gui panels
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

    document.body.addEventListener('click', function (evt) {
        // 1) Ignore clicks on checkboxes (as you already did)
        if (evt.target && evt.target.type === 'checkbox') return;

        // 2) Ignore clicks inside any UI control/overlay so jQuery-UI & lil-gui behave normally
        if (isInUI(evt.target)) return;

        // 3) Only act when the click actually happened on the 3D canvas
        const canvas = getCanvas();
        if (!canvas || !canvas.isConnected) return;

        const path = (typeof evt.composedPath === 'function') ? evt.composedPath() : [];
        const clickedCanvas = path.length ? path.includes(canvas) : canvas.contains(evt.target);

        // Get the fancytree instance
        const tree = $("#sceneGraphTree").fancytree("getTree");
        if (!tree) return;

        if (window._lastRayUuid == null) return;

        // ═══ FIX: Find the EXACT node using the full composite key ═══
        const exactNode = tree.getNodeByKey(window._lastRayUuid);
        if (exactNode) {
            exactNode.toggleSelected(); // fires your existing select handlers
            exactNode.render();         // immediate UI refresh
        } else {
            // Fallback: if exact node not found, try finding by reaction ID
            const parts = window._lastRayUuid.split("|");
            const nodes = tree.findAll(parts[2]);
            if (nodes && nodes.length) {

                for (let i = 0; i < nodes.length; i++) {
                    const n = nodes[i];
                    n.toggleSelected();
                    n.render();
                    highlightElement(n.key, 'reaction', null, false);
                }
                /*const n = nodes[0];
                n.toggleSelected();
                n.render();*/
            }
        }
    }, { passive: true });
})();


// === MICRO-PROFILER (TEMP) ===================================================
(function () {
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
})();
// ============================================================================
// ─────────────────────────────────────────────────────────────────────────────
// LMB hold-based selection suppression (NEW)
//  - If left mouse is held > 1000 ms, suppress any selectElement() calls
//    *since the 1000 ms threshold* and continue suppressing until 1000 ms
//    after the subsequent left-button mouseup.
// ─────────────────────────────────────────────────────────────────────────────
(function __injectSelectSuppressionGate() {
    // Tunable threshold (ms)
    window.__SELECT_SUPPRESS_MS = 1000;

    // Global state (NEW)
    window._lmbDown = false;               // true while left button is down
    window._lmbDownAt = 0;                 // performance.now() timestamp of mousedown
    window._suppressSelectUntil = 0;       // any selectElement() until this time is discarded

    // Internal timer handle
    let __lmbHoldTimer = null;

    // Helper (no external references elsewhere)
    function __now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }

    // Start tracking on LMB down
    document.addEventListener('mousedown', function __lmbDownHandler(e) {
        if (e && e.button === 0) {
            window._lmbDown = true;
            window._lmbDownAt = __now();

            if (__lmbHoldTimer) { clearTimeout(__lmbHoldTimer); __lmbHoldTimer = null; }
            // At threshold, begin suppression "since then"
            __lmbHoldTimer = setTimeout(() => {
                if (window._lmbDown) {
                    const t = __now();
                    // Begin suppression from this moment forward
                    if (t > window._suppressSelectUntil) {
                        window._suppressSelectUntil = t; // immediate block (selects since now are dropped)
                    }
                }
            }, window.__SELECT_SUPPRESS_MS);
        }
    }, true);

    // On LMB up, extend suppression window by +threshold if the hold exceeded threshold
    document.addEventListener('mouseup', function __lmbUpHandler(e) {
        if (e && e.button === 0) {
            const t = __now();
            if (__lmbHoldTimer) { clearTimeout(__lmbHoldTimer); __lmbHoldTimer = null; }

            const held = window._lmbDownAt ? (t - window._lmbDownAt) : 0;
            // If we crossed the hold threshold (or suppression is already active), keep blocking for +threshold
            if (held >= window.__SELECT_SUPPRESS_MS || t <= window._suppressSelectUntil) {
                window._suppressSelectUntil = t + window.__SELECT_SUPPRESS_MS;
            }

            window._lmbDown = false;
            window._lmbDownAt = 0;
        }
    }, true);
})();
