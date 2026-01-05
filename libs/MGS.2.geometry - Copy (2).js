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

export let mainScene, labelsScene, pathwaysScene;
export let renderer, labelRenderer, camera, orbitControls, raycaster, mouse;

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

const canvas = document.createElement('canvas');
canvas.id = 'renderCanvas';

const ui = new UI.UI(canvas, renderer, camera);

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
    mouse = new THREE.Vector2();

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



    const ui = new UI.UI(canvas, renderer, camera);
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
    const rrPoints = rrShape.getPoints(20); // 10 segments per corner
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

        window.pathwaysTransforms[idx].quat.copy(dummy.quaternion);
        window.pathwaysTransforms[idx].pos.set(midX * xScale, window.pathwaysPositions[pw], midZ * zScale);
        window.pathwaysTransforms[idx].scale.set(scaleX * xScale, scaleZ * zScale, 1);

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
    const xScale = parseFloat(MC_UI.settingsGUIParameters.reactions_X_scale) || 1;
    const yScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Y_scale) || 1;
    const zScale = parseFloat(MC_UI.settingsGUIParameters.reactions_Z_scale) || 1;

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
        const im = new THREE.InstancedMesh(geometryClone, reactionMaterial.clone(), total);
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
        const op = window.booleanOperator.selectEl.value;
        const idA = window.ctrlA.selectEl.value;
        const idB = window.ctrlB.selectEl.value;
        const find = id => window.currentProject.children.find(c => c.id === id)
            .children[0].data.filter(r => window.uniqueReactions.includes(r[2]));
        const A = find(idA), B = find(idB);
        const setA = new Set(A.map(r => r[2])), setB = new Set(B.map(r => r[2]));
        let RA = [], RB = [];

        switch (op) {
            case 'A∪B': RA = [...A, ...B.filter(r => !setA.has(r[2]))]; RB = [...RA]; break;
            case 'A∩B': RA = A.filter(r => setB.has(r[2])); RB = [...RA]; break;
            case 'A∧¬B': RA = A.filter(r => !setB.has(r[2])); RB = []; break;
            case 'B∧¬A': RA = []; RB = B.filter(r => !setA.has(r[2])); break;
            case 'A△B': RA = A.filter(r => !setB.has(r[2])); RB = B.filter(r => !setA.has(r[2])); break;
        }

        buildGroup(idA, RA);
        buildGroup(idB, RB);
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
    targetHighlight.material.opacity = 1.0;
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
      background: rgba(0,0,0,0.5);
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
      transition: transform 0.2s ease, box-shadow 0.2s ease;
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
            inner.innerHTML = reactionName + "<br>" + window.reactionsDescription[reactionId.slice(0, 6)];
        } else {
            inner.textContent = reactionName;
        }

        div.appendChild(inner);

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
                content.innerHTML = reactionName + "<br><span style='font-size:8px;'>" + window.reactionsDescription[reactionId.slice(0, 6)].replace(";", ";<br>") + "</span>";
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
        label.position.set(x + 1.5, middleY, z);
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
    transition: transform 0.2s ease, box-shadow 0.2s ease;
    will-change: transform;
    backface-visibility: hidden;
  }

  /* Hover scale & emphasis, matching reactions */
  .pathwayLabel:hover .pathwayLabel__content {
    transform: scale(1.5);
    box-shadow: 0 2px 6px rgba(0,0,0,0.6);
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



function updatePathwayLabelPositions(activeLabels, pathwaysTransforms, animatedYs, xScale, zScale, primaryIdx, secondaryPathwayIndices) {
    if (!activeLabels.size) return;

    const labels = Array.from(activeLabels.entries());
    const placedLabels = [];

    // Sort labels by their Y position (lowest first)
    labels.sort(([idxA], [idxB]) => animatedYs[idxA] - animatedYs[idxB]);

    for (const [idx, label] of labels) {
        const t = pathwaysTransforms[idx];
        if (!t) continue;

        // Calculate base position (left side of the pathway plane)
        const baseX = t.pos.x * xScale - (101 * t.scale.x / 2) - LABEL_OFFSET;
        const baseY = animatedYs[idx];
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
        if (idx === primaryIdx) {
            // Primary pathway label (red accent)
            // Primary pathway label (red accent) — style the INNER content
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



function animateAccordion(uuid, isOpening, duration = 500, isSelect, hoveredReactionId = null) {
    const mesh = window.allPathwaysMesh;
    const primaryIdx = window.pathwaysMeshesMap[uuid];
    if (primaryIdx == null) return;

    // === Selection gate ==========================================================
    const pathwayUUID = uuid; // clarity
    const pathwaySelected = window._isPathwaySelected(pathwayUUID);
    const hasRxSelected = window._hasAnyReactionSelectedInPathway(pathwayUUID);
    const thisRxSelected = hoveredReactionId ? window._isReactionSelected(pathwayUUID, hoveredReactionId) : false;

    // If this pathway (or any of its reactions) is selected, we must keep it "open-like".
    const keepOpen = !!(pathwaySelected || hasRxSelected || thisRxSelected);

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
    const isReactionHover = (isOpening === true && isSelect !== true && !!hoveredReactionId);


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
    const openYs = computeAccordionYs(baseYs0, primaryIdx, MC_UI.settingsGUIParameters.accordion_spacing || 10);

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
            const isPrimaryIdx = (idx === primaryIdx);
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
        _selPrimaryIdx.forEach((idx) => {
            const h = window.primaryHighlightsPool.children[used++];
            if (!h) return;
            const t = window.pathwaysTransforms[idx];
            if (!t) return;

            const baseWidth = (101 * t.scale.x * xScale) + 10;
            const baseDepth = (101 * t.scale.y * zScale) + 10;

            h.visible = true;
            h.userData.targetIdx = idx;

            // Freeze selected primaries at max; hovered one pulses
            const freeze = (idx !== primaryIdx) || !isReactionHover;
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
            startHighlightPulse(secondaryHighlight, baseWidth, baseDepth, true);

            if (freezeAtMax) {
                if (typeof stopHighlightPulse === 'function') stopHighlightPulse(secondaryHighlight);
                secondaryHighlight.userData.grow = 1;
            } else {
                secondaryHighlight.userData.grow = effectiveOpen ? 0 : 1;
            }

            activeSecondaries.push(secondaryHighlight);
        });
    }



    const roundKey = (x, z) => `${Math.round(x * 1000) / 1000}|${Math.round(z * 1000) / 1000}`;
    const highlightXZSet = new Set();
    if (effectiveOpen) {
        for (const rx of highlightedRxSet) {
            const xz = window.allReactionsXZ[rx];
            if (xz) highlightXZSet.add(roundKey(xz[0] * xScale, xz[1] * zScale));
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

    tween(duration, (u) => {
        if (window._accordionEpoch !== myEpoch) return;

        const elapsed = performance.now() - animationStartTime;
        // Freeze pulses at maximum when selecting; otherwise keep the sinus
        const pulseFactor = freezeAtMax ? 1 : (effectiveOpen ? (Math.sin(elapsed * 0.008) + 1) / 2 : 0);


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

            // Do we have any persisted selection globally?
            const hasAnySelection =
                (window._selectionIndex && typeof window._selectionIndex.size === 'number' && window._selectionIndex.size > 0) ||
                (Array.isArray(window.selection) && window.selection.length > 0);

            const globalPrimary = new Set();   // pathway indices
            const globalSecondary = new Set(); // pathway indices

            if (hasAnySelection) {
                // Build primaries + collect selected reaction IDs from the global selection index.
                const selectedRids = new Set();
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
                            selectedRids.add(rid);
                        }
                    }
                }

                // Any other pathways that carry those selected reactions become global secondaries.
                selectedRids.forEach(rid => {
                    const carriers = pathwayIndicesForReaction(rid); // already in your file; returns Set of indices
                    carriers.forEach(i => { if (!globalPrimary.has(i)) globalSecondary.add(i); });
                });

                // Merge THIS call's local context (hover/open) additively.
                if (Number.isInteger(primaryIdx)) globalPrimary.add(primaryIdx);
                secondaryPathwayIndices.forEach(i => { if (!globalPrimary.has(i)) globalSecondary.add(i); });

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
                // No persisted selection — preserve your original per-pathway behavior.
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
        updatePathwayLabelPositions(_activeLabels, window.pathwaysTransforms, animatedYs, xScale, zScale, primaryIdx, secondaryPathwayIndices);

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



        // ── NEW: Update reaction label positions ─────────────────────────────
        if (effectiveOpen) {
            updateReactionLabelPositions(highlightedRxSet, animatedYs, xScale, zScale);
        } else {
            // Hide all reaction labels when closing
            if (window._reactionLabels) {
                window._reactionLabels.forEach(label => {
                    label.visible = false;
                });
            }
        }

        // Animate Reactions with continuous pulsing
        window.allReactionsInstancesMeshes.traverse(obj => {
            if (!(obj.isInstancedMesh && obj.userData.basePositions)) return;
            const basePositions = obj.userData.basePositions;
            const opacityAttr = obj.geometry.attributes?.instancedOpacity;
            if (!opacityAttr) return;

            for (let i = 0; i < obj.count; i++) {
                const p = basePositions[i];
                const key = roundKey(p.x * xScale, p.z * zScale);
                const isOverallHighlighted = highlightXZSet.has(key);

                const set = pulsingReactionsByMesh.get(obj);
                const shouldPulse = !!(set && set.has(i));

                opacityAttr.setX(i, isOverallHighlighted ? 1.0 : (effectiveOpen ? 0.001 : 1.0));

                const originalPathwayIndex = Math.round(p.y);
                const newY = animatedYs[originalPathwayIndex] * yScale; // Apply Y scaling
                reactionDummy.position.set(p.x * xScale, newY, p.z * zScale);

                if (shouldPulse && effectiveOpen) {
                    const maxScale = 1.0 + 1.3 * 1.0; // pulse peak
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
            for (let i = 0; i < segmentInfo.length; i++) {
                const info = segmentInfo[i];
                let show = false;
                if (effectiveOpen) {
                    const lineX = positionAttr.getX(i * 2);
                    const lineZ = positionAttr.getZ(i * 2);
                    const key = roundKey(lineX * xScale, lineZ * zScale);
                    show = highlightXZSet.has(key);
                }
                const alpha = show ? 1.0 : (effectiveOpen ? 0.001 : 0.1);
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

        secondaryPathwayIndices.forEach((idx, i) => {
            const secondaryHighlight = window.secondaryHighlightsPool.children[i];
            if (!secondaryHighlight || !secondaryHighlight.visible) return;
            const t = window.pathwaysTransforms[idx];
            const centerPos = new THREE.Vector3(t.pos.x * xScale, animatedYs[idx] * yScale, t.pos.z * zScale);
            secondaryHighlight.position.copy(centerPos);
            secondaryHighlight.userData.grow = growFactor;
        });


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
                h.userData.grow = growFactor;
            });
        }


        // Finalization at the end of the tween
        if (u > 0.99 && window._accordionEpoch === myEpoch) {
            const transforms = window.pathwaysTransforms || [];
            for (let i = 0; i < transforms.length; i++) {
                transforms[i].pos.y = effectiveOpen ? openYs[i] : baseYs0[i];
            }

            if (reactionsGroup && reactionsGroup.userData) {
                reactionsGroup.userData._inTween = false;
            }

            if (!effectiveOpen && window._highlightIdx === primaryIdx) {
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

    // --- Re-assert persistent selection after any hover/open/close pass ---
    // Requires window.selection to be an array of selected UUIDs or objects containing keys.
    // We infer type from existing maps to avoid introducing new globals.
    if (Array.isArray(window.selection) && window.selection.length) {
        for (let i = 0; i < window.selection.length; i++) {
            const entry = window.selection[i];

            // Accept either a raw key or an object with key/uuid/id
            let selKey = null;
            if (typeof entry === 'string') {
                selKey = entry;
            } else if (entry && typeof entry === 'object') {
                selKey = entry.key || entry.uuid || entry.id || null;
            }
            if (!selKey) continue;

            // Infer type from existing indices (do NOT create new state)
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


// hook into your fancytree hover
export function highlightElement(uuid, type, isHighlight) {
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

window.selection = [];


export function selectElement(uuid, type, isHighlight = null, isSelect) {
    // Record or clear selection first
    if (type === "pathway") {
        if (isSelect === true) {
            window._addSelection('pathway', uuid, null);
        }
        if (isSelect === false) {
            // Remove the pathway itself
            window._removeSelection('pathway', uuid, null);

            // Also purge any reaction selections under this pathway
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

                // NEW — if this was the last selected reaction under the pathway, unselect the pathway itself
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
                    // --- NEW: purge exclusions for ALL reactions under this pathway ---
                    if (window._selectionExclusions && typeof window._selectionExclusions.forEach === 'function') {
                        // Build the set of reactionIDs that belong to this pathway
                        const pathwayReactionIDs = new Set();
                        // Prefer keys from your reaction index if available (expects keys like `${pathway}|${sample}|${rx}`)
                        if (window.allReactionsXZ && typeof window.allReactionsXZ === 'object') {
                            for (const k of Object.keys(window.allReactionsXZ)) {
                                const p = k.split('|');
                                if (p.length === 3 && p[0] === pathwayUUID) pathwayReactionIDs.add(p[2]);
                            }
                        }

                        // Collect entries to remove to avoid mutating the Set during iteration issues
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
            // Prefer the local reactionID if you already compute it here; otherwise fall back to the UI-set global.
            const hId = (isHighlight === true && isSelect !== true)
                ? (typeof reactionID !== 'undefined' && reactionID !== null ? reactionID : window._hoveredReactionId)
                : null;


            // IMPORTANT: When hovering, re-sync every already-selected pathway so their
            // rings/labels remain visible while we add the hovered overlay.
            // (No helpers, no new structures: just reuse your selection index.)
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



export function updateReactionsOpacity() {

    reactionMaterial.opacity = MC_UI.settingsGUIParameters.reactions_opacity;
}

export function updateLinksOpacity() {

    linksMaterial.opacity = MC_UI.settingsGUIParameters.links_opacity;
}

export function updatePathwaysOpacity() {

    pathwayMaterial.opacity = MC_UI.settingsGUIParameters.pathways_opacity;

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

    // Store current scale values globally to persist them
    window.currentScaleX = x;
    window.currentScaleY = y;
    window.currentScaleZ = z;

    // ── Lines group (kept consistent with your existing logic)
    if (window.allReactionsLines) {
        window.allReactionsLines.scale.set(window.currentScaleX, window.currentScaleY, window.currentScaleZ);
    }

    // ── Pathways instanced planes (keep your original transforms)
    const allPathwaysMesh = window.allPathwaysMesh;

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
        newScale.y *= window.currentScaleZ; // (your planes are rotated; keep your Y←Z mapping)

        pathwayDummy.position.copy(newPosition);
        pathwayDummy.scale.copy(newScale);
        pathwayDummy.rotation.set(Math.PI / 2, 0, 0);

        pathwayDummy.updateMatrix();
        allPathwaysMesh.setMatrixAt(i, pathwayDummy.matrix);
    }
    allPathwaysMesh.instanceMatrix.needsUpdate = true;

    // ── Reactions instanced meshes (keep your existing logic)
    if (window.allReactionsInstancesMeshes) {
        window.allReactionsInstancesMeshes.traverse(obj => {
            if (!obj.isInstancedMesh) return;
            const mesh = obj;
            const base = mesh.userData.basePositions;
            if (!base) return;

            const dummy = new THREE.Object3D();
            for (let i = 0; i < mesh.count; i++) {
                const p = base[i];
                dummy.position.set(
                    p.x * window.currentScaleX,
                    p.y * window.currentScaleY,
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

    // ─────────────────────────────────────────────────────────────
    // NEW: Refresh highlights + labels/leaders to match the new scale
    //      (no visual mode changes; just a re-assert of the *current* state)
    // ─────────────────────────────────────────────────────────────
    try {
        // 1) Re-assert any active SELECTION (pathways and/or reactions)
        if (Array.isArray(window.selection) && window.selection.length) {
            for (let i = 0; i < window.selection.length; i++) {
                const entry = window.selection[i];

                // Accept either a raw key or an object with key/uuid/id
                let selKey = null;
                if (typeof entry === 'string') {
                    selKey = entry;
                } else if (entry && typeof entry === 'object') {
                    selKey = entry.key || entry.uuid || entry.id || null;
                }
                if (!selKey) continue;

                // Infer type from existing indices (do NOT create new state)
                let selType = null;
                if (window.pathwaysMeshesMap && window.pathwaysMeshesMap[selKey] != null) {
                    selType = 'pathway';
                } else if (window.reactionsMeshesMap && window.reactionsMeshesMap[selKey] != null) {
                    selType = 'reaction';
                }

                if (selType) {
                    // Re-assert selection (selection path triggers animateAccordion recompute)
                    selectElement(selKey, selType, null, true);
                }
            }
        }


        // 2) If a pathway is currently open/hovered, refresh OR close it depending on global selection.
        const _hasAnySelection = Array.isArray(window.selection) && window.selection.length > 0;

        if (Number.isInteger(window._highlightIdx)) {
            const pid = window.pathwayModels?.[window._highlightIdx]?.id;
            if (pid) {
                if (_hasAnySelection) {
                    // keep rings/labels in sync with current selection
                    animateAccordion(pid, true, 0, null, null);
                } else {
                    // no selection and no explicit hover => close and clear stale highlight
                    animateAccordion(pid, false, 0, null, null);
                    window._highlightIdx = undefined;
                }
            }
        }

    } catch (err) {
        console.warn('updateReactionsScale: refresh warning:', err);
    }
}



export function renderCube() {
    requestAnimationFrame(renderCube);

    raycaster.setFromCamera(mouse, camera);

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


