import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { MenuBar } from '../../src/ui/components/MenuBar.js';
import { ControlFolder } from '../../src/ui/components/ControlPanel.js';

import * as updateRender from './MGS.2.geometry.js';
import * as bioModels from './MGS.2.js';
import * as UI from './ui.js';
import { MC, mcRoot } from './MGS.2.state.js';
import { menuItems } from './index.js';
import { KEGGLoader } from './kegg/KEGGLoader.js';
import { KEGGRenderer } from './kegg/KEGGRenderer.js';
import { NetworkRenderer } from './kegg/NetworkRenderer.js';
import { StringLoader, STRING_COLORS } from './kegg/StringLoader.js';
import { ReactomeLoader, REACTOME_COLORS } from './kegg/ReactomeLoader.js';
import { MegaGraph } from './kegg/MegaGraph.js';
import { MegaGraphBuilder } from './kegg/MegaGraphBuilder.js';
import { entityRegistry } from './mc-entity-registry.js';
import { followSamples } from './mc-geo-markers.js';
import { reportHover } from './mc-raw-hover.js';
import { mcInteraction } from './mc-interaction.js';
import { openOrganismPanel } from './mc-organism-panel.js';
import * as outline from './mc-outline.js';
import { RenderPanel, RenderPanelManager, makeDockable } from './mc-render-panel.js';
import { projectManager } from '../../src/project/ProjectManager.js';
import { Dataset, DataSpec } from '../../src/project/Dataset.js';
import { codeUrl, dataUrl } from '../../src/utils/appUrls.js';

/**
 * What this module did as it loaded, run once by MetaCube's start (start.js)
 * after the KEGG catalogues: the entity registry, the mega-graph, the empty
 * project and the UI instance.
 */
export function startGUI() {
    MC.entityRegistry = entityRegistry; // expose on MC for cross-module access

    // Pre-populate EntityRegistry with all ~12K KEGG reactions so cross-view
    // lookups succeed regardless of which KEGG map is loaded
    if (MC.data.reactionsDescription) {
        entityRegistry.populateFromReactionCatalog(MC.data.reactionsDescription);
    }

    // Load pre-built mega-graph at startup (silently fail if not found)
    (async () => {
        try {
            const mg = new MegaGraph();
            await mg.loadFromURL(new URL('data/kegg_mega_graph.json', import.meta.url));
            await mg.loadBriteCategories();
            MC.megaGraph = mg;
            console.info(`[MegaGraph] Loaded: ${mg.reactionCount} reactions, ${mg.compoundCount} compounds` +
                (mg.pathwayCategories ? `, ${Object.keys(mg.pathwayCategories).length} pathway→category mappings` : ''));
        } catch {
            MC.megaGraph = null;
        }
    })();

    MC.data.currentProject = new bioModels.MCProject();
    MC.data.currentSample = new bioModels.Sample();

    MC.data.allProjects = [];

    MC.ui.ui = new UI.UI(updateRender.canvas, updateRender.renderer, updateRender.camera);
}

//----------------------------------------------------------------------------------------- GUI functions
export let fileGUIParameters, settingsGUIParameters;
let settingsGUI;
let orbitControls;

export let depthWrite = false;



// Vanilla modal dialog (replaces jQuery UI dialog for simple prompts)
function _mcModal(title, contentEl, buttons, width = 350) {
    const overlay = document.createElement('div');
    Object.assign(overlay.style, {
        position: 'fixed', inset: '0', background: 'rgba(0,0,0,.5)',
        zIndex: '10000', display: 'flex', alignItems: 'center', justifyContent: 'center'
    });
    const dlg = document.createElement('div');
    Object.assign(dlg.style, {
        background: '#2a2a2a', color: '#eee', borderRadius: '6px',
        minWidth: width + 'px', maxWidth: '90vw',
        boxShadow: '0 8px 32px rgba(0,0,0,.5)'
    });
    const hdr = document.createElement('div');
    Object.assign(hdr.style, { padding: '10px 16px', fontWeight: 'bold', borderBottom: '1px solid #444' });
    hdr.textContent = title;
    dlg.appendChild(hdr);
    const body = document.createElement('div');
    body.style.padding = '16px';
    body.appendChild(contentEl);
    dlg.appendChild(body);
    const bar = document.createElement('div');
    Object.assign(bar.style, { padding: '10px 16px', textAlign: 'right', borderTop: '1px solid #444' });
    const close = () => overlay.remove();
    let firstBtn;
    for (const [label, fn] of Object.entries(buttons)) {
        const btn = document.createElement('button');
        btn.textContent = label;
        Object.assign(btn.style, { marginLeft: '8px', padding: '4px 16px', cursor: 'pointer' });
        btn.addEventListener('click', () => fn(close));
        bar.appendChild(btn);
        if (!firstBtn) firstBtn = btn;
    }
    dlg.appendChild(bar);
    dlg.addEventListener('keypress', e => { if (e.key === 'Enter' && firstBtn) firstBtn.click(); });
    overlay.appendChild(dlg);
    mcRoot().appendChild(overlay);
    if (firstBtn) firstBtn.focus();
    return close;
}

function onWindowResize() {
    // MetaDAG panel handles its own resize via ResizeObserver
    // This is a legacy fallback for the settings panel resize behavior
    if (updateRender.metadagPanel?._contentEl) {
        const w = updateRender.metadagPanel._contentEl.clientWidth;
        const h = updateRender.metadagPanel._contentEl.clientHeight;
        if (w > 0 && h > 0) {
            updateRender.camera.aspect = w / h;
            updateRender.camera.updateProjectionMatrix();
            updateRender.renderer.setSize(w, h);
        }
    }
}



export function initUI() {



    //console.log("currentProject: ", currentProject);

    MC.data.currentProject.title = "New MCProject";


    const rootNode =
    {
        title: "scene graph [New MCProject]",
        key: "mcproject",
        folder: true,
        expanded: true,
        children: [],
        type: "sceneRoot",
        icon: false
    };

    MC.data.allProjects.push(rootNode);

    /*
        MC.data.allProjects[0].children.push({
    
            title: currentProject.title,
            folder: true,
            expanded: true,
            children: [],
            type: "MCProject",
            icon: false
        });
    
    */

    if (MC.data.currentProject.children.length == 0) {
        /*
                const newMetagenome = new bioModels.Metagenome("New Metagenome");
                currentProject.addMetagenome(newMetagenome);
        
                const newOrganism = new bioModels.Organism("New Organism");
        
                const newMetabolism = new bioModels.Metabolism("New Metabolism");
        
                const newPathway = new bioModels.Pathway("New Pathway");
        
        
                currentProject.children[0].children.push(newOrganism);
        
                currentProject.children[0].children[0].children.push(newMetabolism);
        
                currentProject.children[0].children[0].children[0].children.push(newPathway);
        */
    }

    //console.log(currentProject);


    // 3a) Point at your new sidebar


    // 3b) Create the GUI container inside that
    const guiContainer = document.createElement("div");
    guiContainer.style.position = "relative";  // let lil-gui absolutely position within


    document.addEventListener('mousemove', onMouseMove);

    document.addEventListener('mouseup', onMouseUp, true);
}

/**
 * The open project as a .mgp's JSON (MetaCube's one writer: Project > Save
 * project as… and the .mgp a PRISM project file carries): the project, its
 * selection and its settings — Rendering, Layout, Sort, Boolean operations,
 * Venn / Multi-sample.
 * @param {string} name - The file's name, without .mgp
 * @returns {string}
 */
export function projectPayload(name) {
    const uuid = bioModels.generateUUID();
    const date = new Date().toUTCString();

    // flatten any one‐deep Sample wrappers, but not one whose sample holds its
    // rows itself (Legionella's): read back, its rows would be one level short
    const flattenedChildren = MC.data.currentProject.children.map(s => {
        if (s.children.length === 1 && s.children[0].type === 'sample' && !Array.isArray(s.children[0].data)) {
            return s.children[0];
        }
        return s;
    });

    const projectToSave = {
        ...MC.data.currentProject,
        children: flattenedChildren
    };

    // ----- NEW: capture GUI + jQuery-UI state (all gated; no breakage if absent) -----
    // settingsGUI (your lil-gui backing object)
    const savedSettings = (typeof settingsGUIParameters === 'object' && settingsGUIParameters)
        ? { ...settingsGUIParameters }
        : null;

    // Select state + boolean toggle
    const jqState = {
        operand_A:
            (MC.ui.ctrlA && MC.ui.ctrlA.selectEl && MC.ui.ctrlA.selectEl.value) || null,
        operand_B:
            (MC.ui.ctrlB && MC.ui.ctrlB.selectEl && MC.ui.ctrlB.selectEl.value) || null,

        // boolean operator (union, intersection, …)
        operator:
            (MC.ui.booleanOperator && MC.ui.booleanOperator.selectEl && MC.ui.booleanOperator.selectEl.value) || "",

        // sort dropdowns (created with addJQueryUISelectToController)
        sortReactionsBy: (typeof MC.settings.sortReactionsBy !== 'undefined') ? MC.settings.sortReactionsBy : null,
        sortPathwaysBy: (typeof MC.settings.sortPathwaysBy !== 'undefined') ? MC.settings.sortPathwaysBy : null,

        // boolean enabler (the checkbox in the "operations" folder)
        booleans: !!(MC.ui.booleans && typeof MC.ui.booleans.booleans === 'boolean'
            ? MC.ui.booleans.booleans
            : false)
    };

    // Venn / Multi-sample (older files have none: their Venn opens off)
    const venn = MC.ui.venn;
    const vennState = {
        enabled: venn.enabled === true,
        selectedSamples: [...venn.selectedSamples],
        mode: venn.mode,
        k: venn.k,
        exactCombo: venn.exactCombo,
        displayMode: venn.displayMode,
        // Its levels' colours picked (by N - k; null: the default)
        colors: Array.from(venn.colors || [], (c) => c || null),
        // Flower or nested (older files have none: the flower); the flower's petals' colours picked, by sample
        layout: venn.layout === 'nested' ? 'nested' : 'flower',
        petalColors: { ...(venn.petalColors || {}) }
    };

    const payload = {
        id: `${uuid}_${name}`,
        date: date,
        project: projectToSave,
        // already present in your file (kept intact)
        selection: Array.isArray(MC.selection.selection) ? [...MC.selection.selection] : [],
        // NEW
        ui: {
            settings: savedSettings,
            jquery: jqState,
            venn: vennState
        }
    };

    return JSON.stringify(payload);
}

export function createFileGUI() {

    let newMCProject = document.createElement('button');

    newMCProject.id = "newMCProject";
    newMCProject.style.display = "none";

    let loadMGSFile = document.createElement('input');

    loadMGSFile.id = "loadMGSFile";
    loadMGSFile.type = "file";
    loadMGSFile.style.display = "none";
    loadMGSFile.accept = ".mgs,.mgp";

    let loadZipFile = document.createElement('input');

    loadZipFile.id = "loadZipFile";
    loadZipFile.type = "file";
    loadZipFile.style.display = "none";
    loadZipFile.accept = ".zip";

    let loadMGPFile = document.createElement('input');

    loadMGPFile.id = "loadMGPFile";
    loadMGPFile.type = "file";
    loadMGPFile.style.display = "none";
    loadMGPFile.accept = ".mgp";



    let saveMGPFileAs = document.createElement('button');

    saveMGPFileAs.id = "saveMGPAsInputElement";
    saveMGPFileAs.style.display = "none";

    let saveMGSFileButton = document.createElement('button');

    saveMGSFileButton.id = "saveFileInputElement";
    saveMGSFileButton.style.display = "none";

    let saveSelectionButton = document.createElement('button');

    saveSelectionButton.id = "saveSelectionInputElement";
    saveSelectionButton.style.display = "none";

    function parseArchive(importedArchive) {
        //console.log(importedArchive[0].relativePath.split("/")[0]);

        let newDataset = { name: importedArchive[0].relativePath.split("/")[0], data: [], plots_uuid: 0, links_uuid: 0, labels_uuid: 0, pathways_uuid: 0, visible: true };


        let mainArray = [];

        let x = 0;
        let y = 0;
        let z = 0;

        const xRes = 100;

        let isTsv = false;

        for (var i = 0; i < importedArchive.length; i++) {


            if (importedArchive[i].content !== "") {
                let pathwayArray = importedArchive[i].relativePath.split("/");

                //console.log(pathwayArray);

                let filename = pathwayArray[pathwayArray.length - 1];

                if (filename.toLowerCase().endsWith(".tsv")) {

                    isTsv = true;

                    //filename.startsWith("SRR")

                    let pathwayContentArray = importedArchive[i].content.split("\n");

                    pathwayContentArray.shift();

                    pathwayContentArray = pathwayContentArray.filter(n => n);

                    for (let j = 0; j < pathwayContentArray.length; j++) {

                        pathwayContentArray[j] = pathwayContentArray[j].replaceAll('"', '');
                        let line = pathwayContentArray[j].split("\t");


                        if (line[1] !== undefined && pathwayContentArray[j] !== "") {
                            //console.log(line);
                            mainArray.push([line[10], line[7], line[2], x, y, z]);

                        }

                    }

                    //console.log("loaded :", mainArray);



                }


                else if (filename.toLowerCase().endsWith(".csv")) {
                    let pathwayName = pathwayArray[pathwayArray.length - 1].replace('.csv', '');
                    pathwayName = pathwayName.replace('.CSV', '');

                    //importedArchive[i].content

                    let pathwayContentArray = importedArchive[i].content.split("\n");

                    pathwayContentArray.shift();

                    pathwayContentArray = pathwayContentArray.filter(n => n);

                    //console.log(pathwayContentArray);

                    for (let j = 0; j < pathwayContentArray.length; j++) {
                        pathwayContentArray[j] = pathwayContentArray[j].replaceAll('"', '');
                        let line = pathwayContentArray[j].split(";");

                        if (line[1] !== undefined && pathwayContentArray[j] !== "") {
                            //console.log(line[1]);
                            if (line[1].substr(0, 1) === "R") {
                                let pr = line[1].split(")");
                                if (pr.length > 2)
                                    console.log("error: cannot import this element => " + pathwayContentArray[j]);

                                let par = line[1].split("(");
                                par[par.length - 1] = par[par.length - 1].replaceAll(")", "");



                                if (par[0].includes("|") && par[1].includes("|")) {
                                    //console.log(line[1]);

                                    const pipesLeft = par[0].split("|");
                                    const pipesRight = par[1].split("|");

                                    for (let k = 0; k < pipesLeft.length; k++) {

                                        for (let l = 0; l < pipesRight.length; l++) {

                                            const final = pipesLeft[k] + "(" + pipesRight[l] + ")";

                                            //console.log(final);

                                            mainArray.push([pathwayName, line[0], final, x, y, z]);

                                        }

                                    }

                                }

                                else if (par[0].includes("|")) {

                                    const pipes = par[0].split("|");

                                    for (let k = 0; k < pipes.length; k++) {

                                        const final = pipes[k] + "(" + par[1] + ")";

                                        mainArray.push([pathwayName, line[0], final, x, y, z]);

                                    }

                                }

                                else if (par[1].includes("|")) {

                                    const pipes = par[1].split("|");

                                    for (let k = 0; k < pipes.length; k++) {

                                        const final = par[0] + "(" + pipes[k] + ")";

                                        mainArray.push([pathwayName, line[0], final, x, y, z]);

                                    }

                                }

                                else {
                                    mainArray.push([pathwayName, line[0], line[1], x, y, z]);
                                }




                            }


                        }
                        else {
                            console.log("error: cannot import this element => " + pathwayName);
                            console.log(pathwayContentArray);

                        }

                    }


                }



            }


        }


        function cmp(a, b) {
            // Compare the third elements (index 2) of the arrays
            if (a[2] < b[2]) {
                return -1;
            }
            if (a[2] > b[2]) {
                return 1;
            }
            return 0;
        }

        mainArray.sort(cmp);

        //console.log("first sorted :", mainArray)

        let lastReact = "";

        for (let i = 0; i < mainArray.length; i++) {
            if (lastReact !== mainArray[i][1] + "_" + mainArray[i][2]) {

                if (lastReact === "") { lastReact = mainArray[i][1] + "_" + mainArray[i][2]; }

                else if (x > xRes) {
                    x = 0;
                    z += 1;
                    lastReact = mainArray[i][1] + "_" + mainArray[i][2];
                }

                else {
                    x += 1;
                    lastReact = mainArray[i][1] + "_" + mainArray[i][2];
                }



            }

            mainArray[i][3] = x;
            mainArray[i][5] = z;

        }


        function cmp2(a, b) {
            // Compare the third elements (index 2) of the arrays
            if (a[0] < b[0]) {
                return -1;
            }
            if (a[0] > b[0]) {
                return 1;
            }
            return 0;
        }

        mainArray.sort(cmp2);


        let lastPathway = "";

        for (let i = 0; i < mainArray.length; i++) {
            if (lastPathway !== mainArray[i][0]) {


                if (lastPathway !== "")
                    y++;

                lastPathway = mainArray[i][0];


            }


            mainArray[i][4] = y;

        }

        //console.log("final: ", mainArray);

        newDataset.data = mainArray;

        //console.log("newDataset: ", newDataset);

        return newDataset;


    }

    saveMGPFileAs.addEventListener('click', async () => {

        // 1) modern FileSystem API branch
        if (window.showSaveFilePicker) {
            const options = {
                types: [{
                    description: 'MetaCube project Files',
                    accept: { 'application/mgp': ['.mgp'] }
                }],
                suggestedName: 'NewProject.mgp'
            };

            try {
                const fileHandle = await window.showSaveFilePicker(options);
                const writable = await fileHandle.createWritable();
                // extract base name without extension
                let baseName = fileHandle.name.replace(/\.mgp$/i, '') || 'NewProject';
                const jsonPayload = projectPayload(baseName);
                const zip = new JSZip();

                zip.file(`${baseName}.json`, jsonPayload);
                const blob = await zip.generateAsync({
                    type: 'blob',
                    compression: 'DEFLATE',
                    compressionOptions: { level: 9 }
                });

                await writable.write(blob);
                await writable.close();

            } catch (err) {
                if (err.name !== 'AbortError') {
                    console.error('Save failed:', err);
                }
            }

            // 2) fallback for Firefox / old browsers
        } else {
            const baseName = prompt('Enter file name:', 'NewProject');
            if (!baseName) return;

            const jsonPayload = projectPayload(baseName);

            console.log("jsonPayload", jsonPayload);

            const zip = new JSZip();

            zip.file(`${baseName}.json`, jsonPayload);
            zip.generateAsync({
                type: 'blob',
                compression: 'DEFLATE',
                compressionOptions: { level: 9 }
            }).then((blob) => {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.download = `${baseName}.mgp`;
                link.click();
            });
        }
    });


    saveMGSFileButton.addEventListener('click', async () => {

        function buildSamplePayload(name) {
            const uuid = bioModels.generateUUID();
            const date = new Date().toUTCString();
            const payload = {
                id: `${uuid}_${name}`,
                date: date,
                sample: MC.data.currentSample
            };
            return JSON.stringify(payload);
        }

        if (window.showSaveFilePicker) {
            // Using File System Access API for supported browsers
            const options = {
                types: [{
                    description: 'MetaGenomic Sampler Files',
                    accept: { 'application/mgs': ['.mgs', '.mgp'] }
                }],
                suggestedName: 'NewSample.mgs'
            };

            try {
                const fileHandle = await window.showSaveFilePicker(options);
                const writable = await fileHandle.createWritable();
                // extract base name without extension
                let baseName = fileHandle.name.replace(/\.mgs$/i, '') || 'NewSample';
                const jsonPayload = JSON.stringify(MC.data.currentSample.children[0].children[0]);
                const zip = new JSZip();

                zip.file(`${baseName}.json`, jsonPayload);
                const blob = await zip.generateAsync({
                    type: 'blob',
                    compression: 'DEFLATE',
                    compressionOptions: { level: 9 }
                });

                await writable.write(blob);
                await writable.close();

            } catch (err) {
                if (err.name !== 'AbortError') {
                    console.error('Save failed:', err);
                }
            }
        }
        else {
            const baseName = prompt('Enter file name:', 'NewSample');
            if (!baseName) return;

            const jsonPayload = buildSamplePayload(baseName);
            const zip = new JSZip();

            zip.file(`${baseName}.json`, jsonPayload);
            zip.generateAsync({
                type: 'blob',
                compression: 'DEFLATE',
                compressionOptions: { level: 9 }
            }).then((blob) => {
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.download = `${baseName}.mgs`;
                link.click();
            });

        }
    });



    saveSelectionButton.addEventListener('click', async () => {

        let selectionDataset = {};


        selectionDataset.name = datasets[0].name;

        selectionDataset.data = [];

        for (let i = 0; i < selectedReactions.length; i++) {

            for (let j = 0; j < links[selectedReactions[i]].length; j++) {
                if (!selectionDataset.data.includes(datasets[0].data[links[selectedReactions[i]][j]]))
                    selectionDataset.data.push(datasets[0].data[links[selectedReactions[i]][j]]);
            }


        }

        selectionDataset.data = selectionDataset.data.sort((a, b) => a[4] - b[4]);


        if (window.showSaveFilePicker) {
            // Using File System Access API for supported browsers
            const options = {
                types: [{
                    description: 'MetaGenomic Sampler Files',
                    accept: { 'application/mgs': ['.mgs', '.mgp'] }
                }],
                suggestedName: 'NewSample.mgs'
            };

            try {
                const fileHandle = await window.showSaveFilePicker(options);
                const writableStream = await fileHandle.createWritable();


                const dateTime = Date.now();

                const today = new Date(dateTime);

                let sampleObject =
                {
                    id: sha3_512(fileName + dateTime.toString()),

                    date: today.toUTCString(),

                    datasets: [selectionDataset]

                };

                const sampleObjectJSON = JSON.stringify(sampleObject);

                const zip = new JSZip();
                zip.file(fileName + ".json", sampleObjectJSON);

                const sampleObjectZipped = await zip.generateAsync(
                    {
                        type: "blob",
                        compression: "DEFLATE",
                        compressionOptions: { level: 9 }
                    });


                await writableStream.write(sampleObjectZipped);
                await writableStream.close();


            } catch (error) {
                if (error.name !== 'AbortError') {
                    console.error('Save file error:', error);
                }
            }
        }
        else {
            const fileName = prompt('Enter file name:', 'NewSample');
            if (fileName) {

                const dateTime = Date.now();

                const today = new Date(dateTime);

                let sampleObject =
                {
                    id: sha3_512(fileName + dateTime.toString()),

                    date: today.toUTCString(),

                    datasets: [selectionDataset]

                };

                const sampleObjectJSON = JSON.stringify(sampleObject);

                const zip = new JSZip();
                zip.file(fileName + ".json", sampleObjectJSON);

                const sampleObjectZipped = await zip.generateAsync(
                    {
                        type: "blob",
                        compression: "DEFLATE",
                        compressionOptions: { level: 9 }
                    });

                const blob = new Blob([sampleObjectZipped], { type: 'application/mgs' });
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.download = fileName + ".mgs";
                link.click();
            }

        }
    });




    loadZipFile.addEventListener('change', function (event) {

        const file = event.target.files[0];
        //console.log("file",file);
        if (file) {

            const reader = new FileReader();
            reader.onload = function (e) {
                const arrayBuffer = e.target.result;
                JSZip.loadAsync(arrayBuffer).then(function (zip) {
                    // Array to store promises for asynchronous operations
                    const promises = [];
                    zip.forEach(function (relativePath, zipEntry) {
                        // Push each async operation's promise to the array
                        promises.push(zipEntry.async("string").then(function (content) {
                            // Return object containing relativePath, zipEntry, and content
                            return { relativePath: relativePath, zipEntry: zipEntry, content: content };
                        }));
                    });

                    // Wait for all promises to resolve
                    Promise.all(promises).then(function (importedArchive) {
                        // 1. Collect all distinct two‑level prefixes:
                        // 1. Build only the “real” two‑level prefixes:
                        const usablePrefixes = Array.from(new Set(
                            importedArchive.map(item => {
                                const parts = item.relativePath.split('/');
                                return parts.length >= 2
                                    ? parts.slice(0, 2).join('/') + '/'
                                    : '';
                            })
                        )).filter(p => {
                            const parts = p.split('/');
                            return parts[1] !== '';      // drop any “Foo//” or empty entries
                        });

                        function handleArchive(archive) {
                            console.log("importedArchive", archive);

                            const parsed = parseArchive(archive);
                            const sample = new bioModels.Sample(file.name, file);
                            sample.addSample(parsed);

                            MC.data.currentProject.addSample(sample);
                            MC.data.currentSample.addSample(sample);

                            MC.ui.booleans = false;

                            const tree = $("#sceneGraphTree").fancytree("getTree");
                            const root = tree.getRootNode();

                            for (let i = 0; i < sample.children.length; i++) {
                                const childType = UI.LEVEL_TO_TYPE[10];
                                const name = `${sample.children[i].name} (${childType})`;
                                const node = root.children[0];
                                node.addNode({
                                    title: name,
                                    key: sample.key,
                                    folder: true,
                                    expanded: true,
                                    type: childType,
                                    children: [],
                                    icon: false
                                });
                            }

                            updateRender.buildGeometry();
                            _registerMetaDAGDataset(name || 'MetaDAG Import');
                        }

                        // 2. Branch on how many true data‑folders we found:
                        if (usablePrefixes.length > 1) {
                            // multiple choices → show dialog
                            const sel = document.createElement('select');
                            sel.id = 'folderSelect';
                            usablePrefixes.forEach(p => {
                                const o = document.createElement('option');
                                o.value = p; o.textContent = p;
                                sel.appendChild(o);
                            });
                            const _cnt = document.createElement('div');
                            const _msg = document.createElement('p');
                            _msg.textContent = 'Multiple data folders detected. Please select which one to keep:';
                            _cnt.append(_msg, sel);

                            _mcModal('Select data folder', _cnt, {
                                OK: (close) => {
                                    const filtered = importedArchive.filter(item =>
                                        item.relativePath.startsWith(sel.value)
                                    );
                                    close();
                                    handleArchive(filtered);
                                },
                                Cancel: (close) => { close(); handleArchive(importedArchive); }
                            });

                        } else if (usablePrefixes.length === 1) {
                            // exactly one real folder → auto‑filter and process
                            const choice = usablePrefixes[0];
                            const filtered = importedArchive.filter(item =>
                                item.relativePath.startsWith(choice)
                            );
                            handleArchive(filtered);

                        } else {
                            // no two‑level folders at all → just process everything
                            handleArchive(importedArchive);
                        }



                    }).catch(function (error) {
                        console.error('Error processing zip entries:', error);
                    });

                }).catch(function (error) {
                    console.error('Error loading zip file:', error);
                });
            };
            reader.readAsArrayBuffer(file);
        }
    });
    /*
        loadMGSFile.addEventListener('change', async (event) => {
            const file = event.target.files[0];
            if (!file) return;
    
            try {
                // 1) Read file as ArrayBuffer
                const arrayBuffer = await file.arrayBuffer();
    
                // 2) Unzip
                const zip = await JSZip.loadAsync(arrayBuffer);
    
                // 3) Read all entries
                const entries = await Promise.all(
                    Object.keys(zip.files).map(path =>
                        zip.files[path].async("string")
                            .then(content => ({ path, content }))
                    )
                );
    
                // 4) Find the .json payload
                const jsonEntry = entries.find(e => e.path.toLowerCase().endsWith(".json"));
                if (!jsonEntry) {
                    throw new Error("No .json file found in the archive");
                }
    
                // 5) Parse envelope { id, date, sample }
                const envelope = JSON.parse(jsonEntry.content);
    
                console.log("envelope", envelope);
    
                // 6) Rehydrate into a real MCSample instance
                //    (make sure you’ve added static fromJSON on MCSample)
                MC.data.currentSample = bioModels.Sample.fromJSON(envelope);
    
                // 7) Attach this sample to your current project
                //    (assumes you have a method like addSample on MCProject)
                MC.data.currentProject.addSample(MC.data.currentSample);
    
                // 8) Update your FancyTree UI
                const tree = $("#sceneGraphTree").fancytree("getTree");
    
                const root = tree.getRootNode();
    
    
                //console.log("MC.data.currentSample", MC.data.currentSample);
    
                // 9) For each child in your sample, render & add to the tree
                MC.data.currentSample.children.forEach(child => {
    
                    // Push into your 3D view, etc.
                    updateRender.buildGeometry();
    
                    //console.log("child", child);
    
                    // And add a node under the sample
                    const sampleNode = root.children[0].addNode({
                        title: child.children[0].name,
                        folder: true,
                        expanded: true,
                        type: UI.LEVEL_TO_TYPE[10],
                        children: [],
                        icon: false
                    });
                });
    
            } catch (err) {
                console.error("Error loading .mgs file:", err);
            }
        });
    
    */


    loadMGPFile.addEventListener('change', function (event) {
        const file = event.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async function (e) {
            try {
                await openProjectFile(e.target.result, 'MetaDAG Project');
            } catch (err) {
                console.error("Error loading project:", err);
            }
        };

        reader.readAsArrayBuffer(file);
    });


    newMCProject.addEventListener('click', async () => {
        _resetVennState();
        MC.data.currentProject.reset();
        updateRender.clearAll();
        const tree = $("#sceneGraphTree").fancytree("getTree");
        const root = tree.getRootNode();
        root.removeChildren();
        const rootNode = {
            title: `scene graph [new project]`,
            key: "mcproject",
            folder: true,
            expanded: true,
            children: [],
            type: "sceneRoot",
            icon: false
        };
        tree.reload([rootNode]);
        // No sample left: their sampling sites leave the map
        followSamples(MC.data.currentProject);
    });


    // Store action handlers (menu UI created in createMenuBar)
    fileGUIParameters = {
        newMCProject: () => newMCProject.click(),
        loadMGPFile: () => loadMGPFile.click(),
        saveMGPFileAs: () => saveMGPFileAs.click(),
        importCompressed: () => loadZipFile.click(),
        exportCompressed: () => document.getElementById('loadFileInputElement')?.click()
    };
}

// ── MetaCube's own Outliner nodes (MetaCube > Create, mc-outline.js) ─────────

// The nodes shown open after a change: the path to the node made or moved
let _outlineOpen = new Set();

/**
 * A name asked in MetaCube's dialog, the given one offered and selected
 * @param {string} title
 * @param {string} offered
 * @param {(name: string) => void} done - With the name, on OK or Enter
 */
function _askName(title, offered, done) {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = offered;
    input.style.width = '100%';
    const label = document.createElement('label');
    label.textContent = 'Name';
    label.style.display = 'block';
    label.style.marginBottom = '6px';
    const body = document.createElement('div');
    body.append(label, input);
    _mcModal(title, body, {
        OK: (close) => {
            const name = input.value.trim();
            if (!name) return input.focus();
            close();
            done(name);
        },
        Cancel: (close) => close(),
    });
    input.focus();
    input.select();
}

/** Where the Outliner's selected row puts a new node: inside a MetaCube node or an organism, else at the top */
function _outlinerTarget() {
    const d = window.APP?.outlinerPanel?.fancytree?.getActiveNode?.()?.data;
    return _outlinePlace(d) || { top: true };
}

/**
 * A row of the Outliner as a place of the outline (mc-outline.js), or null where nothing goes: a pathway or
 * reaction read from a sample's data, another dataset's row
 */
function _outlinePlace(d) {
    if (!d || !MC.data._metadagDatasetId || d.datasetId !== MC.data._metadagDatasetId) return null;
    if (d.mcNode) return { node: d.metadagKey };
    if (d.metadagType === 'sample') return { sample: d.metadagKey };
    if (!d.metadagKey) return { top: true }; // the project's own row
    return null;
}

/**
 * The project's row shows the outline again (made when the project has none), the node changed selected in it
 * and the path to it open
 * @param {string|null} id - The node made, moved or renamed; null: one removed
 */
function _outlineChanged(id) {
    const project = MC.data.currentProject;
    _outlineOpen = new Set(id ? outline.pathTo(project, id) : []);
    const row = MC.data._metadagDatasetId && projectManager.getDataset(MC.data._metadagDatasetId);
    if (row) row.metadagMetadata = { hierarchy: _metaDAGHierarchy(project) };
    else _registerMetaDAGDataset(project.title);
    const panel = window.APP?.outlinerPanel;
    panel?.refresh();
    // Selected once a new row's own selection is through (plugin.js selects a row MetaCube adds, in a microtask)
    if (id) {
        setTimeout(() => {
            panel?.fancytree?.getNodeByKey(`${MC.data._metadagDatasetId}_md_${id}`)?.setActive(true, { noEvents: true });
        });
    }
}

/** MetaCube > Create > a blank node of a kind, its name asked: inside the selected node when its kind may stand there */
function _createBlank(kind) {
    const project = MC.data.currentProject;
    const target = _outlinerTarget();
    _askName(`New ${outline.KINDS[kind].label}`, outline.nextName(project, kind), (name) => {
        const node = outline.makeNode(kind, name);
        outline.addNode(project, node, target);
        _outlineChanged(node.id);
    });
}

/**
 * Where an Outliner row of a MetaCube node may drop on another row (registration outliner.dropModes)
 * @returns {string[]|false}
 */
export function outlineDropModes(id, targetData) {
    const place = _outlinePlace(targetData);
    const modes = place ? outline.dropModes(MC.data.currentProject, id, place) : [];
    return modes.length ? modes : false;
}

/** A MetaCube node dropped on a row (registration outliner.drop) */
export function outlineDrop(id, targetData, mode) {
    const place = _outlinePlace(targetData);
    if (place && outline.moveNode(MC.data.currentProject, id, place, mode)) _outlineChanged(id);
}

/** A MetaCube node's right-click items: rename it, delete it with what it holds (registration outliner.menu) */
export function outlineMenu(id) {
    const project = MC.data.currentProject;
    const at = outline.locate(project, id);
    if (!at) return [];
    return [
        {
            label: 'Rename…',
            action: () =>
                _askName(`Rename ${outline.KINDS[at.node.type]?.label || 'node'}`, at.node.name, (name) => {
                    if (outline.renameNode(project, id, name)) _outlineChanged(id);
                }),
        },
        {
            label: 'Delete',
            icon: '×',
            action: () => {
                if (outline.removeNode(project, id)) _outlineChanged(null);
            },
        },
    ];
}

// Create menu action handlers (menu UI created in createMenuBar)
const _createActions = {
    // Blank nodes in the Outliner, nested in the biological order (mc-outline.js); an organism: its window
    metagenome: () => _createBlank('metagenome'),
    organism: () => {
        // A project without reactions: its MetaDAG window waits for an organism bringing some
        if (!projectHasReactions()) {
            RenderPanelManager.get('metadag')?.hide();
            window.APP?.dockManager?.recalculateLayout();
        }
        openOrganismPanel(window.APP, { add: addOrganism });
    },
    metabolism: () => _createBlank('metabolism'),
    pathway: () => _createBlank('pathway'),
    reaction: () => _createBlank('reaction'),
    enzyme: () => _createBlank('enzyme'),
    enzymeSubType: () => _createBlank('enzyme-sub'),
};
let guard = false;
// 6) when A changes
function onA(val) {

    if (guard) return;

    updateRender.rebuildGeometry();

    // If boolean mode is active, refresh the tree to reflect the new result
    if (MC.ui.booleans && (typeof MC.ui.booleans.booleans === 'boolean') && MC.ui.booleans.booleans) {
        if (typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
            MC.functions.ensureSceneGraphMatchesBooleanMode();
        }
    }

    // collision?
    const bVal = MC.ui.ctrlB.selectEl.value;
    if (val === bVal) {
        guard = true;
        // grab A's full option list:
        const opts = Array.from(MC.ui.ctrlA.selectEl.options).map(o => o.value);
        // pick the first that isn't val
        const other = opts.find(v => v !== val) || '';
        // update B
        MC.ui.ctrlB.selectEl.value = other;



        updateRender.rebuildGeometry();
        guard = false;
    }
}

// B’s handler
function onB(val) {

    if (guard) return;

    updateRender.rebuildGeometry();

    // If boolean mode is active, refresh the tree to reflect the new result
    if (MC.ui.booleans && (typeof MC.ui.booleans.booleans === 'boolean') && MC.ui.booleans.booleans) {
        if (typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
            MC.functions.ensureSceneGraphMatchesBooleanMode();
        }
    }

    const aVal = MC.ui.ctrlA.selectEl.value;
    if (val === aVal) {
        guard = true;
        const opts = Array.from(MC.ui.ctrlB.selectEl.options).map(o => o.value);
        const other = opts.find(v => v !== val) || '';
        MC.ui.ctrlA.selectEl.value = other;



        updateRender.rebuildGeometry();
        guard = false;
    }
}

// ────────────────────────────────────────────────────────────────────────────────
// MetaCube's one .mgp reader: Project > Load project…, the Examples menu and the
// .mgp a PRISM project file carries
// ────────────────────────────────────────────────────────────────────────────────
/**
 * Open a .mgp (its bytes) as MetaCube's project.
 * @param {ArrayBuffer|Uint8Array} bytes
 * @param {string} label - The row's name when the project has no title
 * @param {Object} [restored] - A PRISM project file's saved row, which MetaCube
 *   takes as its own instead of adding one
 * @returns {Promise<boolean>} true once the project is open
 */
export async function openProjectFile(bytes, label, restored = null) {
    const zip = await JSZip.loadAsync(bytes);

    // 1) Read all entries into {relativePath, content} promises
    const entryPromises = [];
    zip.forEach((relativePath, zipEntry) => {
        entryPromises.push(
            zipEntry.async("string")
                .then(content => ({ relativePath, content }))
        );
    });
    const entries = await Promise.all(entryPromises);

    // 2) Locate the JSON payload (your project envelope)
    const jsonEntry = entries.find(ent =>
        ent.relativePath.toLowerCase().endsWith(".json")
    );
    if (!jsonEntry) {
        throw new Error("No .json entry found in the archive");
    }

    // 3) Parse envelope and rehydrate
    _openProject(JSON.parse(jsonEntry.content), label, restored);
    return true;
}

/** A .mgp's envelope ({id, date, project, selection, ui}) open as the project */
function _openProject(envelope, label, restored) {
    _resetVennState();
    let __savedBoolean = null;
    // envelope has shape { id, date, project }
    MC.data.currentProject = bioModels.MCProject.fromJSON(envelope.project);
    entityRegistry.populateFromProject(MC.data.currentProject);

    // 4) Rebuild your FancyTree UI
    const tree = $("#sceneGraphTree").fancytree("getTree");
    const root = tree.getRootNode();
    root.removeChildren();

    const rootNode = {
        title: `scene graph [${MC.data.currentProject.title}]`,
        key: "mcproject",
        folder: true,
        expanded: true,
        children: [],
        type: "sceneRoot",
        icon: false
    };
    tree.reload([rootNode]);

    // 5) Populate children exactly as before, but from the rehydrated instance

    //console.log("MC.data.currentProject", MC.data.currentProject);


    let datasetsOptions = [];
    MC.data.currentProject.children.forEach(child => {
        datasetsOptions.push([child.id, child.children[0].name]);
    });
    let optionsMarkup = '';
    datasetsOptions.forEach(option => {
        optionsMarkup += `<option value="${option[0]}">${option[1]}</option>`;
    });

    // 2) Replace operand A’s <select>
    MC.ui.operand_A.innerHTML = optionsMarkup;
    // 3) Replace operand B’s <select>
    MC.ui.operand_B.innerHTML = optionsMarkup;

    // ----- RESTORE UI / JQUERY STATE (safe order: set params → restore booleans/op/operands → cosmetic updates) -----
    const savedUI = envelope && envelope.ui ? envelope.ui : null;
    const savedSettings = savedUI && savedUI.settings ? savedUI.settings : null;
    const savedJQ = savedUI && savedUI.jquery ? savedUI.jquery : null;

    // (A) Copy settings into settingsGUIParameters ONLY (no geometry-dependent calls yet)
    if (savedSettings) {
        Object.assign(settingsGUIParameters, savedSettings);
        // Reflect saved values in the lil-gui without firing onChange handlers
        if (MC.ui._settingsCtrls) {
            const ctrls = MC.ui._settingsCtrls;
            for (const k in ctrls) {
                const c = ctrls[k];
                if (c && typeof c.updateDisplay === 'function') c.updateDisplay();
            }
        }

    }

    // Values present in the current operand <select>s
    const allValues = Array.from(MC.ui.operand_A.options).map(o => o.value);
    const pickFirst = () => allValues[0] || "";

    // (B) Restore boolean enable and operator BEFORE operands/operator cause rebuilds
    if (savedJQ) {

        // boolean enabler (DEFERRED)
        if (typeof savedJQ.booleans === 'boolean' && MC.ui.booleans) {
            // 1) Remember the intended state
            __savedBoolean = savedJQ.booleans;

            // 2) Force it OFF during load so intermediate rebuilds don't run boolean path
            MC.ui.booleans.booleans = false;

            // Keep operand rows visually consistent while loading
            if (typeof MC.ui.updateOperandsEnabled === 'function') {
                MC.ui.updateOperandsEnabled(false);
            }

            // Make the lil-gui reflect the temporary OFF state
            if (MC.ui.booleansCtrl && typeof MC.ui.booleansCtrl.updateDisplay === 'function') {
                MC.ui.booleansCtrl.updateDisplay();
            }
        }


        // Mirror restored value into the lil-gui checkbox WITHOUT firing onChange:
        if (MC.ui.booleansCtrl && typeof MC.ui.booleansCtrl.updateDisplay === 'function') {
            MC.ui.booleansCtrl.updateDisplay();
        }


        // operator
        if (savedJQ.operator && MC.ui.booleanOperator && MC.ui.booleanOperator.selectEl) {
            MC.ui.booleanOperator.selectEl.value = savedJQ.operator;

        }

        // operands via canonical handlers (these call rebuildGeometry() themselves)
        const savedA = (savedJQ.operand_A && allValues.includes(savedJQ.operand_A)) ? savedJQ.operand_A : pickFirst();
        const savedB =
            (savedJQ.operand_B && allValues.includes(savedJQ.operand_B) && savedJQ.operand_B !== savedA)
                ? savedJQ.operand_B
                : (allValues.find(v => v !== savedA) || savedA);

        onA(savedA); // rebuildGeometry() happens inside
        onB(savedB); // ditto

        // sort dropdowns (set both value and UI)
        if (savedJQ.sortReactionsBy) {
            MC.settings.sortReactionsBy = savedJQ.sortReactionsBy;
            const rxRow = Array.from(document.querySelectorAll('.controller')).find(r =>
                r.querySelector('.name') && r.querySelector('.name').textContent.trim() === 'reactions by'
            );
            const rxSel = rxRow ? rxRow.querySelector('select') : null;
            if (rxSel) {
                rxSel.value = savedJQ.sortReactionsBy;

            }
        }
        if (savedJQ.sortPathwaysBy) {
            MC.settings.sortPathwaysBy = savedJQ.sortPathwaysBy;
            const pwRow = Array.from(document.querySelectorAll('.controller')).find(r =>
                r.querySelector('.name') && r.querySelector('.name').textContent.trim() === 'pathways by'
            );
            const pwSel = pwRow ? pwRow.querySelector('select') : null;
            if (pwSel) {
                pwSel.value = savedJQ.sortPathwaysBy;

            }
        }

    } else {
        // Backward-compat fallback (no UI state): your former default A/B init
        const a0 = pickFirst();
        onA(a0);
        const b0 = allValues.find(v => v !== a0) || a0;
        onB(b0);
    }

    // (C) Now that geometry exists (onA/onB rebuilt), apply cosmetic updates from settings
    //    (avoid updateReactionsScale() here; it touches pathwaysTransforms early)
    if (savedSettings) {
        if (typeof updateRender.updateReactionsOpacity === 'function')
            updateRender.updateReactionsOpacity(settingsGUIParameters.reactions_opacity);
        if (typeof updateRender.updateLinksOpacity === 'function')
            updateRender.updateLinksOpacity(settingsGUIParameters.links_opacity);
        if (typeof updateRender.updatePathwaysOpacity === 'function')
            updateRender.updatePathwaysOpacity(settingsGUIParameters.pathways_opacity);
        if (typeof updateRender.updateGridOpacity === 'function')
            updateRender.updateGridOpacity(settingsGUIParameters.grid_opacity);

        if (typeof settingsGUIParameters.display_all_reactions_labels === 'boolean') {
            MC.animation.MC_LABELS_OFF = !settingsGUIParameters.display_all_reactions_labels;
            if (typeof updateRender.refreshLabels === 'function') {
                updateRender.refreshLabels();
            }
        }
    }

    // Final pass: re-assert grid scale (now safe even if called earlier)
    if (typeof updateRender.updateReactionsScale === 'function') {
        updateRender.updateReactionsScale();
    }



    // ----- END RESTORE -----



    //console.log("MC.ui.booleanOperator",MC.ui.booleanOperator);

    MC.data.currentProject.children.forEach(parent => {

        parent.children.forEach(child => {

            const sample = new bioModels.Sample(child.name, "");

            sample.title = `${child.name} (${sample.type})`;

            sample.key = child.key || `${parent.key}|${child.name}`;

            //console.log("parent", parent);

            // Add node under the “mcproject” root
            const node = tree.getNodeByKey("mcproject");
            node.addChildren([sample]);

        });

    });


    updateRender.buildGeometry();
    updateRender.rebuildGeometry();

    // Register MetaDAG data as PRISM Dataset
    _registerMetaDAGDataset(MC.data.currentProject?.title || label, restored);

    // Restore persisted selection state (if present)
    if (typeof envelope !== 'undefined' && Array.isArray(envelope.selection)) {
        // Reset existing selection data structures
        MC.selection.selection = [];
        if (MC.selection._selectionIndex) {
            MC.selection._selectionIndex.clear();
        } else {
            MC.selection._selectionIndex = new Map();
        }
        if (MC.selection._selectionExclusions) {
            MC.selection._selectionExclusions.clear();
        }
        // Re‑apply each saved selection entry
        const treeRef = $("#sceneGraphTree").fancytree("getTree");
        envelope.selection.forEach(entry => {
            if (!treeRef) return;
            // Object‑based entries (preferred format)
            if (entry && typeof entry === 'object') {
                const { type, pathwayUUID, reactionId } = entry;
                if (type === 'pathway' && pathwayUUID) {
                    const ftNode = treeRef.getNodeByKey(pathwayUUID);
                    if (ftNode) ftNode.setSelected(true);
                } else if (type === 'reaction' && reactionId) {
                    const nodes = treeRef.findAll(reactionId);
                    nodes.forEach(n => n.setSelected(true));
                }
            }
            // String‑based entries (for backward compatibility)
            else if (typeof entry === 'string') {
                const str = entry;
                if (str.startsWith('pathway|')) {
                    const parts = str.split('|');
                    const uuid = parts[1];
                    if (uuid) {
                        const ftNode = treeRef.getNodeByKey(uuid);
                        if (ftNode) ftNode.setSelected(true);
                    }
                } else if (str.startsWith('reaction|')) {
                    // Format: reaction|<pathwayUUID>|<reactionId>
                    const parts = str.split('|');
                    const reactionId = parts[2];
                    if (reactionId) {
                        const nodes = treeRef.findAll(reactionId);
                        nodes.forEach(n => n.setSelected(true));
                    }
                } else if (str.includes('|')) {
                    // Composite key: <pathwayUUID>|<sampleKey>|<reactionId>
                    const parts = str.split('|');
                    const reactionId = parts[parts.length - 1];
                    if (reactionId) {
                        const nodes = treeRef.findAll(reactionId);
                        nodes.forEach(n => n.setSelected(true));
                    }
                } else {
                    // Plain pathway UUID
                    const ftNode = treeRef.getNodeByKey(str);
                    if (ftNode) ftNode.setSelected(true);
                }
            }
        });
    }

    // === APPLY DEFERRED BOOLEAN (B) ===
    // Only after: tree root reloaded, children added, geometry built/rebuilt,
    // and selection states restored.
    if (__savedBoolean === true) {
        // Flip the checkbox ON visually
        if (MC.ui.booleans) {
            MC.ui.booleans.booleans = true;
        }
        if (typeof MC.ui.updateOperandsEnabled === 'function') {
            MC.ui.updateOperandsEnabled(true);
        }
        if (MC.ui.booleansCtrl && typeof MC.ui.booleansCtrl.updateDisplay === 'function') {
            MC.ui.booleansCtrl.updateDisplay();
        }

        // Now the scene is fully populated; recompute boolean result safely
        if (typeof updateRender?.rebuildGeometry === 'function') {
            updateRender.rebuildGeometry();
        }
    }

    // === BOOLEAN TREE SYNC ON LOAD ===
    // If boolean mode is currently enabled, switch the fancytree to the single "AUB" sample view.
    // If disabled, ensure we’re back to the normal per-sample view.
    if (typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
        MC.functions.ensureSceneGraphMatchesBooleanMode();
    }

    // Venn / Multi-sample last: on, it shows its own tree view
    MC.functions._showVennSettings(savedUI?.venn);
}

// Example loader (items: index.js menuItems.examples; menu UI created in createMenuBar)
async function _loadExampleFromURL(url, label) {
    try {
        console.info("[Examples] Loading example:", label);

        // Fetch the remote .mgp file
        const resp = await fetch(dataUrl(url), { mode: "cors" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        await openProjectFile(await resp.arrayBuffer(), label);

        console.info("[Examples] Successfully loaded example");
    } catch (err) {
        console.error("[Examples] Error loading example:", err);
        alert("Failed to load the example project. See console for details.");
    }
}

/**
 * Register KEGG data as a PRISM Dataset via ProjectManager.
 * OutlinerPanel picks it up automatically via DATASET_ADDED event.
 */
/** Recursively build MetaDAG hierarchy for OutlinerPanel. */
function _buildMetaDAGSubtree(children) {
    if (!children || !children.length) return [];
    return children.map(c => ({
        id: c.key || c.id || c.name,
        name: c.name || c.title || c.id || '',
        type: c.type || 'item',
        visible: true,
        children: _buildMetaDAGSubtree(c.children),
    }));
}

/**
 * MetaCube's project as the Outliner's tree: each sample, then its own children (a MetaDAG
 * import's pathways → reactions), else its pathways and their reactions from its rows; MetaCube's
 * own nodes (MetaCube > Create, mc-outline.js) first under the organism they stand under, the
 * others after the samples
 */
function _metaDAGHierarchy(project) {
    const hierarchy = [];
    for (const parent of project?.children || []) {
        if (!parent.children) continue;
        for (const child of parent.children) {
            hierarchy.push({
                id: child.key || child.id || `${parent.key || parent.id}|${child.name}`,
                name: child.name || child.title || 'Sample',
                type: child.type || 'sample',
                visible: true,
                children: child.children?.length
                    ? _buildMetaDAGSubtree(child.children)
                    : _rowsSubtree(child.data, parent.key),
            });
        }
    }
    if (!project) return hierarchy;
    const { under, top } = outline.outlineItems(project, new Set(hierarchy.map((s) => s.id)), _outlineOpen);
    for (const sample of hierarchy) {
        const own = under.get(sample.id);
        if (own) sample.children = [...own, ...sample.children];
        if (_outlineOpen.has(sample.id)) sample.expanded = true;
    }
    return [...hierarchy, ...top];
}

/**
 * A sample's rows ([pathway, EC, reaction]) as its pathways (in the view's order) and their reactions,
 * keyed as the MetaDAG view's: a pathway's id, a reaction's pathway|sample|reaction
 * (sampleKey: the sample's group, as the view's cubes name it)
 */
function _rowsSubtree(rows, sampleKey) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const byPathway = new Map();
    for (const [pw, , rx] of rows) {
        if (!pw || !rx || pw.startsWith('unknown')) continue;
        if (!byPathway.has(pw)) byPathway.set(pw, new Set());
        byPathway.get(pw).add(rx);
    }
    const models = MC.data.pathwayModels || [];
    const order = new Map(models.map((m, i) => [m.name, i]));
    return [...byPathway]
        .sort(([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity))
        .map(([pw, reactions]) => {
            const id = models[order.get(pw)]?.id || pw;
            return {
                id,
                name: pw,
                type: 'pathway',
                visible: true,
                children: [...reactions].map((rx) => ({ id: `${id}|${sampleKey}|${rx}`, name: rx, type: 'reaction', visible: true, children: [] })),
            };
        });
}

/**
 * Register MetaDAG project data as a PRISM Dataset (METAGENOME DataSpec).
 * Exposes mcSettings + mcUpdateRender on APP so the bridge can reach them.
 * @param {string} projectTitle
 * @param {Object} [restored] - A PRISM project file's saved row: the project's
 *   row (same id) instead of a new one; PRISM adds it once the project is open
 */
function _registerMetaDAGDataset(projectTitle, restored = null) {
    // Remove previous MetaDAG dataset if reloading
    if (MC.data._metadagDatasetId) {
        if (MC.data._metadagDatasetId !== restored?.id) projectManager.removeDataset(MC.data._metadagDatasetId);
        MC.data._metadagDatasetId = null;
    }

    const dataset = restored ?? new Dataset({
        name: projectTitle || 'MetaDAG Project',
        dataSpec: DataSpec.METAGENOME,
        dataMetadata: { group: 'Metacube' },
    });
    dataset.metadagMetadata = { hierarchy: _metaDAGHierarchy(MC.data.currentProject) };

    if (!restored) projectManager.addDataset(dataset);
    MC.data._metadagDatasetId = dataset.id;

    // Expose settings + MC state + update functions for the PRISM bridge
    if (window.APP) {
        window.APP.mcSettings = settingsGUIParameters;
        window.APP.mcState = MC;
        window.APP.mcUpdateRender = {
            updateReactionsOpacity: updateRender.updateReactionsOpacity,
            updateLinksOpacity: updateRender.updateLinksOpacity,
            updatePathwaysOpacity: updateRender.updatePathwaysOpacity,
            updateGridOpacity: updateRender.updateGridOpacity,
            updateReactionsScale: updateRender.updateReactionsScale,
            rebuildGeometry: updateRender.rebuildGeometry,
        };
    }

    console.info(`[MetaDAG] Registered dataset: ${projectTitle}`);

    // Auto-overlay if a KEGG map is already loaded
    _computeOverlay();

    // The samples' species and their sampling sites on PRISM's map (a project file brings its own)
    followSamples(MC.data.currentProject, { restored: !!restored });
}

/**
 * Register a network (KEGG map, Reactome pathway, STRING proteins) as a PRISM
 * Dataset (KEGG_NETWORK DataSpec).
 * @param {Object} graph
 * @param {string} label
 * @param {{source: string, id: string|string[]}} network - Where it comes from:
 *   'kegg' and a map id, 'reactome' and a pathway id, 'string' and protein
 *   names; a PRISM project file keeps it and fetches the network again
 * @param {Object} [restored] - A PRISM project file's saved row (_registerMetaDAGDataset)
 */
function _registerKEGGDataset(graph, label, network, restored = null) {
    // Remove previous KEGG dataset if reloading
    if (MC.data._keggDatasetId) {
        if (MC.data._keggDatasetId !== restored?.id) projectManager.removeDataset(MC.data._keggDatasetId);
        MC.data._keggDatasetId = null;
    }

    // Group compounds: category → pathway → compounds[]
    const catMap = new Map();
    for (const [id, node] of graph.nodes) {
        const cat = node.category || 'Uncategorized';
        const pw = node.subPathway || 'unknown';
        if (!catMap.has(cat)) catMap.set(cat, new Map());
        const pwMap = catMap.get(cat);
        if (!pwMap.has(pw)) pwMap.set(pw, []);
        pwMap.get(pw).push(node);
    }

    // Pathway name lookup
    const pwNames = {};
    if (graph.subPathways) {
        for (const r of graph.subPathways) pwNames[r.id] = r.name;
    }

    // Build hierarchy for OutlinerPanel._buildKEGGChildren()
    const hierarchy = [];
    for (const [catName, pwMap] of [...catMap].sort((a, b) => (a[0] || '').localeCompare(b[0] || ''))) {
        const pathways = [];
        for (const [pwId, compounds] of [...pwMap].sort((a, b) => (a[0] || '').localeCompare(b[0] || ''))) {
            pathways.push({
                id: pwId,
                name: pwNames[pwId] || pwId,
                visible: true,
                compounds: compounds
                    .sort((a, b) => (a.id || '').localeCompare(b.id || ''))
                    .map(c => ({ id: c.id, name: c.name })),
            });
        }
        hierarchy.push({
            id: catName,
            name: catName,
            visible: true,
            pathways,
        });
    }

    // Its Outliner folder: its source's, as the MetaSON view's header names it (Kaveh 2026-11-02);
    // a row of an older file (every network then under "KEGG Metabolic Network") refiled
    const folder = { group: SON_ENDPOINTS[network.source] || network.source, groupIcon: 'kegg' };
    const dataset = restored ?? new Dataset({
        name: label,
        dataSpec: DataSpec.KEGG_NETWORK,
        dataMetadata: folder,
        // Node opacity is the row's opacity: the network's, not a dataset's 0.8
        visualization: { opacity: MC.scene.keggRenderer?.getCompoundOpacity() ?? 1 },
    });
    if (restored) dataset.dataMetadata = { ...dataset.dataMetadata, ...folder };
    dataset.dataSource = { type: 'network', ...network };
    dataset.keggMetadata = { hierarchy };

    if (!restored) projectManager.addDataset(dataset);
    else window.APP?.outlinerPanel?.refresh();
    MC.data._keggDatasetId = dataset.id;

    console.info(`[KEGGDataset] ${hierarchy.length} categories, ${graph.nodes.size} compounds registered`);
}

// ── MetaSON view clicks (Kaveh 2026-11-02) ────────────────────────────────────

/**
 * A click in the MetaSON view: on a node, it is selected and the view locked on it (a reaction
 * of a neighbourhood: its own neighbourhood); on empty space, everything is unselected (the
 * MetaCube view's selection too) and unlocked; nothing when the camera moved for 200 ms.
 */
function _onKeggPanelClick() {
    const moved = _sonPress.last - _sonPress.first >= 200;
    const id = _keggPressedId;
    _sonPress.down = false;
    _keggPressedId = null;
    if (moved) return;
    if (id) {
        _sonLock({ kind: /^R\d{5}$/.test(id) ? 'reaction' : 'compound', id, from: 'metason' });
        return;
    }
    MC._unselectAll?.();
    _sonUnlock();
    mcInteraction.unlockCrossView();
    mcInteraction.clearBreathe();
    mcInteraction.hideCrossTooltip();
    mcInteraction.hideTooltip();
}

// ── Progress gauge — reusable RDS-adapter-shaped overlay ─────────────────────
function _createProgressGauge(container) {
    const wrap = document.createElement('div');
    Object.assign(wrap.style, {
        position: 'absolute', bottom: '8px', left: '8px', right: '8px',
        background: 'rgba(0,0,0,0.75)', borderRadius: '4px', padding: '8px 10px',
        zIndex: '100', pointerEvents: 'none'
    });
    const label = document.createElement('div');
    Object.assign(label.style, { color: '#bbb', fontSize: '11px', marginBottom: '4px' });
    const track = document.createElement('div');
    Object.assign(track.style, {
        height: '3px', background: '#333', borderRadius: '2px', overflow: 'hidden'
    });
    const fill = document.createElement('div');
    Object.assign(fill.style, {
        height: '100%', background: '#4488ff', width: '0%', borderRadius: '2px',
        transition: 'width 0.15s linear'
    });
    track.appendChild(fill);
    wrap.append(label, track);
    container.appendChild(wrap);
    return {
        set(text, fraction) {
            label.textContent = text;
            fill.style.width = `${Math.min(100, fraction * 100).toFixed(1)}%`;
        },
        remove() { wrap.remove(); }
    };
}

// ── KEGG/SON RenderPanel — lazy-created, reused across loads ──────────────────
let _keggPanel = null;

// Its header (Kaveh 2026-11-02): the MetaSON view and its network's source endpoint
const SON_ENDPOINTS = { kegg: 'KEGG', reactome: 'Reactome', string: 'STRING' };
const SON_HINT = 'MetaSON: MetaCube Stratified Orthogonal Metabolic Networks';
const _sonTitle = (source) => `MetaSON view - source endpoint: ${SON_ENDPOINTS[source] || source}`;

/** The network window, cleared for a network from source ('kegg', 'reactome', 'string'). */
async function _ensureKeggPanel(source = 'kegg') {
    if (_keggPanel && !_keggPanel._disposed) {
        // Clear previous scene objects but keep the panel
        while (_keggPanel.scene.children.length) {
            _keggPanel.scene.remove(_keggPanel.scene.children[0]);
        }
        _keggPanel.setTitle(_sonTitle(source), SON_HINT);
        return _keggPanel;
    }
    _keggPanel = new RenderPanel({
        id: 'kegg-network',
        title: _sonTitle(source),
        width: 600,
        height: 450,
        labels: false,
        clearColor: 0x1a1a2e
    });
    _keggPanel.mount(mcRoot());
    _keggPanel.setTitle(_sonTitle(source), SON_HINT);
    RenderPanelManager.register(_keggPanel);
    RenderPanelManager.tile();
    MC.scene.keggPanel = _keggPanel;
    if (window.APP) window.APP.keggPanel = _keggPanel;

    // Wire with DockManager if available (once: its placement may have done it)
    makeDockable(_keggPanel, window.APP?.dockManager);

    // Orbit suppression: clear hover state when orbit starts (on every press: the press's node is
    // kept apart for its click, _keggPressedId); a lock keeps its lighting
    _keggPanel.onOrbitStart = () => {
        if (_keggLastHoverId) {
            _keggLastHoverId = null;
            if (!_son.lock) {
                mcInteraction.clearBreathe();
                mcInteraction.hideCrossTooltip();
            }
            mcInteraction.hideTooltip();
        }
    };

    // A click: a node selected and locked, empty space unselects and unlocks; the camera's
    // movement during the press (moved for 200 ms: no click)
    _keggPanel.canvas.addEventListener('click', _onKeggPanelClick, { passive: true });
    _keggPanel.canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        Object.assign(_sonPress, { down: true, first: 0, last: 0 });
        _keggPressedId = _keggLastHoverId; // before the orbit's start forgets it
    }, true);
    _keggPanel.orbitControls?.addEventListener('change', () => {
        if (!_sonPress.down) return;
        const t = performance.now();
        if (!_sonPress.first) _sonPress.first = t;
        _sonPress.last = t;
    });

    // KEGG panel has its own raycasting for hover interaction
    const _origRender = _keggPanel.render.bind(_keggPanel);
    _keggPanel.render = function () {
        _origRender();
        _tickKeggRaycast(this);
    };
    // Initialize raycaster eagerly
    _keggPanel.raycaster; // triggers lazy init

    return _keggPanel;
}

/** Per-frame KEGG raycast — hover highlight within the KEGG panel */
let _keggLastHoverId = null;
let _keggPressedId = null; // the node under the mouse when a left press began: its click's

function _tickKeggRaycast(panel) {
    if (!MC.scene.keggCubes?.children?.length) return;
    if (!panel._mouse) return;
    // PRISM's Raw Data table: nothing of this view while the mouse is elsewhere or orbiting
    if (!panel.mouseOver || panel._orbiting) reportHover('metason', null);
    // Only raycast when mouse is over THIS panel — prevents fighting with MetaDAG loop
    if (!panel.mouseOver) return;
    // Skip during orbit drag
    if (panel._orbiting) return;
    // Skip if cross-view locked (user clicked in MetaDAG, highlights are frozen); with the
    // MetaSON lock, its nodes still name themselves and take clicks
    if (mcInteraction.isLocked && !_son.lock) return;

    const targets = [...MC.scene.keggCubes.children];
    const hits = panel.raycast(targets);

    if (hits.length) {
        const h = hits[0];
        if (h.object?.isInstancedMesh && h.instanceId >= 0) {
            const ids = h.object.userData.compoundIds;
            const compoundId = ids?.[h.instanceId];
            if (compoundId && compoundId !== _keggLastHoverId) {
                _keggLastHoverId = compoundId;
                // A reaction node: its first row in PRISM's Raw Data table (a compound has none)
                reportHover('metason', /^R\d{5}$/.test(compoundId) ? [compoundId] : null);
                // Locked: its name only, the view kept as the lock shows it
                if (_son.lock) {
                    mcInteraction.showTooltip(compoundId, h.object.userData.keggNames?.[compoundId] || '');
                    return;
                }
                const keggCat = h.object.userData.keggCategories?.[compoundId] || null;

                // Cross-view: gather all related entity IDs from EntityRegistry
                let related = null;
                const entity = entityRegistry.get(compoundId);
                if (entity) {
                    related = new Set();
                    related.add(compoundId);
                    for (const relId of entity.allRelated) related.add(relId);
                }

                // Build breathe targets: hovered KEGG cube + related cubes in other panels
                const breatheTargets = [{ mesh: h.object, id: h.instanceId }];
                if (related) {
                    for (const relId of related) {
                        if (relId === compoundId) continue;
                        const crossCubes = mcInteraction.findCubesByDataId(relId);
                        for (const c of crossCubes) {
                            if (c.mesh !== h.object) breatheTargets.push(c);
                        }
                    }
                }

                // Expand highlight set with pathway members (visible but not pulsing)
                let expanded = related;
                if (related && entityRegistry) {
                    expanded = new Set(related);
                    for (const id of related) {
                        const ent = entityRegistry.get(id);
                        if (!ent) continue;
                        for (const pwId of ent.getRel('in_pathway')) {
                            expanded.add(pwId);
                            const pw = entityRegistry.get(pwId);
                            if (pw) for (const mid of pw.getRel('contains')) expanded.add(mid);
                        }
                    }
                }
                mcInteraction.setBreatheTargets(breatheTargets, keggCat, expanded);

                // Tooltip: show compound name + category
                const name = h.object.userData.keggNames?.[compoundId] || compoundId;
                mcInteraction.showTooltip(compoundId, name);

                // Cross-tooltip: show in MetaDAG panel what's being highlighted
                const mdPanel = MC.scene.metadagPanel;
                if (mdPanel && breatheTargets.length > 1) {
                    const crossCount = breatheTargets.length - 1;
                    const catName = entity?.metadata?.category || '';
                    const secondLine = [name, catName].filter(Boolean).join(' · ');
                    mcInteraction.showCrossTooltip(
                        `${compoundId} → ${crossCount} reaction${crossCount > 1 ? 's' : ''}`,
                        secondLine,
                        mdPanel._contentEl
                    );
                } else {
                    mcInteraction.hideCrossTooltip();
                }
            }
            return; // hit found
        }
    }

    reportHover('metason', null);

    // No hit — clear hover (unless cross-view is locked; the MetaSON lock keeps its lighting)
    if (_keggLastHoverId && (_son.lock || !mcInteraction.isLocked)) {
        _keggLastHoverId = null;
        if (!_son.lock) {
            mcInteraction.clearBreathe();
            mcInteraction.hideCrossTooltip();
        }
        mcInteraction.hideTooltip();
    }
}

/** @returns {RenderPanel|null} The KEGG panel if it exists */
export function getKeggPanel() { return _keggPanel; }

/**
 * A network by where it comes from, as the Examples menu and a PRISM project
 * file's saved row load it.
 * @param {{source: string, id: string|string[]}} network - 'kegg' and a map id,
 *   'reactome' and a pathway id, 'string' and protein names
 * @param {string} label
 * @param {Object} [restored] - A PRISM project file's saved row (_registerKEGGDataset)
 * @returns {Promise<boolean>} Whether it loaded
 */
export async function loadNetwork({ source, id } = {}, label, restored = null) {
    if (source === 'kegg') return _loadKEGGExample(id, label, restored);
    if (source === 'reactome' || source === 'string') return _loadNetworkExample(source, id, label, restored);
    console.warn(`[Network] Unknown source: ${source}`);
    return false;
}

async function _loadKEGGExample(mapId, label, restored = null, { keepVenn = false } = {}) {
    // A project file's row comes back beside its project, a map opened for an organism added
    // (addOrganism) beside the project: that project's Venn stays
    if (!restored && !keepVenn) _resetVennState();
    let gauge = null;
    try {
        console.info('[Examples] Loading KEGG:', label);

        // Create/reuse panel first so gauge is visible during fetch
        const keggPanel = await _ensureKeggPanel();
        gauge = _createProgressGauge(keggPanel._contentEl);
        gauge.set(`Loading ${label}...`, 0);

        const loader = new KEGGLoader(mapId);
        const graph = await loader.load();
        gauge.remove(); gauge = null;

        if (!graph || !graph.nodes.size) {
            console.warn('[KEGGExample] No data loaded');
            return false;
        }

        console.info(`[KEGGExample] ${graph.nodes.size} compounds, ${graph.edges.length} reactions`);

        // Populate entity registry
        entityRegistry.populateFromKEGG(graph);

        // The previous network gone: its full map, a neighbourhood shown, a lock
        _disposeNetworkScene();

        const keggRenderer = new KEGGRenderer();
        MC.scene.keggRenderer = keggRenderer;
        if (window.APP) window.APP.keggRenderer = keggRenderer;

        const center = keggRenderer.build(graph, keggPanel.scene);
        MC.scene.keggCubes = keggRenderer.cubesGroup;
        MC.scene.keggPipes = keggRenderer.pipesGroup;

        // Cache renderer + camera for instant restore after neighborhood hover
        _fullMapRenderer = keggRenderer;

        // Frame camera on the KEGG scene (inside KEGG panel)
        if (center) {
            keggPanel.orbitControls.target.copy(center);
            keggPanel.camera.position.set(
                center.x - 80, center.y + 60, center.z + 80);
            keggPanel.orbitControls.update();
        }
        _fullMapCameraState = {
            position: keggPanel.camera.position.clone(),
            target: keggPanel.orbitControls.target.clone()
        };
        _sonNetwork(graph, 'kegg');

        // ── Register KEGG data as PRISM Dataset (OutlinerPanel auto-refreshes) ──
        _registerKEGGDataset(graph, label, { source: 'kegg', id: mapId }, restored);

        // Auto-overlay if a MetaDAG project is already loaded
        _computeOverlay();

        console.info('[KEGGExample] Scene built successfully');
        return true;
    } catch (err) {
        console.error('[KEGGExample] Load failed:', err);
        return false;
    } finally {
        gauge?.remove();
    }
}

// ── Generic network loader (Reactome, STRING, future sources) ────────────────
async function _loadNetworkExample(source, params, label, restored = null) {
    try {
        console.info(`[Network] Loading ${source}: ${label}`);

        let loader, categoryColors;
        if (source === 'reactome') {
            loader = new ReactomeLoader(params);
            categoryColors = REACTOME_COLORS;
        } else if (source === 'string') {
            loader = new StringLoader(params);
            categoryColors = STRING_COLORS;
        } else {
            console.warn(`[Network] Unknown source: ${source}`);
            return false;
        }

        const graph = await loader.load();
        if (!graph || !graph.nodes.size) {
            console.warn(`[Network] No data loaded for ${label}`);
            return false;
        }

        console.info(`[Network] ${graph.nodes.size} nodes, ${graph.edges.length} edges`);

        // The previous network gone: its full map, a neighbourhood shown, a lock
        _disposeNetworkScene();

        // Create/reuse KEGG RenderPanel
        const keggPanel = await _ensureKeggPanel(source);

        const netRenderer = new NetworkRenderer(categoryColors);
        MC.scene.keggRenderer = netRenderer;
        if (window.APP) window.APP.keggRenderer = netRenderer;

        const center = netRenderer.build(graph, keggPanel.scene);
        MC.scene.keggCubes = netRenderer.cubesGroup;
        MC.scene.keggPipes = netRenderer.pipesGroup;

        if (center) {
            keggPanel.orbitControls.target.copy(center);
            keggPanel.camera.position.set(
                center.x - 80, center.y + 60, center.z + 80);
            keggPanel.orbitControls.update();
        }
        // The full map a lock comes back to, as a KEGG map's
        _fullMapRenderer = netRenderer;
        _fullMapCameraState = {
            position: keggPanel.camera.position.clone(),
            target: keggPanel.orbitControls.target.clone()
        };
        _sonNetwork(graph, source);

        _registerKEGGDataset(graph, label, { source, id: params }, restored);
        _computeOverlay();

        console.info(`[Network] ${source} scene built successfully`);
        return true;
    } catch (err) {
        console.error(`[Network] ${source} load failed:`, err);
        return false;
    }
}

// ── MegaGraph — build / save / load / neighborhood render ────────────────────

let _megaGraphBuilder = null;

async function _buildMegaGraph() {
    if (_megaGraphBuilder?.building) return;
    const panel = await _ensureKeggPanel();
    const gauge = _createProgressGauge(panel._contentEl);
    gauge.set('Starting Mega-Graph build...', 0);

    _megaGraphBuilder = new MegaGraphBuilder();
    _megaGraphBuilder.onProgress = (done, total, mapId) => {
        gauge.set(`Fetching ${mapId} (${done}/${total})`, done / total);
    };

    try {
        const mg = await _megaGraphBuilder.build();
        await mg.loadBriteCategories();
        MC.megaGraph = mg;
        gauge.set(`Done: ${mg.reactionCount} reactions, ${mg.compoundCount} compounds`, 1);
        setTimeout(() => gauge.remove(), 3000);
    } catch (e) {
        gauge.set(`Build failed: ${e.message}`, 0);
        setTimeout(() => gauge.remove(), 5000);
        console.error('[MegaGraph] Build failed:', e);
    } finally {
        _megaGraphBuilder = null;
    }
}

function _saveMegaGraph() {
    if (!MC.megaGraph?.loaded) {
        console.warn('[MegaGraph] No mega-graph loaded to save');
        return;
    }
    MC.megaGraph.saveToFile();
}

function _loadMegaGraphFromFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            const mg = new MegaGraph();
            mg.loadFromObject(data);
            await mg.loadBriteCategories();
            MC.megaGraph = mg;
            console.info(`[MegaGraph] Loaded from file: ${mg.reactionCount} reactions, ${mg.compoundCount} compounds`);
        } catch (e) {
            console.error('[MegaGraph] Load failed:', e);
        }
    });
    input.click();
}

// ── MegaGraph neighborhood rendering (triggered from MetaDAG hover) ──────────

let _lastNeighborhoodRx = null;
let _fullMapRenderer = null;      // cached KEGGRenderer with live GPU objects
let _fullMapCameraState = null;   // { position, target }
let _neighborhoodRenderer = null; // current neighborhood (disposable)
const _neighborhoodCache = new Map(); // rNumber → positioned graph

/** Build category-stratified node layout from a MegaGraph neighborhood. */
function _buildStratifiedLayout(sub, mg) {
    const entries = [];
    for (const [id, data] of sub.reactions) {
        entries.push({ id, name: data.name || id, category: mg.getCategoryFor(id) });
    }
    for (const [id, data] of sub.compounds) {
        entries.push({ id, name: data.name || id, category: mg.getCategoryFor(id) });
    }

    const catGroups = new Map();
    for (const e of entries) {
        const cat = e.category || 'Uncategorized';
        if (!catGroups.has(cat)) catGroups.set(cat, []);
        catGroups.get(cat).push(e);
    }

    const nodes = new Map();
    const catList = [...catGroups.keys()];
    const CAT_SPACING = 40;
    for (let ci = 0; ci < catList.length; ci++) {
        const group = catGroups.get(catList[ci]);
        const z = ci * CAT_SPACING;
        const r = Math.max(20, group.length * 4);
        for (let ni = 0; ni < group.length; ni++) {
            const e = group[ni];
            const angle = (ni / group.length) * Math.PI * 2;
            nodes.set(e.id, {
                id: e.id, name: e.name,
                x: Math.cos(angle) * r,
                y: Math.sin(angle) * r,
                z,
                category: e.category || 'Uncategorized'
            });
        }
    }
    return { nodes, edges: sub.edges, mapId: 'mega-neighborhood' };
}

/**
 * A reaction's neighbourhood (MegaGraph, 2 steps) in place of the full map, the header kept
 * (Kaveh 2026-11-02): a KEGG map's only (MegaGraph is KEGG's), not while a lock holds the view.
 * @param {string} cleanRNumber
 * @param {{lock?: boolean}} [opts] - lock: the lock's own (_sonLock)
 * @returns {boolean} Whether its neighbourhood is shown
 */
MC._renderMegaGraphNeighborhood = function(cleanRNumber, { lock = false } = {}) {
    if ((_son.lock && !lock) || _son.source !== 'kegg') return false;
    if (cleanRNumber === _lastNeighborhoodRx) return true;

    const mg = MC.megaGraph;
    if (!mg?.hasReaction(cleanRNumber)) return false;
    if (!_keggPanel || _keggPanel._disposed) return false;
    const keggPanel = _keggPanel;

    // Lazy cache: compute once, reuse on re-hover
    let graph = _neighborhoodCache.get(cleanRNumber);
    if (!graph) {
        const sub = mg.getNeighborhood(cleanRNumber, 2);
        if (!sub) return false;
        graph = _buildStratifiedLayout(sub, mg);
        _neighborhoodCache.set(cleanRNumber, graph);
    }
    _lastNeighborhoodRx = cleanRNumber;

    // Detach full-map objects from scene (keep alive for instant restore)
    if (_fullMapRenderer) {
        const s = keggPanel.scene;
        if (_fullMapRenderer.cubesGroup?.parent === s) s.remove(_fullMapRenderer.cubesGroup);
        if (_fullMapRenderer.pipesGroup?.parent === s) s.remove(_fullMapRenderer.pipesGroup);
        if (_fullMapRenderer.cyclesGroup?.parent === s) s.remove(_fullMapRenderer.cyclesGroup);
    }

    // Dispose previous neighborhood renderer (cheap — small subgraphs)
    if (_neighborhoodRenderer) { _neighborhoodRenderer.dispose(); _neighborhoodRenderer = null; }

    const netRenderer = new KEGGRenderer();
    _neighborhoodRenderer = netRenderer;
    MC.scene.keggRenderer = netRenderer;
    if (window.APP) window.APP.keggRenderer = netRenderer;

    const center = netRenderer.build(graph, keggPanel.scene);
    MC.scene.keggCubes = netRenderer.cubesGroup;
    MC.scene.keggPipes = netRenderer.pipesGroup;

    // Center reaction: 3× scale pulse + rainbow color cycle
    _setupCenterPulse(netRenderer, cleanRNumber);

    // Auto-frame: fit entire cycle in viewport (free zoom resumes after)
    _frameCycleInView(netRenderer, keggPanel);
    return true;
};

// ── Center reaction pulse (3× scale + rainbow) ──────────────────────────────

let _centerPulse = null;             // { mesh, idx, pos }
const _cpDummy = new THREE.Object3D();
const _cpColor = new THREE.Color();

function _setupCenterPulse(renderer, centerId) {
    _centerPulse = null;
    const im = renderer.cubesGroup?.children?.[0];
    if (!im?.isInstancedMesh) return;
    const ids = im.userData.compoundIds || im.userData.rxIdList;
    if (!ids) return;
    const idx = ids.indexOf(centerId);
    if (idx < 0) return;

    // Read the instance's position from its matrix
    const m = new THREE.Matrix4();
    im.getMatrixAt(idx, m);
    const pos = new THREE.Vector3();
    pos.setFromMatrixPosition(m);

    _centerPulse = { mesh: im, idx, pos };

    RenderPanelManager.setTickCallback(_tickCenterPulse);
}

function _tickCenterPulse(timeSec) {
    if (!_centerPulse) return;
    const { mesh, idx, pos } = _centerPulse;
    if (!mesh.parent) { _centerPulse = null; return; } // disposed

    // Scale: oscillate 1×→3× at ~0.8 Hz
    const s = 2 + Math.sin(timeSec * Math.PI * 1.6);
    _cpDummy.position.copy(pos);
    _cpDummy.scale.setScalar(s);
    _cpDummy.updateMatrix();
    mesh.setMatrixAt(idx, _cpDummy.matrix);
    mesh.instanceMatrix.needsUpdate = true;

    // Rainbow: full hue cycle every 2 seconds
    _cpColor.setHSL((timeSec * 0.5) % 1.0, 1.0, 0.55);
    mesh.setColorAt(idx, _cpColor);
    mesh.instanceColor.needsUpdate = true;
}

/** Fit camera to show all cubes + pipes of a cycle, then leave user free. */
function _frameCycleInView(renderer, panel) {
    const box = new THREE.Box3();
    if (renderer.cubesGroup) box.expandByObject(renderer.cubesGroup);
    if (renderer.pipesGroup?.children?.length) box.expandByObject(renderer.pipesGroup);
    if (box.isEmpty()) return;

    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);

    const fovRad = panel.camera.fov * Math.PI / 180;
    const aspect = panel.camera.aspect;
    // Use the tighter axis so the sphere fits both horizontally and vertically
    const fovH = 2 * Math.atan(Math.tan(fovRad / 2) * aspect);
    const halfFov = Math.min(fovRad, fovH) / 2;
    const dist = (sphere.radius / Math.sin(halfFov)) * 1.15; // 15% margin

    // Approach from a 3/4 angle (diagonal above-left)
    const dir = new THREE.Vector3(-1, 0.6, 1).normalize();
    panel.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    panel.orbitControls.target.copy(sphere.center);
    panel.orbitControls.update();
}

// ── Restore full KEGG network (triggered from MetaDAG hover-miss) ────────────

/**
 * The full map back after a neighbourhood (the header untouched), not while a lock holds the view.
 * @param {{unlock?: boolean}} [opts] - unlock: the lock's own (_sonLock, _sonUnlock)
 */
MC._restoreFullKeggNetwork = function({ unlock = false } = {}) {
    if (_son.lock && !unlock) return;
    if (!_lastNeighborhoodRx) return;
    if (!_fullMapRenderer || !_keggPanel || _keggPanel._disposed) return;
    _lastNeighborhoodRx = null;
    _centerPulse = null;

    // Dispose neighborhood renderer (small — cheap)
    if (_neighborhoodRenderer) { _neighborhoodRenderer.dispose(); _neighborhoodRenderer = null; }

    // Clear any leftover scene children
    const scene = _keggPanel.scene;
    while (scene.children.length) scene.remove(scene.children[0]);

    // Re-parent cached full-map objects (instant — no rebuild)
    scene.add(_fullMapRenderer.cubesGroup);
    scene.add(_fullMapRenderer.pipesGroup);
    if (_fullMapRenderer.cyclesGroup) scene.add(_fullMapRenderer.cyclesGroup);

    MC.scene.keggRenderer = _fullMapRenderer;
    if (window.APP) window.APP.keggRenderer = _fullMapRenderer;
    MC.scene.keggCubes = _fullMapRenderer.cubesGroup;
    MC.scene.keggPipes = _fullMapRenderer.pipesGroup;

    // Re-register with hover system (neighborhood build overwrites it)
    mcInteraction.registerScene('kegg', {
        cubes: _fullMapRenderer.cubesGroup,
        lines: _fullMapRenderer.pipesGroup,
        idField: 'compoundIds'
    });

    // Restore camera
    if (_fullMapCameraState) {
        _keggPanel.orbitControls.target.copy(_fullMapCameraState.target);
        _keggPanel.camera.position.copy(_fullMapCameraState.position);
        _keggPanel.orbitControls.update();
    }

    // Force GPU buffer re-upload + immediate render so canvas updates this frame
    const im = _fullMapRenderer.cubesGroup?.children?.[0];
    if (im?.isInstancedMesh) {
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    _keggPanel.render();
};

// ── The MetaSON view's lock (Kaveh 2026-11-02) ───────────────────────────────
// A selection (a click in the MetaSON view, the Outliner or the MetaCube view) stays shown until
// an empty click in either view: one reaction, its neighbourhood (a KEGG map's); else the full
// map, the selection and its neighbours lit, the rest dimmed. The box right below the header
// names it, the header stays. Locked, the view is out of the hover lighting: hovering elsewhere
// leaves it as it is.

const _son = {
    lock: null,       // { kind: 'reaction'|'reactions'|'compound'|'pathway'|'category', id?, ids?, categoryId?, title?, from }
    source: 'kegg',   // the full network's source
    graph: null,      // its graph (nodes, edges, subPathways)
    adjacent: null,   // node → the nodes its links join it to (made when first asked)
    byReaction: null, // reaction → the nodes of its links
    lit: null,        // what lighting changed: { mesh, attr, values, base, lines, renderer }
    box: null,        // the box below the header
};
const _sonPress = { down: false, first: 0, last: 0 }; // the camera's movement during a left press
const _sonEsc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** The full network just built (a loader's), its source: the next lock's; the MetaCube view's selection locks it at once */
function _sonNetwork(graph, source) {
    Object.assign(_son, { graph, source, adjacent: null, byReaction: null });
    const keys = [...(MC.selection._selectionIndex?.keys() || [])];
    if (keys.length) _sonFollowSelection(keys);
}

/** The network window's scene emptied for another network: its full map, a neighbourhood, a lock */
function _disposeNetworkScene() {
    _son.lock = null;
    _son.lit = null;
    if (_son.box) _son.box.style.display = 'none';
    _centerPulse = null;
    _lastNeighborhoodRx = null;
    for (const r of new Set([_fullMapRenderer, _neighborhoodRenderer, MC.scene.keggRenderer])) r?.dispose();
    _fullMapRenderer = null;
    _neighborhoodRenderer = null;
}

/** The network's links, by node and by reaction, made when a lock first asks */
function _sonAdjacency() {
    if (_son.adjacent || !_son.graph) return;
    _son.adjacent = new Map();
    _son.byReaction = new Map();
    const add = (map, key, id) => (map.get(key) || map.set(key, new Set()).get(key)).add(id);
    for (const e of _son.graph.edges || []) {
        add(_son.adjacent, e.from, e.to);
        add(_son.adjacent, e.to, e.from);
        if (e.reactionId) {
            add(_son.byReaction, e.reactionId, e.from);
            add(_son.byReaction, e.reactionId, e.to);
        }
    }
}

/**
 * The nodes a selection lights in the full map, and what its box says.
 * @param {Object} target - _son.lock's shape
 * @returns {{ids: Set<string>, title: string, detail: string}}
 */
function _sonLit({ kind, id, ids, categoryId, title }) {
    _sonAdjacency();
    const nodes = _son.graph?.nodes || new Map();
    const lit = new Set();
    // As a MetaCube-view hover's box says it: "what → its neighbours", then its name
    const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
    if (kind === 'compound') {
        if (!nodes.has(id)) return { ids: lit, title: `${id} → not in this network`, detail: '' };
        lit.add(id);
        for (const n of _son.adjacent.get(id) || []) lit.add(n);
        return { ids: lit, title: `${id} → ${count(lit.size - 1, 'neighbouring node')}`, detail: nodes.get(id).name || '' };
    }
    if (kind === 'pathway' || kind === 'category') {
        for (const [nid, n] of nodes) {
            const cat = n.category || 'Uncategorized';
            const inIt = kind === 'category' ? cat === id
                : (n.subPathway || 'unknown') === id && (!categoryId || cat === categoryId);
            if (inIt) lit.add(nid);
        }
        const name = kind === 'pathway' ? _son.graph?.subPathways?.find((p) => p.id === id)?.name || id : id;
        return { ids: lit, title: `${name} → ${count(lit.size, 'node')}`, detail: kind === 'pathway' ? categoryId || '' : '' };
    }
    // Reactions: the nodes their links join
    const list = kind === 'reaction' ? [id] : [...(ids || [])];
    for (const r of list) for (const n of _son.byReaction.get(r) || []) lit.add(n);
    const where = lit.size ? `${count(lit.size, 'node')} in this network` : 'not in this network';
    if (kind === 'reaction') return { ids: lit, title: `${id} → ${where}`, detail: _sonReactionName(id) };
    return { ids: lit, title: `${title || count(list.length, 'reaction')} → ${where}`, detail: count(list.length, 'reaction') };
}

/** A reaction's name: the first part of its KEGG description (name; enzyme; equation) */
const _sonReactionName = (id) => (MC.data.reactionsDescription?.[id] || '').split(';')[0].trim();

/** The full map's nodes lit (these) and the rest dimmed, its links dimmed; undone by _sonUnlight */
function _sonLight(ids) {
    _sonUnlight();
    const mesh = MC.scene.keggCubes?.children?.[0];
    const attr = mesh?.geometry.getAttribute('instancedOpacity');
    const list = mesh?.userData.compoundIds;
    if (!attr || !list) return;
    const base = mesh.userData._baseOpacity ?? 1;
    _son.lit = { mesh, attr, values: attr.array.slice(), base, lines: [], renderer: MC.scene.keggRenderer };
    for (let i = 0; i < list.length; i++) {
        if (_son.lit.values[i] === 0) continue; // hidden by its Outliner eye
        attr.array[i] = ids.has(list[i]) ? base : 0.08 * base;
    }
    attr.needsUpdate = true;
    for (const line of MC.scene.keggPipes?.children || []) {
        if (!line.material) continue;
        _son.lit.lines.push([line.material, line.material.opacity]);
        line.material.opacity *= 0.1;
    }
}

/** The opacities lighting found, at the Node and Link opacity sliders' values now */
function _sonUnlight() {
    const s = _son.lit;
    if (!s) return;
    _son.lit = null;
    const k = s.base ? (s.mesh.userData._baseOpacity ?? 1) / s.base : 1;
    for (let i = 0; i < s.values.length; i++) s.attr.array[i] = s.values[i] * k;
    s.attr.needsUpdate = true;
    for (const [material, opacity] of s.lines) material.opacity = s.renderer?._pipeOpacity ?? opacity;
}

/** The locked node of the full map pulsing (as a neighbourhood's centre); _sonUnpulse puts it back */
function _sonPulse(id) {
    _setupCenterPulse(_fullMapRenderer, id);
    if (!_centerPulse) return;
    const { mesh, idx } = _centerPulse;
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    mesh.getMatrixAt(idx, matrix);
    mesh.getColorAt(idx, color);
    _centerPulse.restore = { matrix, color };
}

function _sonUnpulse() {
    const p = _centerPulse;
    if (!p?.restore) return;
    _centerPulse = null;
    p.mesh.setMatrixAt(p.idx, p.restore.matrix);
    p.mesh.setColorAt(p.idx, p.restore.color);
    p.mesh.instanceMatrix.needsUpdate = true;
    p.mesh.instanceColor.needsUpdate = true;
}

/** The box right below the header, where a hover's shows (mcInteraction.showCrossTooltip) */
function _sonBoxShow(title, detail) {
    const host = _keggPanel?._contentEl;
    if (!host) return;
    if (!_son.box?.isConnected) {
        _son.box = document.createElement('div');
        _son.box.className = 'mc-son-lock';
        Object.assign(_son.box.style, {
            position: 'absolute', top: '30px', left: '50%', transform: 'translateX(-50%)', zIndex: 5,
            maxWidth: '80%', padding: '6px 10px', background: 'rgba(0,0,30,0.92)', color: '#adf',
            border: '1px solid rgba(80,160,255,0.5)', borderRadius: '4px', font: "12px/1.4 'Play', sans-serif",
            whiteSpace: 'normal', wordBreak: 'break-word', userSelect: 'text', cursor: 'text',
        });
        host.appendChild(_son.box);
    }
    _son.box.innerHTML = `<b style="color:#8cf">🔒 ${_sonEsc(title)}</b>`
        + (detail ? `<br><span style="color:#8af">${_sonEsc(detail)}</span>` : '');
    _son.box.style.display = '';
}

/**
 * The MetaSON view locked on a selection (it replaces the one there).
 * @param {Object} target - { kind, id?, ids?, categoryId?, title?, from: 'metason'|'outliner'|'metacube' }
 */
function _sonLock(target) {
    if (!_keggPanel || _keggPanel._disposed || !_fullMapRenderer) return;
    // The hover lighting off this view only (the MetaCube view keeps a selection's), then its own
    mcInteraction.releaseScene('kegg');
    mcInteraction.hideCrossTooltip();
    _sonUnlight();
    _sonUnpulse();
    _son.lock = target;
    if (target.kind === 'reaction' && MC._renderMegaGraphNeighborhood(target.id, { lock: true })) {
        // One reaction: its neighbourhood, kept
        const ids = [..._neighborhoodCache.get(target.id).nodes.keys()];
        const reactions = ids.filter((id) => /^R\d{5}$/.test(id)).length;
        _sonBoxShow(`${target.id} → ${reactions - 1} reactions, ${ids.length - reactions} compounds`,
            _sonReactionName(target.id));
    } else {
        // The full map: the selection and its neighbours lit
        MC._restoreFullKeggNetwork({ unlock: true });
        const { ids, title, detail } = _sonLit(target);
        _sonLight(ids);
        if (target.kind === 'compound') _sonPulse(target.id);
        _sonBoxShow(title, detail);
    }
    // Out of the hover lighting while locked
    mcInteraction.unregisterScene('kegg');
}

/** The lock gone: the full map back as it was, in the hover lighting again */
function _sonUnlock() {
    if (!_son.lock) return;
    _son.lock = null;
    _sonUnlight();
    _sonUnpulse();
    if (_son.box) _son.box.style.display = 'none';
    if (_lastNeighborhoodRx) MC._restoreFullKeggNetwork({ unlock: true });
    else if (_fullMapRenderer?.cubesGroup) {
        mcInteraction.registerScene('kegg', {
            cubes: _fullMapRenderer.cubesGroup,
            lines: _fullMapRenderer.pipesGroup,
            idField: 'compoundIds'
        });
    }
}

const _sonAt = new THREE.Vector3();
const _sonAtNode = new THREE.Vector3();
const _sonAtMatrix = new THREE.Matrix4();
/** On screen, the middle of these nodes in the MetaSON view (a tooltip's place), else null */
function _sonScreenAt(ids) {
    const mesh = MC.scene.keggCubes?.children?.[0];
    const list = mesh?.userData.compoundIds;
    if (!list || !_keggPanel?.camera || !_keggPanel.showing) return null;
    _sonAt.set(0, 0, 0);
    let n = 0;
    for (let i = 0; i < list.length; i++) {
        if (!ids.has(list[i])) continue;
        mesh.getMatrixAt(i, _sonAtMatrix);
        _sonAtMatrix.premultiply(mesh.matrixWorld);
        _sonAt.add(_sonAtNode.setFromMatrixPosition(_sonAtMatrix));
        n++;
    }
    if (!n) return null;
    _sonAt.divideScalar(n).project(_keggPanel.camera);
    const r = _keggPanel.canvas.getBoundingClientRect();
    const within = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
    return {
        clientX: within(r.left + ((_sonAt.x + 1) / 2) * r.width, r.left, r.right - 24),
        clientY: within(r.top + ((1 - _sonAt.y) / 2) * r.height, r.top, r.bottom - 24),
    };
}

/**
 * A network row hovered in PRISM's Outliner (entering) or left: the MetaSON view lights it as a
 * hover there would (a node pulsing, its neighbours lit; a pathway's or category's nodes lit), its
 * tooltip by it; locked, only the tooltip (Kaveh 2026-11-02)
 * @param {{keggType: string, keggId: string, categoryId?: string, entering: boolean}} row
 */
function _sonHover({ keggType, keggId, categoryId, entering }) {
    if (!_keggPanel || _keggPanel._disposed || !_son.graph) return;
    if (!entering) {
        if (!_son.lock) {
            _sonUnlight();
            mcInteraction.clearBreathe();
        }
        mcInteraction.hideTooltip();
        return;
    }
    const { ids, title, detail } = _sonLit({ kind: keggType, id: keggId, categoryId });
    if (!_son.lock && !_lastNeighborhoodRx) {
        const mesh = MC.scene.keggCubes?.children?.[0];
        const index = keggType === 'compound' ? mesh?.userData.compoundIds?.indexOf(keggId) ?? -1 : -1;
        if (index >= 0) mcInteraction.setBreatheTargets([{ mesh, id: index }], null, ids);
        else _sonLight(ids);
    }
    const at = _sonScreenAt(keggType === 'compound' ? new Set([keggId]) : ids);
    if (at) mcInteraction.showTooltip(_sonEsc(title), _sonEsc(detail), at);
}

// The MetaCube view's selection (its keys, MGS.2.geometry.js _updateSelectionNotice): one reaction
// selected apart, its neighbourhood; pathways or several reactions, their nodes lit; emptied, a lock
// it made goes
function _sonFollowSelection(keys) {
    if (!keys.length) {
        if (_son.lock?.from === 'metacube') _sonUnlock();
        return;
    }
    const clean = (rx) => /^(R\d{5})/.exec(rx || '')?.[1];
    const reactions = new Set(); // every reaction selected, a pathway's all
    const apart = new Set();     // the reactions selected apart (one on each pathway it is on)
    const pathways = [];
    const whole = new Set(keys.filter((k) => k.startsWith('pathway|')).map((k) => k.split('|')[1]));
    for (const key of keys) {
        const [type, pathwayId, reactionId] = key.split('|');
        if (type === 'reaction' && clean(reactionId)) {
            reactions.add(clean(reactionId));
            if (!whole.has(pathwayId)) apart.add(clean(reactionId));
        }
        if (type !== 'pathway') continue;
        const name = MC.data.pathwayModels?.find((m) => m.id === pathwayId)?.name || pathwayId;
        pathways.push(name);
        for (const rx of MC.data.pathwayToReactionsMap?.[name] || []) if (clean(rx)) reactions.add(clean(rx));
    }
    if (!pathways.length && apart.size === 1) {
        _sonLock({ kind: 'reaction', id: [...apart][0], from: 'metacube' });
        return;
    }
    const count = (n, what) => n && `${n} ${what}${n === 1 ? '' : 's'}`;
    const title = pathways.length === 1 && !apart.size ? pathways[0]
        : `${[count(pathways.length, 'pathway'), count(apart.size, 'reaction')].filter(Boolean).join(' + ')} selected`;
    _sonLock({ kind: 'reactions', ids: reactions, title, from: 'metacube' });
}

// MGS.2.geometry.js's ways in: the MetaCube view, the Outliner's network rows
MC._sonLock = _sonLock;
MC._sonUnlock = _sonUnlock;
MC._sonLocked = () => !!_son.lock;
MC._sonHover = _sonHover;
MC._sonFollowSelection = _sonFollowSelection;

// ── Sample Overlay — cross-reference MetaDAG ↔ KEGG ─────────────────────────
const OVERLAY_PALETTE = [
    0x4488FF,  // blue  — sample A exclusive
    0xFF8844,  // orange — sample B exclusive
    0x44CC88,  // green
    0xCC44AA,  // magenta
    0xCCCC44,  // yellow
    0x44CCCC,  // cyan
];
const OVERLAY_SHARED = 0xEEEEEE; // bright white — compounds in 2+ samples

function _computeOverlay() {
    const keggRenderer = MC.scene.keggRenderer;
    const project = MC.data.currentProject;
    if (!keggRenderer || !project?.children?.length) return;

    // Extract per-sample reaction sets
    const sampleOverlays = [];
    const col = new THREE.Color();

    for (let s = 0; s < project.children.length; s++) {
        const child = project.children[s];
        const data = child.children?.[0]?.data;
        if (!Array.isArray(data)) continue;
        // No reactions of its own (a species KEGG has no genome of): its nearest relative's,
        // named as such (docs/metacube-model-contract.md §8)
        const relative = data.length ? null : child.children[0].organism?.relative;

        // Collect reaction IDs from this sample (strip EC suffix: "R00014(1.2.4.1)" → "R00014")
        const reactions = new Set();
        for (const row of data) {
            const raw = row[2]; // [pathway, enzyme, reaction, ...]
            if (!raw || typeof raw !== 'string') continue;
            const m = raw.match(/^(R\d{5})/);
            if (m) reactions.add(m[1]);
        }
        for (const rxId of relative?.reactions || []) reactions.add(rxId);

        // Cross-reference: reaction → KEGG compounds (substrates + products)
        const compoundIds = new Set();
        for (const rxId of reactions) {
            const entity = entityRegistry.get(rxId);
            if (!entity) continue;
            for (const cid of entity.getRel('has_substrate')) compoundIds.add(cid);
            for (const cid of entity.getRel('has_product'))   compoundIds.add(cid);
        }

        if (compoundIds.size > 0) {
            const own = child.children?.[0]?.name || child.title || `Sample ${s + 1}`;
            const name = relative ? `${relative.name} (nearest of ${own}, its ${relative.rank})` : own;
            col.setHex(OVERLAY_PALETTE[s % OVERLAY_PALETTE.length]);
            sampleOverlays.push({ name, compoundIds, color: col.clone() });
        }
    }

    if (sampleOverlays.length === 0) {
        keggRenderer.clearOverlay();
        return;
    }

    const sharedColor = new THREE.Color(OVERLAY_SHARED);
    keggRenderer.setOverlay(sampleOverlays, sharedColor);
}

// ============================================================================
// VENN / N-SAMPLE OVERLAP ENGINE
// ============================================================================

// The Venn's boxes by default, one per level, by N - k: the box of the reactions
// in all N samples first (the innermost), then in ≥ N-1 … in ≥ 1 (all of them)
const VENN_LAYER_COLORS = [
    0xff4444, // in all N (red)
    0xff8844, // in ≥ N-1 (orange)
    0xffcc44, // in ≥ N-2 (yellow)
    0x44cc88, // in ≥ N-3 (green)
    0x4488ff, // in ≥ N-4 (blue): in ≥ 1 with 5 samples
    0xaa44ff, // in ≥ N-5 (purple)
    0x44cccc, // in ≥ N-6 (cyan)
    0xff44aa, // in ≥ N-7 and below (magenta)
];

/**
 * A Venn level's colour: the one picked in its legend (Venn / Multi-sample >
 * Levels, kept with the project), else its default.
 * @param {number} i - The level, N - k (0: in all N)
 * @returns {string} '#rrggbb'
 */
function _vennLevelColor(i) {
    return MC.ui.venn.colors?.[i]
        || '#' + VENN_LAYER_COLORS[Math.min(i, VENN_LAYER_COLORS.length - 1)].toString(16).padStart(6, '0');
}

/** Single authoritative predicate: Venn analysis is active */
function _isVennActive() {
    return MC.ui.venn.enabled === true && MC.ui.venn._membership !== null;
}

/**
 * Compute Venn membership from MC.data.currentProject.
 * Returns null if fewer than 2 samples selected.
 *
 * @returns {{ byDegree: Map<k, Set<string>>, bySignature: Map<string, {reactions: Set<string>, samples: string[]}>,
 *             sampleNames: Map<string, string>, N: number, allReactions: Set<string>,
 *             nonEmptySignatures: Array<{sig: string, k: number, samples: string[], reactions: Set<string>}> }}
 */
function _computeVennMembership() {
    const project = MC.data.currentProject;
    if (!project?.children?.length) { MC.ui.venn._membership = null; return null; }

    const venn = MC.ui.venn;
    const selected = venn.selectedSamples;
    if (!selected || selected.length < 2) { venn._membership = null; return null; }

    const selectedSet = new Set(selected);

    // Per-sample reaction sets (unique by R-number)
    const sampleReactions = new Map(); // sampleId → Set<reactionId>
    const sampleNames = new Map();     // sampleId → display name

    for (const child of project.children) {
        const sampleId = child.id || child.key;
        if (!selectedSet.has(sampleId)) continue;

        const data = child.children?.[0]?.data;
        if (!Array.isArray(data)) continue;

        const rxSet = new Set();
        for (const row of data) {
            const rxRaw = row[2];
            if (!rxRaw || typeof rxRaw !== 'string') continue;
            const m = rxRaw.match(/^(R\d{5})/);
            if (m) rxSet.add(m[1]);
        }
        sampleReactions.set(sampleId, rxSet);
        sampleNames.set(sampleId, child.children?.[0]?.name || child.title || sampleId);
    }

    const N = sampleReactions.size;
    if (N < 2) { MC.ui.venn._membership = null; return null; }

    // Collect all reactions across selected samples
    const allReactions = new Set();
    for (const rxSet of sampleReactions.values()) {
        for (const rx of rxSet) allReactions.add(rx);
    }

    // Compute membership signature for each reaction
    // Signature = sorted list of sample IDs that contain this reaction
    const reactionSignatures = new Map(); // reactionId → sorted sampleId[]
    const sampleIds = [...sampleReactions.keys()];

    for (const rx of allReactions) {
        const memberOf = [];
        for (const sid of sampleIds) {
            if (sampleReactions.get(sid).has(rx)) memberOf.push(sid);
        }
        reactionSignatures.set(rx, memberOf);
    }

    // Group by degree (k) and exact signature
    const byDegree = new Map();    // k → Set<reactionId>
    const bySignature = new Map(); // sigString → { reactions: Set, samples: string[] }

    for (const [rx, members] of reactionSignatures) {
        const k = members.length;
        if (!byDegree.has(k)) byDegree.set(k, new Set());
        byDegree.get(k).add(rx);

        const sigStr = members.join('+');
        if (!bySignature.has(sigStr)) {
            bySignature.set(sigStr, { reactions: new Set(), samples: members });
        }
        bySignature.get(sigStr).reactions.add(rx);
    }

    // Build non-empty signatures sorted by degree desc, then alphabetically
    const nonEmptySignatures = [];
    for (const [sig, data] of bySignature) {
        nonEmptySignatures.push({
            sig,
            k: data.samples.length,
            samples: data.samples,
            reactions: data.reactions,
        });
    }
    nonEmptySignatures.sort((a, b) => b.k - a.k || a.sig.localeCompare(b.sig));

    const result = { byDegree, bySignature, sampleNames, N, allReactions, nonEmptySignatures, sampleReactions };
    MC.ui.venn._membership = result;
    return result;
}

/**
 * Get filtered rows for the current Venn selection.
 * Called by the geometry builder when Venn mode is active.
 * Returns { rows: Array<[pathway, ec, reactionId]>, filteredReactions: Set<string> } or null.
 */
function _getVennFilteredRows() {
    const venn = MC.ui.venn;
    if (!venn.enabled) return null;

    const mem = venn._membership || _computeVennMembership();
    if (!mem) return null;

    const { byDegree, bySignature, N } = mem;
    let targetReactions = new Set();

    switch (venn.mode) {
        case 'core':
            targetReactions = byDegree.get(N) || new Set();
            break;
        case 'unique':
            targetReactions = byDegree.get(1) || new Set();
            break;
        case 'exactK': {
            const k = Math.min(Math.max(1, venn.k), N);
            targetReactions = byDegree.get(k) || new Set();
            break;
        }
        case 'atLeastK': {
            const k = Math.min(Math.max(1, venn.k), N);
            for (let i = k; i <= N; i++) {
                const set = byDegree.get(i);
                if (set) for (const rx of set) targetReactions.add(rx);
            }
            break;
        }
        case 'exact': {
            const sigData = bySignature.get(venn.exactCombo);
            if (sigData) targetReactions = sigData.reactions;
            break;
        }
        default:
            targetReactions = mem.allReactions;
    }

    if (targetReactions.size === 0) return { rows: [], filteredReactions: targetReactions };

    // Collect matching rows from ALL samples (showing pathway context)
    const project = MC.data.currentProject;
    const rows = [];
    const selectedSet = new Set(venn.selectedSamples);
    const seenPair = new Set();

    for (const child of project.children) {
        const sampleId = child.id || child.key;
        if (!selectedSet.has(sampleId)) continue;

        const data = child.children?.[0]?.data;
        if (!Array.isArray(data)) continue;

        for (const row of data) {
            const rxRaw = row[2];
            if (!rxRaw) continue;
            const m = rxRaw.match(/^(R\d{5})/);
            if (!m || !targetReactions.has(m[1])) continue;
            // Dedup by pathway+reaction
            const key = `${row[0]}|${m[1]}`;
            if (!seenPair.has(key)) {
                seenPair.add(key);
                rows.push(row);
            }
        }
    }

    return { rows, filteredReactions: targetReactions };
}

MC.functions.getVennFilteredRows = _getVennFilteredRows;
MC.functions.computeVennMembership = _computeVennMembership;

// ── Venn derived layout — single owner of all Venn spatial state ─────────

/**
 * _revertVennLayout() — sole authority for removing all Venn-derived visuals.
 * Clears: bounding volumes, per-instance vennPositions, _derivedXZ, line state.
 * After calling, a canonical rebuildGeometry() restores the normal layout.
 */
function _revertVennLayout() {
    const venn = MC.ui.venn;
    // Remove bounding volume meshes
    for (const mesh of venn._boundingVolumes) {
        mesh.parent?.remove(mesh);
        mesh.geometry?.dispose();
        mesh.material?.dispose();
    }
    venn._boundingVolumes = [];
    _removePetalLabels();
    // Clear derived position lookups and spatial metadata
    venn._derivedXZ = null;
    venn._bandBounds = null;
    venn._vennPitch = null;
    venn._vennCenter = null;
    venn._maxOuterR = null;
    venn._flowerGroups = null;
    venn._flowerSamples = null;
    venn._flowerPetals = null;
    // Clear per-instance derived positions
    if (MC.scene.allReactionsInstancesMeshes) {
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) delete obj.userData.vennPositions;
        });
    }
}

// ── The Venn flower's petals (Kaveh 2026-11-02: "Tilted petals, all exact") ──
// A classic Venn: each sample a petal, a rounded box (a superellipse, |u|^4 + |v/b|^4 ≤ 1)
// turned round the core, all crossing there; every combination of samples has its own
// overlap, and each reaction sits in the overlap of exactly its samples' petals (2 to 5
// samples; more: the rings below). Templates (half-length 1, centre offset, half-width b,
// turned) found by rasterising them: all 2^N − 1 overlaps present.

const _symPetals = (N, b, d, tau) => Array.from({ length: N }, (_, i) => {
    const phi = -Math.PI / 2 + (2 * Math.PI * i) / N;
    return { cx: d * Math.cos(phi), cz: d * Math.sin(phi), rot: phi + tau, b };
});
// Every template's combinations are each ONE region, one piece (Kaveh 2026-11-02: "One piece
// each, rounded boxes"), checked by rasterising (4-neighbour pieces, specks under 0.01% aside)
const _deg = (d) => (d * Math.PI) / 180;
const PETAL_TEMPLATES = {
    2: [_symPetals(2, 0.85, 0.35, Math.PI / 3)],
    3: [_symPetals(3, 0.8, 0.4, Math.PI / 2)],
    // No symmetric 4-set Venn exists: two pairs mirrored about the middle, turned ±45° (as the classic 4-ellipse one)
    4: [[
        { cx: -0.4, cz: -0.1, rot: _deg(135), b: 0.5 },
        { cx: -0.1, cz: 0.18, rot: _deg(135), b: 0.5 },
        { cx: 0.1, cz: 0.18, rot: _deg(45), b: 0.5 },
        { cx: 0.4, cz: -0.1, rot: _deg(45), b: 0.5 },
    ]],
    // Candidates: the one giving the data's overlaps their room in the smallest flower is taken
    5: [[0.6, 0.2, 39], [0.6, 0.2, 42], [0.55, 0.25, 27], [0.55, 0.25, 30], [0.55, 0.25, 24]]
        .map(([b, d, t]) => _symPetals(5, b, d, _deg(t))),
};
const PETAL_MARGIN = 0.35;   // cells a reaction keeps from any petal's edge: its cube stays in its overlap
const PETAL_MIN_PITCH = 1.2; // the cubes' spacing at least (unit cubes): the flower may reach past the grid
let _petalCache = null;      // the last sizing, by its groups' overlaps and sizes (a filter reuses it)

/** The petals (bits) holding the point (x, z), in cells */
function _petalMask(petals, x, z) {
    let mask = 0;
    for (let i = 0; i < petals.length; i++) {
        const p = petals[i];
        const dx = x - p.cx;
        const dz = z - p.cz;
        const u = (dx * p.cos + dz * p.sin) / p.a;
        const v = (dz * p.cos - dx * p.sin) / p.bw;
        if (u * u * u * u + v * v * v * v <= 1) mask |= 1 << i;
    }
    return mask;
}

/** A template at scale s (cells: a petal's half-length) */
const _petalsAt = (template, s) => template.map((t) => ({
    cx: t.cx * s, cz: t.cz * s, a: s, bw: t.b * s, rot: t.rot, cos: Math.cos(t.rot), sin: Math.sin(t.rot),
}));
const _petalsReach = (petals) => Math.max(...petals.map((p) => Math.hypot(p.cx, p.cz) + p.a));

/**
 * Each overlap's room: its lattice cells (integer x, z) PETAL_MARGIN clear of every petal's edge,
 * its largest connected piece of them (4-neighbours), so its group is one cluster
 * @returns {Map<number, number[][]>} petal bits → cells
 */
function _petalCells(petals) {
    const R = Math.ceil(_petalsReach(petals));
    const W = 2 * R + 1;
    const e = PETAL_MARGIN;
    const grid = new Int32Array(W * W);
    for (let z = -R; z <= R; z++) {
        for (let x = -R; x <= R; x++) {
            const m = _petalMask(petals, x, z);
            if (!m || _petalMask(petals, x - e, z - e) !== m || _petalMask(petals, x + e, z - e) !== m
                || _petalMask(petals, x - e, z + e) !== m || _petalMask(petals, x + e, z + e) !== m) continue;
            grid[(z + R) * W + (x + R)] = m;
        }
    }
    const seen = new Uint8Array(W * W);
    const cells = new Map();
    for (let i = 0; i < grid.length; i++) {
        const m = grid[i];
        if (!m || seen[i]) continue;
        const piece = [];
        const stack = [i];
        seen[i] = 1;
        while (stack.length) {
            const q = stack.pop();
            const x = q % W;
            const y = (q / W) | 0;
            piece.push([x - R, y - R]);
            for (const n of [x + 1 < W ? q + 1 : -1, x > 0 ? q - 1 : -1, y + 1 < W ? q + W : -1, y > 0 ? q - W : -1]) {
                if (n >= 0 && !seen[n] && grid[n] === m) {
                    seen[n] = 1;
                    stack.push(n);
                }
            }
        }
        if (piece.length > (cells.get(m)?.length || 0)) cells.set(m, piece);
    }
    return cells;
}

/**
 * A template sized for the groups: estimated from its overlaps' areas (a fine sampling), then
 * grown till every overlap holds its group, a cell per reaction
 * @returns {{petals: Object[], cells: Map, reach: number}|null} null: an overlap it lacks
 */
function _petalSizing(template, groups) {
    const FINE = 40;
    const finePetals = _petalsAt(template, FINE);
    const R = Math.ceil(_petalsReach(finePetals));
    const fine = new Map();
    for (let z = -R; z <= R; z++) {
        for (let x = -R; x <= R; x++) {
            const m = _petalMask(finePetals, x, z);
            if (m) fine.set(m, (fine.get(m) || 0) + 1);
        }
    }
    let scale = 2;
    for (const g of groups) {
        const area = fine.get(g.mask);
        if (!area) return null;
        scale = Math.max(scale, FINE * Math.sqrt(g.reactions.length / area));
    }
    for (let tries = 0; tries < 100; tries++, scale *= 1.04) {
        const petals = _petalsAt(template, scale);
        const cells = _petalCells(petals);
        if (groups.every((g) => (cells.get(g.mask)?.length || 0) >= g.reactions.length)) {
            return { petals, cells, reach: _petalsReach(petals) };
        }
    }
    return null;
}

/**
 * The flower's petals: the offsets (cells, from the centre) of every reaction of the samples
 * picked, from their full membership (a filter does not move them), each in the overlap of
 * exactly its samples' petals; the petals sized so every overlap holds its reactions, each
 * reaction a cell of its own, its group's nearest its overlap's middle.
 * @param {Object} mem - _computeVennMembership's
 * @param {Map<string, number>} canonIdx - a reaction's place in the canonical order
 * @param {Map<string, number[]>} out - reaction → [dx, dz], filled
 * @returns {number|null} The flower's outer radius in cells; null beyond 5 samples (the rings then)
 */
function _petalOffsets(mem, canonIdx, out) {
    const N = mem.N;
    if (!PETAL_TEMPLATES[N]) return null;
    const order = [...mem.sampleNames.keys()];
    const groups = mem.nonEmptySignatures.filter((e) => e.reactions.size).map((e) => ({
        mask: e.samples.reduce((m, s) => m | (1 << order.indexOf(s)), 0),
        reactions: [...e.reactions].sort((a, b) => (canonIdx.get(a) ?? 0) - (canonIdx.get(b) ?? 0)),
    }));

    // The template giving the groups their room in the smallest flower (kept while they stay the same)
    const key = `${N}|${groups.map((g) => `${g.mask}:${g.reactions.length}`).sort().join(',')}`;
    if (_petalCache?.key !== key) {
        let best = null;
        for (const template of PETAL_TEMPLATES[N]) {
            const fit = _petalSizing(template, groups);
            if (fit && (!best || fit.reach < best.reach)) best = fit;
        }
        if (!best) return null;
        _petalCache = { key, ...best };
    }
    const { petals, cells } = _petalCache;

    // Each group one cluster in its overlap, round: grown from the cell nearest its middle, a
    // neighbouring cell at a time, the one nearest that seed first
    for (const g of groups) {
        const own = cells.get(g.mask);
        const mx = own.reduce((s, c) => s + c[0], 0) / own.length;
        const mz = own.reduce((s, c) => s + c[1], 0) / own.length;
        const seed = own.reduce((best, c) => (Math.hypot(c[0] - mx, c[1] - mz) < Math.hypot(best[0] - mx, best[1] - mz) ? c : best));
        const d2 = (c) => (c[0] - seed[0]) ** 2 + (c[1] - seed[1]) ** 2;
        const free = new Map(own.map((c) => [`${c[0]},${c[1]}`, c]));
        free.delete(`${seed[0]},${seed[1]}`);
        const frontier = [seed];
        const order = [];
        while (order.length < g.reactions.length && frontier.length) {
            let near = 0;
            for (let i = 1; i < frontier.length; i++) if (d2(frontier[i]) < d2(frontier[near])) near = i;
            const [x, z] = frontier.splice(near, 1)[0];
            order.push([x, z]);
            for (const key of [`${x + 1},${z}`, `${x - 1},${z}`, `${x},${z + 1}`, `${x},${z - 1}`]) {
                const c = free.get(key);
                if (!c) continue;
                free.delete(key);
                frontier.push(c);
            }
        }
        g.reactions.forEach((rx, i) => out.set(rx, order[i]));
    }
    MC.ui.venn._flowerPetals = petals.map((p, i) => ({ ...p, sample: order[i], name: mem.sampleNames.get(order[i]) || order[i] }));
    return _petalCache.reach;
}

// ── The Venn flower beyond 5 samples ("Rings and petals", Kaveh 2026-11-02) ──
// Each exact combination of samples (a signature) keeps its reactions together, in a disc;
// the core (in all N) in the middle; around it a ring per number of samples sharing, fewer
// farther out; each group toward the samples it holds (sample i's petal at angle 2πi/N, a
// group at the mean of its samples' directions); a sample's own reactions at its petal's tip.
// Pathways stay on Y (contract §6, docs/metacube-model-contract.md).

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const FLOWER_SPIRAL = 1 / Math.sqrt(Math.PI); // a sunflower spiral, one cell per reaction
const FLOWER_GAP = 1.5;                       // cells between two discs

/**
 * The flower's offsets (cells, from the centre) of every reaction of the samples picked,
 * from their full membership (a filter does not move them).
 * @param {Object} mem - _computeVennMembership's
 * @param {Map<string, number>} canonIdx - a reaction's place in the canonical order
 * @param {Map<string, number[]>} out - reaction → [dx, dz], filled
 * @returns {number} The flower's outer radius, in cells (its outer discs included)
 */
function _flowerOffsets(mem, canonIdx, out) {
    const N = mem.N;
    const order = [...mem.sampleNames.keys()];
    const angleOf = new Map(order.map((s, i) => [s, -Math.PI / 2 + (2 * Math.PI * i) / N]));
    const groups = [];
    for (const entry of mem.nonEmptySignatures) {
        if (!entry.reactions.size) continue;
        const reactions = [...entry.reactions].sort((a, b) => (canonIdx.get(a) ?? 0) - (canonIdx.get(b) ?? 0));
        let x = 0;
        let z = 0;
        for (const s of entry.samples) {
            x += Math.cos(angleOf.get(s));
            z += Math.sin(angleOf.get(s));
        }
        // Balanced between opposite samples (or the core): its first sample's direction, half a step on
        const angle = Math.hypot(x, z) > 1e-6 ? Math.atan2(z, x) : angleOf.get(entry.samples[0]) + Math.PI / N;
        groups.push({
            sig: entry.sig, k: entry.k, samples: entry.samples, reactions, angle, cx: 0, cz: 0,
            rho: FLOWER_SPIRAL * Math.sqrt(reactions.length) + 0.5,
        });
    }

    // The rings, from the core outwards: far enough to clear the inner ones, long enough for
    // their discs side by side
    const core = groups.find((g) => g.k === N);
    let inner = core ? core.rho : 0;
    for (let k = N - 1; k >= 1; k--) {
        const ring = groups.filter((g) => g.k === k).sort((a, b) => a.angle - b.angle);
        if (!ring.length) continue;
        const widest = Math.max(...ring.map((g) => g.rho));
        const around = ring.reduce((sum, g) => sum + 2 * g.rho + FLOWER_GAP, 0);
        const R = Math.max(inner + FLOWER_GAP + widest, around / (2 * Math.PI));
        _spreadOnRing(ring, R);
        for (const g of ring) {
            g.cx = R * Math.cos(g.angle);
            g.cz = R * Math.sin(g.angle);
        }
        inner = R + widest;
    }

    // Each group's reactions on a sunflower spiral around its centre
    let extent = 0;
    for (const g of groups) {
        g.reactions.forEach((rx, i) => {
            const r = FLOWER_SPIRAL * Math.sqrt(i + 0.5);
            const t = i * GOLDEN_ANGLE;
            out.set(rx, [g.cx + r * Math.cos(t), g.cz + r * Math.sin(t)]);
        });
        extent = Math.max(extent, Math.hypot(g.cx, g.cz) + g.rho);
    }
    MC.ui.venn._flowerGroups = groups.map(({ reactions, ...g }) => ({ ...g, size: reactions.length }));
    MC.ui.venn._flowerSamples = order.map((id) => ({ id, name: mem.sampleNames.get(id) || id, angle: angleOf.get(id) }));
    return extent;
}

/** A ring's discs (sorted by angle) pushed apart along it until none meet, each near its own angle */
function _spreadOnRing(ring, R) {
    if (ring.length < 2) return;
    for (let pass = 0; pass < 500; pass++) {
        let moved = false;
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            const apart = b.angle - a.angle + (i === ring.length - 1 ? 2 * Math.PI : 0);
            const short = (a.rho + b.rho + FLOWER_GAP) / R - apart;
            if (short > 1e-9) {
                a.angle -= short / 2;
                b.angle += short / 2;
                moved = true;
            }
        }
        if (!moved) break;
    }
}

/**
 * _applyVennLayout() — repositions reaction instances into concentric shells
 * using Chebyshev-radius ordering from a shared center.
 *
 * Algorithm:
 *  1. Generate a pool of integer (X,Z) cells ordered by Chebyshev distance
 *     from a center point (spiral outward).
 *  2. Group reactions by degree (N first → 1 last).
 *  3. Assign cells to each degree group in order. Degree-N gets the innermost
 *     cells, degree-1 gets the outermost.
 *  4. Within a degree, reactions keep canonical sort order for determinism.
 *
 * Result: no degree-(k-1) reaction is more central than any degree-k reaction.
 * Cumulative >=k bounding volumes are honest nested containers.
 *
 * Canonical MC.data.allReactionsXZ is never mutated.
 */
function _applyVennLayout() {
    if (!_isVennActive()) return;
    _revertVennLayout(); // clean before applying

    const venn = MC.ui.venn;
    const mem = venn._membership;
    const { byDegree, N } = mem;

    const xScale = MC.settings.currentScaleX || 1;
    const yScale = MC.settings.currentScaleY || 1;
    const zScale = MC.settings.currentScaleZ || 1;

    const scene = updateRender.mainScene;
    if (!scene) return;

    // ── 1. Build reaction → degree map ─────────────────────────
    const rxDegreeMap = new Map();
    for (const [k, rxSet] of byDegree) {
        for (const rx of rxSet) rxDegreeMap.set(rx, k);
    }

    // ── 2. Sort into degree groups (N→1), full membership ──────
    const canonIdx = new Map();
    (MC.data.uniqueReactions || []).forEach((rx, i) => canonIdx.set(rx, i));

    const degreeGroups = [];
    for (let k = N; k >= 1; k--) {
        const rxSet = byDegree.get(k);
        if (!rxSet || rxSet.size === 0) continue;
        const sorted = [...rxSet];
        sorted.sort((a, b) => (canonIdx.get(a) || 0) - (canonIdx.get(b) || 0));
        degreeGroups.push({ k, reactions: sorted });
    }
    if (degreeGroups.length === 0) return;

    // ── 3. Offsets (dx,dz) in cells from (0,0): the flower's (rings and petals, Kaveh
    //    2026-11-02, _flowerOffsets), or the nested in ≥ k bands' Chebyshev cells, their band
    //    boundaries kept for the concentric volumes (algorithm unchanged from A.1.3)
    const derivedOffsets = new Map();
    const bandBounds = new Map();
    let nextStartR = 0;
    const flower = venn.layout !== 'nested';
    const flowerExtent = flower
        ? _petalOffsets(mem, canonIdx, derivedOffsets) ?? _flowerOffsets(mem, canonIdx, derivedOffsets)
        : 0;

    for (const group of flower ? [] : degreeGroups) {
        const startR = nextStartR;
        let assigned = 0;
        let r = startR;

        while (assigned < group.reactions.length) {
            const ring = [];
            if (r === 0) {
                ring.push({ x: 0, z: 0 });
            } else {
                for (let x = -r; x <= r; x++) ring.push({ x, z: -r });
                for (let z = -r + 1; z <= r; z++) ring.push({ x: r, z });
                for (let x = r - 1; x >= -r; x--) ring.push({ x, z: r });
                for (let z = r - 1; z >= -r + 1; z--) ring.push({ x: -r, z });
            }

            const remaining = group.reactions.length - assigned;
            const take = Math.min(remaining, ring.length);

            if (take < ring.length) {
                for (let i = 0; i < take; i++) {
                    const ci = Math.floor(i * ring.length / take);
                    derivedOffsets.set(group.reactions[assigned + i], [ring[ci].x, ring[ci].z]);
                }
            } else {
                for (let i = 0; i < take; i++) {
                    derivedOffsets.set(group.reactions[assigned + i], [ring[i].x, ring[i].z]);
                }
            }
            assigned += take;
            r++;
        }
        bandBounds.set(group.k, { startR, endR: r - 1 });
        nextStartR = r;
    }

    // ── 4. Compute fitting pitch and convert to raw grid coords ──
    //
    //    Spaces (see contract §6):
    //      Visual normalised: visX = rawX, visZ = rawZ × autoScaleZ.
    //        Grid visual footprint ≈ W × W (square after auto-normalisation).
    //      Raw grid (storage): rawX = visX, rawZ = visZ / autoScaleZ.
    //      Scene: sceneX = rawX × currentScaleX, sceneZ = rawZ × currentScaleZ.
    //
    //    A common pitch in visual space gives isotropic X/Z BEFORE user scaling.
    //    User anisotropy (independent X/Y/Z sliders) is preserved intentionally.
    const W = updateRender.gridRes + 1;   // 101
    const H = MC.data.gridH || 1;
    const autoZ = MC.data.autoScaleZ || 1;
    const visW = W;
    const visH = H * autoZ;
    const maxOuterR = Math.max(nextStartR - 1, 0);

    const CONTAINER_MARGIN = 4; // visual units reserved for container padding
    const usable = Math.min(visW, visH) - CONTAINER_MARGIN * 2;
    // The layout's width in cells: the nested bands' 2R + 1, the flower's outer diameter; the petals
    // keep their cubes apart (PETAL_MIN_PITCH), the flower reaching past the grid if need be
    const denom = flower ? 2 * flowerExtent : 2 * maxOuterR + 1;
    const minPitch = flower && venn._flowerPetals ? PETAL_MIN_PITCH : 0.5;
    const pitch = denom > 0 ? Math.max(usable / denom, minPitch) : 1;

    // Grid centre in raw coords
    const rawCX = W / 2;
    const rawCZ = H / 2;

    // ── 5. Convert offsets → raw grid coords stored in derivedXZ ──
    //    rawX = rawCX + dx × pitch  (pitch in visual X = raw X units)
    //    rawZ = rawCZ + dz × pitch / autoZ  (visual→raw Z conversion)
    const derivedXZ = new Map();
    for (const [rx, [dx, dz]] of derivedOffsets) {
        derivedXZ.set(rx, [rawCX + dx * pitch, rawCZ + dz * pitch / autoZ]);
    }
    venn._derivedXZ = derivedXZ;
    venn._bandBounds = bandBounds;
    venn._vennPitch = pitch;
    venn._vennCenter = { rawX: rawCX, rawZ: rawCZ };
    venn._maxOuterR = maxOuterR;

    // ── 6. Remap instance matrices — preserve Y (pathway), replace X/Z ──
    const obj3d = new THREE.Object3D();
    MC.scene.allReactionsInstancesMeshes.traverse(im => {
        if (!im.isInstancedMesh || !im.userData?.rxIdList) return;
        const rxIdList = im.userData.rxIdList;
        const basePositions = im.userData.basePositions;
        if (!basePositions) return;
        const vennPositions = [];

        for (let i = 0; i < im.count; i++) {
            const rx = rxIdList[i];
            const newXZ = derivedXZ.get(rx);
            if (newXZ) {
                const [nx, nz] = newXZ;
                const baseY = basePositions[i].y;
                vennPositions.push(new THREE.Vector3(nx, baseY, nz));
                obj3d.position.set(nx * xScale, baseY * yScale, nz * zScale);
                obj3d.quaternion.set(0, 0, 0, 1);
                obj3d.scale.set(1, 1, 1);
                obj3d.updateMatrix();
                im.setMatrixAt(i, obj3d.matrix);
            } else {
                vennPositions.push(basePositions[i].clone());
            }
        }
        im.userData.vennPositions = vennPositions;
        im.instanceMatrix.needsUpdate = true;
    });

    // ── 7. Reposition connector lines to match derived X/Z ──
    //    Lines are stored in raw coords; the group scale (currentScale*) converts.
    for (const linesObj of (MC.scene.allReactionsLines?.children || [])) {
        if (!linesObj.isLine) continue;
        const posAttr = linesObj.geometry?.getAttribute('position');
        const lineRxIds = linesObj.userData?.rxIdList;
        if (!posAttr || !lineRxIds) continue;
        const positions = posAttr.array;
        for (let seg = 0; seg < lineRxIds.length; seg++) {
            const rx = lineRxIds[seg];
            const newXZ = derivedXZ.get(rx);
            if (!newXZ) continue;
            const [nx, nz] = newXZ;
            const vi = seg * 6;
            positions[vi + 0] = nx;
            positions[vi + 2] = nz;
            positions[vi + 3] = nx;
            positions[vi + 5] = nz;
        }
        posAttr.needsUpdate = true;
    }

    // ── 8. Update pathway planes to Venn-derived reaction footprints ──
    //
    //    R1 fix: build the pathway→reaction map from SELECTED SAMPLES ONLY,
    //    not the global pathwayToReactionsMap (which includes unselected samples).
    //    A reaction in derivedXZ proves it is in the selected spectrum; it does
    //    NOT prove every (pathway, reaction) association comes from selected data.
    //
    //    Uses the full selected spectrum (all derivedXZ) regardless of the
    //    current display filter, so planes do not shrink when only the filter changes.
    //
    //    R3 fix: glyph margin and minimum span are expressed in visual-normalised
    //    units (pitch/2), then converted to raw via the actual geometry dimensions
    //    (W for X, H for Z).  This prevents a single-reaction pathway from
    //    receiving a 1-raw-Z-unit plate (= autoScaleZ visual units) at H ≪ W.
    if (MC.scene.allPathwaysMesh && MC.scene.pathwaysTransforms) {
        const pwMesh = MC.scene.allPathwaysMesh;
        const dummy = new THREE.Object3D();
        const names = MC.data.allPathwaysNames || [];

        // ── R1: selected-spectrum pathway → reaction associations ──
        const selectedSet = new Set(MC.ui.venn.selectedSamples);
        const selectedPwRx = {}; // pw → Set<normalised rxId>
        for (const child of (MC.data.currentProject?.children || [])) {
            const sampleId = child.id || child.key;
            if (!selectedSet.has(sampleId)) continue;
            const data = child.children?.[0]?.data;
            if (!Array.isArray(data)) continue;
            for (const row of data) {
                const pw = row[0];
                if (!pw || pw.startsWith('unknown')) continue;
                const rxRaw = row[2];
                if (!rxRaw) continue;
                const m = rxRaw.match(/^(R\d{5})/);
                if (!m) continue;
                const rxN = m[1];
                if (!derivedXZ.has(rxN)) continue;
                (selectedPwRx[pw] ||= new Set()).add(rxN);
            }
        }

        // ── R3: glyph margin in raw units ──
        //    Reaction glyphs are BoxGeometry(1,1,1) — half-extent 0.5 visual units.
        //    Use 1.0 visual units per side (contains the cube + breathing room).
        //    Fixed in visual space, NOT proportional to pitch — a single-reaction
        //    pathway gets a small plate, not one spanning the entire grid.
        const GLYPH_VIS = 1.0;                         // visual units per side
        const glyphMarginX = GLYPH_VIS;                // raw X = visual X
        const glyphMarginZ = GLYPH_VIS / autoZ;        // raw Z = visual Z / autoZ

        for (let idx = 0; idx < names.length; idx++) {
            const pw = names[idx];
            const rxSet = selectedPwRx[pw];
            const t = MC.scene.pathwaysTransforms[idx];
            if (!t) continue;

            if (!rxSet || rxSet.size === 0) {
                // Pathway absent from selected spectrum — hide plane.
                // Zero scale survives updateReactionsScale/accordion (0 × anything = 0).
                t.scale.set(0, 0, 0);
                dummy.position.set(0, 0, 0);
                dummy.scale.set(0, 0, 0);
                dummy.rotation.set(Math.PI / 2, 0, 0);
                dummy.updateMatrix();
                pwMesh.setMatrixAt(idx, dummy.matrix);
                continue;
            }

            let pMinX = Infinity, pMaxX = -Infinity;
            let pMinZ = Infinity, pMaxZ = -Infinity;
            for (const rx of rxSet) {
                const pos = derivedXZ.get(rx);
                if (!pos) continue;
                if (pos[0] < pMinX) pMinX = pos[0];
                if (pos[0] > pMaxX) pMaxX = pos[0];
                if (pos[1] < pMinZ) pMinZ = pos[1];
                if (pos[1] > pMaxZ) pMaxZ = pos[1];
            }

            // Pad raw span by glyph margin (contains the unit-cube reaction glyphs)
            const paddedSpanX = (pMaxX - pMinX) + 2 * glyphMarginX;
            const paddedSpanZ = (pMaxZ - pMinZ) + 2 * glyphMarginZ;

            const midX = (pMinX + pMaxX) / 2;
            const midZ = (pMinZ + pMaxZ) / 2;
            const scaleX = Math.max(paddedSpanX / W, glyphMarginX * 2 / W);
            const scaleZ = Math.max(paddedSpanZ / H, glyphMarginZ * 2 / H);

            const pathwayY = t.pos.y;

            // Update cached transform (consumed by scale, accordion, labels, highlights)
            t.pos.set(midX, pathwayY, midZ);
            t.scale.set(scaleX, scaleZ, 1);

            // Update visible instance matrix
            dummy.position.set(midX * xScale, pathwayY * yScale, midZ * zScale);
            dummy.rotation.set(Math.PI / 2, 0, 0);
            dummy.scale.set(scaleX * xScale, scaleZ * zScale, 1);
            dummy.updateMatrix();
            pwMesh.setMatrixAt(idx, dummy.matrix);
        }
        pwMesh.instanceMatrix.needsUpdate = true;
    }

    // ── 8b. Refresh bounding caches after Venn remap (R2) ──
    //    Instance matrices and line vertices have moved; Three.js cached bounds
    //    still describe the pre-remap canonical positions.  Picking, frustum
    //    culling and raycasting rely on these bounds.
    {
        // Reaction InstancedMeshes
        if (MC.scene.allReactionsInstancesMeshes) {
            const mat4 = new THREE.Matrix4();
            MC.scene.allReactionsInstancesMeshes.traverse(im => {
                if (!im.isInstancedMesh) return;
                im.boundingBox = null;
                im.boundingSphere = null;
                if (!im.geometry.boundingBox) im.geometry.computeBoundingBox();
                const box = new THREE.Box3();
                for (let i = 0; i < im.count; i++) {
                    im.getMatrixAt(i, mat4);
                    const ib = im.geometry.boundingBox.clone().applyMatrix4(mat4);
                    box.union(ib);
                }
                im.boundingBox = box;
                im.boundingSphere = new THREE.Sphere();
                box.getBoundingSphere(im.boundingSphere);
            });
        }

        // Connector LineSegments
        if (MC.scene.allReactionsLines) {
            MC.scene.allReactionsLines.traverse(obj => {
                if (!obj.isLineSegments || !obj.geometry) return;
                obj.geometry.boundingBox = null;
                obj.geometry.boundingSphere = null;
                obj.geometry.computeBoundingBox();
                obj.geometry.computeBoundingSphere();
            });
        }

        // Pathway InstancedMesh
        if (MC.scene.allPathwaysMesh) {
            const pm = MC.scene.allPathwaysMesh;
            pm.boundingBox = null;
            pm.boundingSphere = null;
            if (!pm.geometry.boundingBox) pm.geometry.computeBoundingBox();
            const mat4 = new THREE.Matrix4();
            const box = new THREE.Box3();
            for (let i = 0; i < pm.count; i++) {
                pm.getMatrixAt(i, mat4);
                const ib = pm.geometry.boundingBox.clone().applyMatrix4(mat4);
                box.union(ib);
            }
            pm.boundingBox = box;
            pm.boundingSphere = new THREE.Sphere();
            box.getBoundingSphere(pm.boundingSphere);
        }
    }

    // ── 9. Create cumulative >=k bounding volumes ──
    _buildVennVolumes();
}

/**
 * A Venn volume (Kaveh 2026-11-02: rounded): a column through the pathways, its plan a rounded
 * rectangle (half-sizes hx, hz; corner radius r, hx = hz = r makes it round), its caps softened
 * by cap; centred on the origin, its height on Y
 * @returns {THREE.BufferGeometry}
 */
function _vennShellGeometry(hx, hz, height, r, cap) {
    cap = Math.max(0, Math.min(cap, hx / 2, hz / 2, height / 4));
    const w = hx - cap;
    const d = hz - cap;
    const c = Math.max(1e-3, Math.min(r - cap, w, d));
    const shape = new THREE.Shape();
    shape.moveTo(-w + c, -d);
    shape.lineTo(w - c, -d);
    shape.absarc(w - c, -d + c, c, -Math.PI / 2, 0, false);
    shape.lineTo(w, d - c);
    shape.absarc(w - c, d - c, c, 0, Math.PI / 2, false);
    shape.lineTo(-w + c, d);
    shape.absarc(-w + c, d - c, c, Math.PI / 2, Math.PI, false);
    shape.lineTo(-w, -d + c);
    shape.absarc(-w + c, -d + c, c, Math.PI, 1.5 * Math.PI, false);
    const depth = Math.max(height - 2 * cap, 0.01);
    const geom = new THREE.ExtrudeGeometry(shape, {
        depth, bevelEnabled: cap > 0, bevelThickness: cap, bevelSize: cap, bevelSegments: 3, curveSegments: 12,
    });
    geom.rotateX(-Math.PI / 2); // extruded up Y, the plan in X/Z
    geom.translate(0, -depth / 2, 0);
    return geom;
}

/**
 * A sample's petal colour: the one picked beside its switch (Venn / Multi-sample, kept with the
 * project), else the palette's, by its place in the project
 * @returns {string} '#rrggbb'
 */
function _vennSampleColor(sampleId) {
    const picked = MC.ui.venn.petalColors?.[sampleId];
    if (picked) return picked;
    const i = Math.max(0, (MC.data.currentProject?.children || []).findIndex((c) => (c.id || c.key) === sampleId));
    return '#' + VENN_LAYER_COLORS[i % VENN_LAYER_COLORS.length].toString(16).padStart(6, '0');
}

/**
 * A petal's column through the pathways: its plan exactly the shape the reactions were placed
 * by (a superellipse, MC.ui.venn._flowerPetals), in the scene; its caps softened by cap
 * @param {Object} p - the petal (cells)
 * @param {Function} toScene - [x, z] cells → [x, z] scene, relative to the petal's centre
 * @returns {THREE.BufferGeometry} Centred on the petal's centre, its height on Y
 */
function _petalGeometry(p, toScene, height, cap) {
    const points = [];
    for (let i = 0; i < 128; i++) {
        const t = (2 * Math.PI * i) / 128;
        const c = Math.cos(t);
        const s = Math.sin(t);
        const u = p.a * Math.sign(c) * Math.sqrt(Math.abs(c));  // |c|^(2/4)
        const v = p.bw * Math.sign(s) * Math.sqrt(Math.abs(s));
        const [x, z] = toScene(u * p.cos - v * p.sin, u * p.sin + v * p.cos);
        // Drawn in by its cap, which the bevel adds back
        const r = Math.hypot(x, z) || 1;
        const k = Math.max(0, r - cap) / r;
        points.push(new THREE.Vector2(x * k, -z * k)); // the shape's y is the plan's −z once stood up
    }
    const depth = Math.max(height - 2 * cap, 0.01);
    const geom = new THREE.ExtrudeGeometry(new THREE.Shape(points), {
        depth, bevelEnabled: cap > 0, bevelThickness: cap, bevelSize: cap, bevelSegments: 3, curveSegments: 1,
    });
    geom.rotateX(-Math.PI / 2);
    geom.translate(0, -depth / 2, 0);
    return geom;
}

/** The flower's petal labels gone (its samples' names) */
function _removePetalLabels() {
    const venn = MC.ui.venn;
    for (const label of venn._petalLabels || []) {
        label.parent?.remove(label);
        label.element?.remove();
    }
    venn._petalLabels = [];
}

/**
 * Build the Venn's volumes, rounded (Kaveh 2026-11-02): the flower's, a column round a group's
 * disc each, coloured by its level, the samples' names at their petals' tips; the nested ones,
 * cumulative >=k rounded boxes, concentric around the grid visual centre, sized by the outermost
 * band radius for each threshold, padded by their rounding so no corner cube pokes out.
 * Callable standalone (from scale hook) or from _applyVennLayout.
 */
function _buildVennVolumes() {
    const venn = MC.ui.venn;
    for (const mesh of venn._boundingVolumes) {
        mesh.parent?.remove(mesh);
        mesh.geometry?.dispose();
        mesh.material?.dispose();
    }
    venn._boundingVolumes = [];
    _removePetalLabels();

    if (!_isVennActive()) return;
    const mem = venn._membership;
    const { N } = mem;
    const bandBounds = venn._bandBounds;
    const pitch = venn._vennPitch;
    const center = venn._vennCenter;
    if (!bandBounds || !pitch || !center) return;

    const xScale = MC.settings.currentScaleX || 1;
    const yScale = MC.settings.currentScaleY || 1;
    const zScale = MC.settings.currentScaleZ || 1;
    const autoZ = MC.data.autoScaleZ || 1;

    const scene = updateRender.mainScene;
    if (!scene) return;

    // Grid centre in scene space
    const sceneCX = center.rawX * xScale;
    const sceneCZ = center.rawZ * zScale;

    // Full Y range from pathway positions
    let globalMinY = Infinity, globalMaxY = -Infinity;
    const pwPos = MC.data.pathwaysPositions;
    if (pwPos) {
        for (const py of Object.values(pwPos)) {
            const sy = py * yScale;
            if (sy < globalMinY) globalMinY = sy;
            if (sy > globalMaxY) globalMaxY = sy;
        }
    }
    if (globalMinY > globalMaxY) { globalMinY = 0; globalMaxY = 10; }
    const sceneCY = (globalMinY + globalMaxY) / 2;

    const shell = (geom, level, k, x, z) => {
        const mat = new THREE.MeshBasicMaterial({
            color: _vennLevelColor(level), transparent: true, opacity: 0.06 + (k / N) * 0.10,
            depthWrite: false, side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.userData.vennLevel = level; // its legend row recolours it
        mesh.position.set(x, sceneCY, z);
        mesh.renderOrder = -10 + k;
        scene.add(mesh);
        venn._boundingVolumes.push(mesh);
    };
    const toSceneX = (cx) => sceneCX + cx * pitch * xScale;
    const toSceneZ = (cz) => sceneCZ + (cz * pitch / autoZ) * zScale;
    const PAD_Y = 1.0;
    const height = Math.max(2, (globalMaxY - globalMinY) + PAD_Y * 2);

    // A sample's name in the MetaCube view's labels, at (x, z) cells, above the planes
    const nameLabel = (name, x, z) => {
        const labels = updateRender.labelsScene;
        if (!labels) return;
        const div = document.createElement('div');
        div.className = 'mc-venn-petal';
        div.textContent = name;
        Object.assign(div.style, {
            padding: '2px 7px', borderRadius: '9px', background: 'rgba(10, 14, 24, 0.75)',
            border: '1px solid rgba(255, 255, 255, 0.25)', color: '#eef', font: "12px/1.3 'Play', sans-serif",
            whiteSpace: 'nowrap', pointerEvents: 'none',
        });
        const label = new CSS2DObject(div);
        label.position.set(toSceneX(x), globalMaxY + PAD_Y * 2, toSceneZ(z));
        labels.add(label);
        venn._petalLabels.push(label);
    };

    // The flower's petals (up to 5 samples): a column each, its plan the petal's shape, its sample's
    // colour; their overlaps brighten; each sample's name beyond its petal's far end
    if (venn.layout !== 'nested' && venn._flowerPetals) {
        for (const p of venn._flowerPetals) {
            const toPetal = (x, z) => [x * pitch * xScale, (z * pitch / autoZ) * zScale];
            const mat = new THREE.MeshBasicMaterial({
                color: _vennSampleColor(p.sample), transparent: true, opacity: 0.09,
                depthWrite: false, side: THREE.DoubleSide,
            });
            const mesh = new THREE.Mesh(_petalGeometry(p, toPetal, height, PAD_Y * 0.8), mat);
            mesh.userData.vennSample = p.sample; // its picker recolours it
            mesh.position.set(toSceneX(p.cx), sceneCY, toSceneZ(p.cz));
            mesh.renderOrder = -10;
            scene.add(mesh);
            venn._boundingVolumes.push(mesh);
            // Its far end: along its length, the end away from the core
            const end = Math.sign(p.cx * p.cos + p.cz * p.sin) || 1;
            const reach = p.a + 3;
            nameLabel(p.name, p.cx + end * reach * p.cos, p.cz + end * reach * p.sin);
        }
        return;
    }

    // The flower beyond 5 samples: a round column per group (its disc and half a cell around), its level's colour
    if (venn.layout !== 'nested' && venn._flowerGroups) {
        for (const g of venn._flowerGroups) {
            const halfVis = (g.rho + 0.5) * pitch;
            const hx = halfVis * xScale;
            const hz = (halfVis / autoZ) * zScale;
            shell(_vennShellGeometry(hx, hz, height, Math.min(hx, hz), PAD_Y * 0.8), N - g.k, g.k,
                toSceneX(g.cx), toSceneZ(g.cz));
        }
        // Each sample's name beyond its own reactions' disc (else the rim)
        const extent = Math.max(0, ...venn._flowerGroups.map((g) => Math.hypot(g.cx, g.cz) + g.rho));
        for (const s of venn._flowerSamples || []) {
            const own = venn._flowerGroups.find((g) => g.k === 1 && g.samples[0] === s.id);
            const angle = own ? Math.atan2(own.cz, own.cx) : s.angle;
            const reach = (own ? Math.hypot(own.cx, own.cz) + own.rho : extent) + 2;
            nameLabel(s.name, reach * Math.cos(angle), reach * Math.sin(angle));
        }
        return;
    }

    // Cumulative >=k: outermost radius = max endR among degrees >= k.
    // Scene half-extents from visual pitch converted through the axis scales.
    for (let k = N; k >= 1; k--) {
        let maxR = -1;
        for (const [deg, bounds] of bandBounds) {
            if (deg >= k && bounds.endR > maxR) maxR = bounds.endR;
        }
        if (maxR < 0) continue;

        // Half-extent in visual space (includes cell centre → +0.5)
        const halfVis = (maxR + 0.5) * pitch;
        // Scene half-extents:  X = halfVis × userScaleX, Z = halfVis × userScaleZ
        //   userScaleX = xScale (= currentScaleX)
        //   userScaleZ = zScale / autoZ  (currentScaleZ = userZ × autoZ)
        const halfSceneX = halfVis * xScale;
        const halfSceneZ = (halfVis / autoZ) * zScale;

        // Proportional padding: half a visual pitch per axis, converted to scene
        const padSceneX = pitch * 0.5 * xScale;
        const padSceneZ = (pitch * 0.5 / autoZ) * zScale;
        const minDim = pitch * 0.5 * Math.min(xScale, zScale / autoZ);
        const hx = Math.max(minDim, halfSceneX * 2 + padSceneX * 2) / 2;
        const hz = Math.max(minDim, halfSceneZ * 2 + padSceneZ * 2) / 2;

        // Rounded corners (a quarter of its smaller side), the box grown by what they would cut
        // off a corner cube: r (1 - 1/√2)
        const r = 0.25 * Math.min(hx, hz);
        const grow = r * (1 - Math.SQRT1_2);
        shell(_vennShellGeometry(hx + grow, hz + grow, height, r, PAD_Y * 0.8), N - k, k, sceneCX, sceneCZ);
    }
}

MC.functions.applyVennLayout = _applyVennLayout;
MC.functions._rebuildVennVolumes = _buildVennVolumes;

// ── Venn lifecycle reset ─────────────────────────────────────────────────────
function _resetVennState() {
    MC.ui.venn.enabled = false;
    MC.ui.venn._membership = null;
    MC.ui.venn._derivedXZ = null;
    MC.ui.venn.selectedSamples = [];
    MC.ui.venn.mode = 'atLeastK'; // every reaction shown when it turns on (Kaveh 2026-11-02)
    MC.ui.venn.k = 1;
    MC.ui.venn.exactCombo = null;
    MC.ui.venn.colors = []; // a project's own (its .mgp): the next one starts from the defaults
    MC.ui.venn.petalColors = {};
    MC.ui.venn.layout = 'flower';
    _revertVennLayout();
    if (MC.ui.vennCtrl) MC.ui.vennCtrl.updateDisplay();
    MC.functions._setVennControlsEnabled?.(false); // its rows greyed, as its switch turned off greys them
    MC.functions._refreshVennLevels?.();
    MC.ui.__wasVennTreeOnce = false;
}

// ── Venn example loader (Legionella, Prochlorococcus) ───────────────────────

/**
 * A Venn example (index.js EXAMPLES, type 'venn'): its asset's strains as the
 * project's samples, each with its organism (KEGG code, NCBI taxon and
 * species: its sampling sites follow it, mc-geo-markers.js), the Venn's
 * samples picked.
 * @param {{label: string, asset: string, title: string}} item - asset: its
 *   file beside this module; title: the project's
 */
async function _loadVennExample({ label, asset, title }) {
    try {
        console.info('[Examples] Loading Venn example:', label);
        _resetVennState();

        const resp = await fetch(new URL(asset, import.meta.url));
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const vennData = await resp.json();

        // Build MCProject with one sample per strain
        const project = new bioModels.MCProject(title);
        for (const strain of vennData.strains) {
            const metagenome = new bioModels.Metagenome(strain.name);
            metagenome.key = metagenome.id; // A7: geometry uses parent.key
            const sample = new bioModels.Sample(strain.name, strain.sourceFile);
            sample.name = strain.name;
            sample.data = strain.rows;
            // Kept in the project's files (docs/metacube-model-contract.md §8)
            if (strain.organism) sample.organism = strain.organism;
            metagenome.children.push(sample);
            project.children.push(metagenome);
        }

        MC.data.currentProject = project;
        entityRegistry.populateFromProject(project);

        // Rebuild FancyTree UI
        const tree = $('#sceneGraphTree').fancytree('getTree');
        const root = tree.getRootNode();
        root.removeChildren();
        tree.reload([{
            title: `scene graph [${project.title}]`,
            key: 'mcproject',
            folder: true, expanded: true, children: [],
            type: 'sceneRoot', icon: false,
        }]);

        // Populate operand dropdowns
        const datasetsOptions = [];
        project.children.forEach(child => {
            datasetsOptions.push([child.id, child.children[0].name]);
        });
        let optionsMarkup = '';
        datasetsOptions.forEach(o => {
            optionsMarkup += `<option value="${o[0]}">${o[1]}</option>`;
        });
        MC.ui.operand_A.innerHTML = optionsMarkup;
        MC.ui.operand_B.innerHTML = optionsMarkup;

        // Default A/B operands
        const allValues = Array.from(MC.ui.operand_A.options).map(o => o.value);
        onA(allValues[0] || '');
        onB(allValues[1] || allValues[0] || '');

        // Add samples to tree
        const mcNode = tree.getNodeByKey('mcproject');
        project.children.forEach(parent => {
            parent.children.forEach(child => {
                const sample = new bioModels.Sample(child.name, '');
                sample.title = `${child.name} (${sample.type})`;
                sample.key = child.key || `${parent.key}|${child.name}`;
                mcNode.addChildren([sample]);
            });
        });

        updateRender.buildGeometry();
        _registerMetaDAGDataset(project.title);

        // Pre-populate Venn sample checkboxes (Venn NOT auto-enabled)
        MC.ui.venn.selectedSamples = project.children.map(c => c.id || c.key);
        if (typeof MC.functions._refreshVennSampleCheckboxes === 'function') {
            MC.functions._refreshVennSampleCheckboxes();
        }

        console.info('[Examples] Venn example loaded:', vennData.strains.length, 'strains');

    } catch (err) {
        console.error('[Examples] Venn example error:', err);
        alert(`Failed to load the ${label} example. See console.`);
    }
}

// ── Venn tree mode (parallels enterBooleanTreeMode / exitBooleanTreeMode) ───

function enterVennTreeMode() {
    MC.ui.__wasVennTreeOnce = true;
    const tree = $('#sceneGraphTree').fancytree('getTree');
    if (!tree) return;

    const root = tree.getRootNode();
    root.removeChildren();
    tree.reload([{
        title: `scene graph [${MC.data.currentProject?.title || 'project'}]`,
        key: 'mcproject',
        folder: true, expanded: true, children: [],
        type: 'sceneRoot', icon: false,
    }]);

    const mem = MC.ui.venn._membership;
    if (!mem) return;

    const mcNode = tree.getNodeByKey('mcproject');
    if (!mcNode) return;

    const venn = MC.ui.venn;
    const vennResult = _getVennFilteredRows();
    if (!vennResult) return;

    // Group filtered rows by pathway
    const grouped = new Map();
    for (const row of vennResult.rows) {
        const pw = row[0];
        const rx = row[2]?.match?.(/^(R\d{5})/)?.[1] || row[2];
        if (!grouped.has(pw)) grouped.set(pw, new Set());
        grouped.get(pw).add(rx);
    }

    // Mode label
    let modeLabel = venn.mode;
    if (venn.mode === 'core') modeLabel = `Core (${mem.N}/${mem.N})`;
    else if (venn.mode === 'unique') modeLabel = 'Unique (1/N)';
    else if (venn.mode === 'exactK') modeLabel = `Exactly ${venn.k}/${mem.N}`;
    else if (venn.mode === 'atLeastK') modeLabel = `At least ${venn.k}/${mem.N}`;
    else if (venn.mode === 'exact') modeLabel = `Exact: ${venn.exactCombo}`;

    const sampleNode = mcNode.addNode({
        title: `Venn: ${modeLabel} (${vennResult.filteredReactions.size} reactions)`,
        key: 'sample|VENN',
        folder: true, expanded: true, type: 'sample', children: [], icon: false,
    });
    sampleNode.data = { isVennResult: true };

    // Pathway IDs for selectElement compatibility
    const idByName = {};
    if (Array.isArray(MC.data.pathwayModels)) {
        for (const m of MC.data.pathwayModels) {
            if (m?.name && m?.id) idByName[m.name] = m.id;
        }
    }

    grouped.forEach((rxSet, pathwayName) => {
        const pathwayUUID = idByName[pathwayName] || pathwayName;
        const pwNode = sampleNode.addNode({
            title: `${pathwayName} (pathway)`,
            key: pathwayUUID,
            folder: true, expanded: true, type: 'pathway', icon: false,
        });
        rxSet.forEach(rxId => {
            const reactionUuid = `${pathwayUUID}|VENN|${rxId}`;
            pwNode.addNode({
                title: rxId,
                key: reactionUuid,
                folder: false, expanded: false, type: 'reaction', icon: false,
            });
        });
    });

    mcNode.setExpanded(true);
    sampleNode.setExpanded(true);
}

function exitVennTreeMode() {
    // Derived-visual cleanup is owned by the caller (_resetVennState or
    // Venn-OFF handler) via _revertVennLayout(). This function only
    // restores the FancyTree and rebuilds canonical geometry.
    const tree = $('#sceneGraphTree').fancytree('getTree');
    if (!tree) return;

    tree.reload([{
        title: `scene graph [${MC.data.currentProject?.title || 'project'}]`,
        key: 'mcproject',
        folder: true, expanded: true, children: [],
        type: 'sceneRoot', icon: false,
    }]);

    const mcNode = tree.getNodeByKey('mcproject');
    if (!mcNode) return;

    if (MC.data.currentProject?.children) {
        MC.data.currentProject.children.forEach(parent => {
            if (!parent.children) return;
            parent.children.forEach(child => {
                mcNode.addChildren([{
                    title: `${child.name || child.title} (sample)`,
                    key: child.key || `${parent.key}|${child.name}`,
                    folder: true, expanded: false, type: 'sample', children: [], icon: false,
                }]);
            });
        });
    }

    mcNode.setExpanded(true);
    // Canonical rebuild restores normal geometry after _revertVennLayout cleared derived state
    updateRender.rebuildGeometry();
}

/**
 * Main Venn refresh: normalization → membership → geometry → layout → UI sync.
 * Correct sequence per A1/A2/A3 requirements.
 */
function _refreshVennUI() {
    if (!MC.ui.venn.enabled) return;

    const venn = MC.ui.venn;

    // --- Pre-membership normalization ---
    // Deduplicate selectedSamples
    venn.selectedSamples = [...new Set(venn.selectedSamples)];
    const N = venn.selectedSamples.length;

    // Clamp k to valid N-based bounds
    if (venn.k > N) venn.k = Math.max(1, N);
    if (venn.k < 1) venn.k = 1;

    // Insufficient selection: clear and return
    if (N < 2) {
        venn._membership = null;
        _revertVennLayout();
        if (MC.ui.__wasVennTreeOnce) exitVennTreeMode();
        if (typeof MC.functions._refreshVennComboDropdown === 'function') {
            MC.functions._refreshVennComboDropdown();
        }
        return;
    }

    // --- Compute NEW membership ---
    _computeVennMembership();

    // --- Post-membership normalization ---
    const mem = venn._membership;
    if (!mem) return;

    // Normalize mode/exactCombo against NEW membership
    if (venn.mode === 'exact') {
        if (!venn.exactCombo || !mem.bySignature.has(venn.exactCombo)) {
            // Fall back to first available signature
            const first = mem.nonEmptySignatures[0];
            venn.exactCombo = first ? first.sig : null;
        }
    }

    // Re-clamp k against actual N (membership may have fewer valid samples)
    if (venn.k > mem.N) venn.k = mem.N;

    // --- Rebuild and layout ---
    // rebuildGeometry() invokes MC.functions.applyVennLayout via its hook
    // when Venn is active, so no explicit _applyVennLayout() call needed.
    updateRender.rebuildGeometry();
    enterVennTreeMode();

    // --- Sync controls ---
    if (typeof MC.functions._refreshVennComboDropdown === 'function') {
        MC.functions._refreshVennComboDropdown();
    }
}

// Window action handlers (menu UI created in createMenuBar)
const _windowActions = {
    sceneGraph() {
        const dlg = MC.ui.ui._dialog;
        if (dlg && !dlg.isOpen()) dlg.open();
    }
};

// ── MetaCube > Create > Organism (mc-organism-panel.js) ─────────────────────

/**
 * An organism added to the open project (MetaCube > Create > Organism): a
 * sample of its own holding its rows (none: a blank organism, its
 * metabolisms to come) and its organism (docs/metacube-model-contract.md §8),
 * shown in the MetaDAG view, the Outliner, the Boolean operands and the
 * Venn's samples; its species' points follow (mc-geo-markers.js).
 * @param {{name: string, organism?: Object, rows?: string[][]}} added
 * @returns {Object} The sample
 */
export function addOrganism({ name, organism = null, rows = [] }) {
    const project = MC.data.currentProject;
    const metagenome = new bioModels.Metagenome(name);
    metagenome.key = metagenome.id; // A7: geometry uses parent.key
    const sample = new bioModels.Sample(name, '');
    sample.name = name;
    sample.data = rows;
    if (organism) sample.organism = organism;
    metagenome.children.push(sample);
    project.children.push(metagenome);
    entityRegistry.populateFromProject(project);

    // The selection store's tree (the hidden scene graph)
    const tree = $('#sceneGraphTree').fancytree('getTree');
    if (!tree.getNodeByKey('mcproject')) {
        tree.reload([{
            title: `scene graph [${project.title || 'new project'}]`,
            key: 'mcproject',
            folder: true, expanded: true, children: [],
            type: 'sceneRoot', icon: false,
        }]);
    }
    const node = new bioModels.Sample(name, '');
    node.title = `${name} (${node.type})`;
    node.key = sample.key;
    tree.getNodeByKey('mcproject').addChildren([node]);

    // The Boolean operands: the new sample offered, the first two picked as the examples do
    for (const select of [MC.ui.operand_A, MC.ui.operand_B]) {
        const kept = select.value;
        select.replaceChildren(...project.children.map((c) => new Option(c.children[0].name, c.id)));
        if (kept) select.value = kept;
    }
    const values = project.children.map((c) => c.id);
    if (values.length <= 2) {
        onA(values[0] || '');
        onB(values[1] || values[0] || '');
    }
    if (!updateRender.rebuildGeometry()) updateRender.buildGeometry();

    // Its PRISM row: the project's own, its tree grown (made with the first sample)
    const row = MC.data._metadagDatasetId && projectManager.getDataset(MC.data._metadagDatasetId);
    if (row) {
        row.metadagMetadata = { hierarchy: _metaDAGHierarchy(project) };
        window.APP?.outlinerPanel?.refresh();
        _computeOverlay();
        followSamples(project);
    } else {
        _registerMetaDAGDataset(project.title);
    }

    // The Venn's samples: all of them while it is off (as the examples), the user's while on
    if (!MC.ui.venn.enabled) MC.ui.venn.selectedSamples = project.children.map((c) => c.id || c.key);
    MC.functions._refreshVennSampleCheckboxes?.();

    // Its metabolism in the SON view; the MetaDAG window once an organism brings reactions
    if (rows.length) {
        const metadag = RenderPanelManager.get('metadag');
        if (metadag && !metadag._visible) {
            metadag.show();
            RenderPanelManager.tile();
        }
    }
    _showMetabolism();
    return sample;
}

/** Whether a sample of the open project holds reactions */
export function projectHasReactions() {
    return (MC.data.currentProject?.children || []).some((c) => c.children?.[0]?.data?.length > 0);
}

/**
 * The project's organisms' metabolism in the SON view: the open KEGG map,
 * else KEGG's global metabolic map opened (another network replaced), each
 * organism's reactions lit (_computeOverlay).
 */
function _showMetabolism() {
    if (MC.scene.keggRenderer instanceof KEGGRenderer && _keggPanel && !_keggPanel._disposed) {
        if (!_keggPanel._visible) {
            _keggPanel.show();
            RenderPanelManager.tile();
        }
        return _computeOverlay();
    }
    return _loadKEGGExample('map01100', 'Metabolic pathways', null, { keepVenn: true });
}

// ============================================================================
// PRISM MenuBar — replaces 4 lil-gui menus (File, Create, Examples, Windows)
// ============================================================================
const MC_MENUS = {
    file: { id: 'file', label: 'File', items: menuItems.project },
    create: { id: 'create', label: 'Create', items: menuItems.create },
    examples: { id: 'examples', label: 'Examples', items: menuItems.examples },
    windows: {
        id: 'windows',
        label: 'Windows',
        items: [
            { id: 'mc-outliner', label: 'Outliner', action: 'mc:window:outliner' },
            { id: 'mc-controls', label: 'Visualization controls', action: 'mc:window:controls' },
            { id: 'mc-rawdata', label: 'Raw Data', action: 'mc:window:rawdata' },
            { type: 'separator' },
            ...menuItems.megaGraph,
        ]
    }
};

// MetaCube's menu actions: its page's menu bar and PRISM's MetaCube menu
const MENU_ACTIONS = {
    'mc:file:new':      () => fileGUIParameters.newMCProject(),
    'mc:file:load':     () => fileGUIParameters.loadMGPFile(),
    'mc:file:save':     () => fileGUIParameters.saveMGPFileAs(),
    'mc:file:import':   () => fileGUIParameters.importCompressed(),
    'mc:file:export':   () => fileGUIParameters.exportCompressed(),
    'mc:create:metagenome': () => _createActions.metagenome(),
    'mc:create:organism':   () => _createActions.organism(),
    'mc:create:metabolism': () => _createActions.metabolism(),
    'mc:create:pathway':    () => _createActions.pathway(),
    'mc:create:reaction':   () => _createActions.reaction(),
    'mc:create:enzyme':     () => _createActions.enzyme(),
    'mc:create:enzyme-sub': () => _createActions.enzymeSubType(),
    'mc:window:outliner':    () => window.APP?.outlinerPanel?.toggle(),
    'mc:window:controls':    () => window.APP?.controlPanel?.toggle(),
    'mc:window:rawdata':     () => window.APP?.rawDataPanel?.toggle(),
    'mc:windows:show':       () => _showWindows(),
    'mc:megagraph:update':   () => _buildMegaGraph(),
    'mc:megagraph:save':     () => _saveMegaGraph(),
    'mc:megagraph:load':     () => _loadMegaGraphFromFile(),
};

/** A MetaCube menu action: from its page's menu bar or PRISM's MetaCube menu */
export function runMenuAction(action, item) {
    if (action === 'mc:example:load') {
        if (item?.type === 'venn') {
            _loadVennExample(item);
        } else if (item?.type === 'kegg') {
            loadNetwork({ source: 'kegg', id: item.mapId }, item.label);
        } else if (item?.type === 'reactome') {
            loadNetwork({ source: 'reactome', id: item.pathwayId }, item.label);
        } else if (item?.type === 'string') {
            loadNetwork({ source: 'string', id: item.proteins }, item.label);
        } else if (item?.url) {
            _loadExampleFromURL(item.url, item.label);
        }
        return;
    }
    const handler = MENU_ACTIONS[action];
    if (handler) handler();
}

/** MetaCube's closed or minimized 3-D windows shown again, in their places */
function _showWindows() {
    for (const panel of [updateRender.metadagPanel, _keggPanel]) {
        if (!panel || panel._disposed) continue;
        if (!panel._visible) panel.show();
        if (panel._dockMixin?.minimized) panel._dockMixin.toggleMinimize();
    }
    RenderPanelManager.tile();
}

export function createMenuBar() {
    const menuBar = new MenuBar({
        logoUrl: codeUrl('logo/prism_logo_64x64.png'),
        menus: MC_MENUS
    });
    menuBar.on('action', ({ action, item }) => runMenuAction(action, item));
    menuBar.mount(document.body);
    MC.ui.menuBar = menuBar;
}

export function createSettingsGUI() {

    settingsGUIParameters = {
        display_all_reactions_labels: true,
        common_reaction: true,
        reactions_opacity: 1.0,
        links_opacity: 0.07,
        pathways_opacity: 1.0,
        grid_opacity: 0.08,
        reactions_X_scale: 1.0,
        reactions_Y_scale: 1.0,
        reactions_Z_scale: 1.0
    };

    MC.ui._settingsCtrls = MC.ui._settingsCtrls || {};

    // Expose settings + MC state for the PRISM bridge
    if (window.APP) {
        window.APP.mcSettings = settingsGUIParameters;
        window.APP.mcState = MC;
        window.APP.mcUpdateRender = {
            updateReactionsOpacity: updateRender.updateReactionsOpacity,
            updateLinksOpacity: updateRender.updateLinksOpacity,
            updatePathwaysOpacity: updateRender.updatePathwaysOpacity,
            updateGridOpacity: updateRender.updateGridOpacity,
            updateReactionsScale: updateRender.updateReactionsScale,
            rebuildGeometry: updateRender.rebuildGeometry,
        };
    }

    window.dispatchEvent(new Event('MC_UI:ready'));

    // ── Rows as Visualization Controls draws them (ControlPanel's classes) ──
    function _mcRow(container, label) {
        const row = document.createElement('div');
        row.className = 'prism-control-row';
        const lbl = document.createElement('div');
        lbl.className = 'prism-control-label';
        lbl.textContent = label;
        const widget = document.createElement('div');
        widget.className = 'prism-control-widget';
        row.append(lbl, widget);
        container.appendChild(row);
        return { rowEl: row, labelEl: lbl, widgetEl: widget };
    }
    function _mcDropdown(container, label, options, initialValue, onChange) {
        const { rowEl, labelEl, widgetEl } = _mcRow(container, label);
        const sel = document.createElement('select');
        sel.className = 'prism-dropdown';
        for (const [txt, val] of options) {
            const o = document.createElement('option');
            o.value = val; o.textContent = txt;
            if (val === initialValue) o.selected = true;
            sel.appendChild(o);
        }
        sel.addEventListener('change', () => onChange(sel.value));
        widgetEl.appendChild(sel);
        return { rowEl, selectEl: sel, labelEl };
    }
    // A switch (ControlPanel's toggle), its label clickable too: checked like a checkbox
    function _mcToggle(container, label, onChange) {
        const { rowEl, labelEl, widgetEl } = _mcRow(container, label);
        const toggle = document.createElement('div');
        toggle.className = 'prism-toggle';
        toggle.innerHTML = '<div class="prism-toggle-knob"></div>';
        widgetEl.appendChild(toggle);
        const ctrl = {
            rowEl,
            get checked() { return toggle.classList.contains('active'); },
            set checked(v) { toggle.classList.toggle('active', !!v); },
        };
        const flip = () => { ctrl.checked = !ctrl.checked; onChange(ctrl.checked); };
        toggle.addEventListener('click', flip);
        labelEl.style.cursor = 'pointer';
        labelEl.addEventListener('click', flip);
        return ctrl;
    }
    // A greyed, inert row, as ControlPanel.setControlEnabled greys one
    function _setRowEnabled(rowEl, enabled) {
        rowEl.style.opacity = enabled ? '' : '0.5';
        rowEl.style.pointerEvents = enabled ? '' : 'none';
    }
    // Small grey text under a folder's rows (ControlFolder.addLabel's look)
    function _mcNote(container, text, upper) {
        const el = document.createElement('div');
        el.style.cssText = `padding: 8px 15px; color: #888; font-size: ${upper ? '10px; text-transform: uppercase; letter-spacing: 1px' : '11px'};`;
        el.textContent = text;
        container.appendChild(el);
        return el;
    }

    // ── Boolean operations + Venn / Multi-sample: two PRISM folders, placed
    //    in Visualization Controls under Sort (index.js control section)
    const opsFolder = new ControlFolder(window.APP?.controlPanel, 'Boolean operations', true);
    const vennFolder = new ControlFolder(window.APP?.controlPanel, 'Venn / Multi-sample', true);
    const guiRoot = document.createElement('div');
    guiRoot.id = 'settingsGUI';
    guiRoot.append(opsFolder.element, vennFolder.element);
    const opsBody = opsFolder.contentElement;
    const vennBody = vennFolder.contentElement;

    MC.ui.booleans = { booleans: false };
    MC.ui.booleansCtrl = null;
    const operandCtrls = [];

    // Boolean switch
    const boolToggle = _mcToggle(opsBody, 'Boolean', (checked) => {
        MC.ui.booleans.booleans = checked;
        // Mutual exclusivity: Venn off as its own switch turns it off, its samples,
        // mode, k and colours kept for its return (cleared, it came back without boxes)
        if (checked && MC.ui.venn.enabled) {
            vennToggle.checked = false;
            _setVennOn(false);
        }
        updateOperandsEnabled(checked);
        try { updateRender.rebuildGeometry(); }
        finally {
            if (typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
                MC.functions.ensureSceneGraphMatchesBooleanMode();
            }
        }
    });
    MC.ui.booleansCtrl = {
        updateDisplay() { boolToggle.checked = !!MC.ui.booleans.booleans; }
    };

    // Operand A
    MC.ui.ctrlA = _mcDropdown(opsBody, 'Operand A', [['none', 'none']], 'none', onA);
    MC.ui.operand_A = MC.ui.ctrlA.selectEl;
    operandCtrls.push(MC.ui.ctrlA);

    // Operand B
    MC.ui.ctrlB = _mcDropdown(opsBody, 'Operand B', [['none', 'none']], 'none', onB);
    MC.ui.operand_B = MC.ui.ctrlB.selectEl;
    operandCtrls.push(MC.ui.ctrlB);

    // Operator
    MC.ui.booleanOperator = _mcDropdown(opsBody, 'Operator', [
        ['union A ∪ B', 'A∪B'], ['intersection A ∩ B', 'A∩B'],
        ['difference A ∖ B', 'A∧¬B'], ['difference B ∖ A', 'B∧¬A'],
        ['sym. diff. A △ B', 'A△B']
    ], '', v => {
        updateRender.rebuildGeometry();
        if (MC.ui.booleans?.booleans && typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
            MC.functions.ensureSceneGraphMatchesBooleanMode();
        }
    });
    operandCtrls.push(MC.ui.booleanOperator);

    // Shared enabler
    function updateOperandsEnabled(enabled) {
        for (const { rowEl, selectEl } of operandCtrls) {
            _setRowEnabled(rowEl, enabled);
            selectEl.disabled = !enabled;
        }
    }
    MC.ui.updateOperandsEnabled = updateOperandsEnabled;
    updateOperandsEnabled(false);

    // ── Venn / Multi-sample folder ────
    // Venn switch
    const vennToggle = _mcToggle(vennBody, 'Venn analysis', (checked) => _setVennOn(checked));
    function _setVennOn(checked) {
        MC.ui.venn.enabled = checked;
        // Mutual exclusivity: disable Boolean when Venn enabled
        if (checked && MC.ui.booleans?.booleans) {
            MC.ui.booleans.booleans = false;
            updateOperandsEnabled(false);
            if (MC.ui.booleansCtrl) MC.ui.booleansCtrl.updateDisplay();
            if (MC.ui.__wasBooleanTreeOnce) {
                MC.ui.__wasBooleanTreeOnce = false;
                exitBooleanTreeMode();
            }
        }
        _setVennControlsEnabled(checked);
        if (checked) {
            _refreshVennUI();
        } else {
            _revertVennLayout();
            if (MC.ui.__wasVennTreeOnce) exitVennTreeMode();
        }
    }
    MC.ui.vennCtrl = {
        updateDisplay() {
            vennToggle.checked = !!MC.ui.venn.enabled;
            layoutSel.selectEl.value = MC.ui.venn.layout;
        }
    };

    // Its layout (Kaveh 2026-11-02): the flower (rings and petals), chosen when it turns on, or
    // the nested in ≥ k boxes
    const layoutSel = _mcDropdown(vennBody, 'Layout', [
        ['Flower', 'flower'],
        ['Nested (in ≥ k)', 'nested'],
    ], MC.ui.venn.layout, (v) => {
        MC.ui.venn.layout = v;
        _refreshVennLevels();
        if (MC.ui.venn.enabled) _refreshVennUI();
    });

    // Sample switches
    _mcNote(vennBody, 'Samples', true);
    const sampleContainer = document.createElement('div');
    sampleContainer.id = 'venn-sample-checkboxes';
    sampleContainer.style.cssText = 'max-height:210px; overflow-y:auto;';
    vennBody.appendChild(sampleContainer);

    // Its levels: a box each (the reactions in all N samples, in ≥ k), its colour
    // picked here (a click opens the picker), kept with the project
    const levelsNote = _mcNote(vennBody, 'Levels', true);
    const levelContainer = document.createElement('div');
    levelContainer.id = 'venn-level-colors';
    vennBody.appendChild(levelContainer);

    // Analysis mode
    const vennModeSel = _mcDropdown(vennBody, 'Mode', [
        ['Core (all selected)', 'core'],
        ['Unique (1 only)', 'unique'],
        ['Shared by exactly k', 'exactK'],
        ['Shared by at least k', 'atLeastK'],
        ['Exact combination', 'exact'],
    ], MC.ui.venn.mode, v => {
        MC.ui.venn.mode = v;
        _updateVennKVisibility();
        if (MC.ui.venn.enabled) _refreshVennUI();
    });

    // k slider row
    const { rowEl: kRow, widgetEl: kWidget } = _mcRow(vennBody, 'k');
    kRow.id = 'venn-k-row';
    const kSlider = document.createElement('input');
    kSlider.type = 'range';
    kSlider.className = 'prism-slider';
    kSlider.min = '1'; kSlider.max = '5'; kSlider.value = String(MC.ui.venn.k);
    const kVal = document.createElement('span');
    kVal.className = 'prism-slider-value';
    kVal.textContent = kSlider.value;
    kSlider.addEventListener('input', () => {
        MC.ui.venn.k = parseInt(kSlider.value, 10);
        kVal.textContent = kSlider.value;
        if (MC.ui.venn.enabled) _refreshVennUI();
    });
    kWidget.append(kSlider, kVal);

    // Exact combination dropdown
    const { rowEl: comboRow, selectEl: comboSel } = _mcDropdown(vennBody, 'Combination', [], '', (v) => {
        MC.ui.venn.exactCombo = v;
        if (MC.ui.venn.enabled) _refreshVennUI();
    });
    comboRow.id = 'venn-combo-row';
    comboSel.id = 'venn-combo-select';

    // Display mode
    const displaySel = _mcDropdown(vennBody, 'Display', [
        ['Isolate', 'isolate'],
        ['Highlight context', 'highlight'],
    ], 'isolate', v => {
        MC.ui.venn.displayMode = v;
        if (MC.ui.venn.enabled) _refreshVennUI();
    });

    // Stats label
    const statsEl = _mcNote(vennBody, '');
    statsEl.id = 'venn-stats';

    // Venn controls: enable/disable helpers
    const vennCtrls = [layoutSel, vennModeSel, { rowEl: kRow, selectEl: kSlider }, { rowEl: comboRow, selectEl: comboSel }];
    function _setVennControlsEnabled(enabled) {
        for (const c of vennCtrls) {
            _setRowEnabled(c.rowEl, enabled);
            if (c.selectEl) c.selectEl.disabled = !enabled;
        }
        for (const el of [sampleContainer, levelContainer]) {
            el.style.opacity = enabled ? '1' : '0.4';
            el.style.pointerEvents = enabled ? 'auto' : 'none';
        }
    }
    _setVennControlsEnabled(false);

    function _updateVennKVisibility() {
        const mode = MC.ui.venn.mode;
        kRow.style.display = (mode === 'exactK' || mode === 'atLeastK') ? '' : 'none';
        comboRow.style.display = mode === 'exact' ? '' : 'none';
    }
    _updateVennKVisibility();

    // ── Venn helpers (closures over DOM created above) ─────────────────
    MC.functions._refreshVennSampleCheckboxes = _refreshVennSampleCheckboxes;
    MC.functions._refreshVennComboDropdown = _refreshVennComboDropdown;
    MC.functions._refreshVennLevels = _refreshVennLevels;
    MC.functions._setVennControlsEnabled = _setVennControlsEnabled;
    MC.functions._showVennSettings = _showVennSettings;

    // An opened project's Venn settings (its .mgp; older files have none: Venn
    // stays off) in the switches and rows; on, as the Venn switch turns it on
    function _showVennSettings(saved) {
        const venn = MC.ui.venn;
        if (saved) {
            venn.selectedSamples = Array.isArray(saved.selectedSamples) ? [...saved.selectedSamples] : [];
            venn.mode = saved.mode || 'core';
            venn.k = Number.isFinite(saved.k) ? saved.k : 1;
            venn.exactCombo = saved.exactCombo ?? null;
            venn.displayMode = saved.displayMode || 'isolate';
            venn.colors = Array.isArray(saved.colors)
                ? saved.colors.map((c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : null))
                : [];
            venn.layout = saved.layout === 'nested' ? 'nested' : 'flower';
            venn.petalColors = Object.fromEntries(Object.entries(saved.petalColors || {})
                .filter(([, c]) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)));
        }
        layoutSel.selectEl.value = venn.layout;
        vennModeSel.selectEl.value = venn.mode;
        _updateVennKVisibility();
        _refreshVennSampleCheckboxes();
        kSlider.value = String(venn.k);
        kVal.textContent = kSlider.value;
        displaySel.selectEl.value = venn.displayMode;
        if (saved?.enabled) {
            vennToggle.checked = true;
            _setVennOn(true);
        }
    }

    function _refreshVennSampleCheckboxes() {
        sampleContainer.innerHTML = '';
        const project = MC.data.currentProject;
        if (!project?.children?.length) return;

        const selected = new Set(MC.ui.venn.selectedSamples);

        for (const child of project.children) {
            const sampleId = child.id || child.key;
            const name = child.children?.[0]?.name || child.title || sampleId;

            const sampleToggle = _mcToggle(sampleContainer, name, (checked) => {
                if (checked) {
                    if (!MC.ui.venn.selectedSamples.includes(sampleId)) {
                        MC.ui.venn.selectedSamples.push(sampleId);
                    }
                } else {
                    MC.ui.venn.selectedSamples = MC.ui.venn.selectedSamples.filter(s => s !== sampleId);
                }
                // Update k slider max
                const N = MC.ui.venn.selectedSamples.length;
                kSlider.max = String(Math.max(1, N));
                if (MC.ui.venn.k > N) { MC.ui.venn.k = Math.max(1, N); kSlider.value = String(MC.ui.venn.k); kVal.textContent = String(MC.ui.venn.k); }
                _refreshVennLevels();
                // _refreshVennUI handles N < 2 safely (A3)
                if (MC.ui.venn.enabled) _refreshVennUI();
            });
            sampleToggle.checked = selected.has(sampleId);

            // Its petal's colour (the flower), beside its switch: a click opens the picker
            const picker = document.createElement('input');
            picker.type = 'color';
            picker.className = 'prism-color-input venn-petal-color';
            picker.dataset.sample = sampleId;
            picker.value = _vennSampleColor(sampleId);
            picker.title = 'Colour of this sample\'s petal';
            picker.style.marginLeft = '8px';
            picker.addEventListener('input', () => {
                const venn = MC.ui.venn;
                (venn.petalColors ||= {})[sampleId] = picker.value;
                for (const mesh of venn._boundingVolumes) {
                    if (mesh.userData.vennSample === sampleId) mesh.material.color.set(picker.value);
                }
            });
            sampleToggle.rowEl.querySelector('.prism-control-widget').append(picker);
        }

        // Update k slider max
        const N = MC.ui.venn.selectedSamples.length;
        kSlider.max = String(Math.max(1, N));
        kVal.textContent = kSlider.value;
        _refreshVennLevels();
    }

    // The levels of the samples picked, from "in all N" to "in ≥ 1" (none under 2
    // samples: no Venn), each with its box's colour; a colour picked recolours its box.
    // The flower's petals (2 to 5 samples) are the samples': their colours beside the samples'
    // switches then, no levels
    function _refreshVennLevels() {
        const picked = new Set(MC.ui.venn.selectedSamples);
        const N = (MC.data.currentProject?.children || []).filter((c) => picked.has(c.id || c.key)).length;
        const flower = MC.ui.venn.layout !== 'nested';
        const petals = flower && N <= 5;
        for (const picker of sampleContainer.querySelectorAll('.venn-petal-color')) {
            picker.style.display = petals ? '' : 'none';
            picker.value = _vennSampleColor(picker.dataset.sample);
        }
        levelContainer.replaceChildren();
        levelsNote.style.display = N >= 2 && !petals ? '' : 'none';
        // The rings' volumes (6 samples and more) hold one level each (in k of N), the nested ones all from it out (in ≥ k)
        for (let k = N; k >= 1 && N >= 2 && !petals; k--) {
            const i = N - k;
            const { rowEl, widgetEl } = _mcRow(levelContainer,
                k === N ? `in all ${N}` : flower ? `in ${k} of ${N}` : `in ≥ ${k}`);
            rowEl.dataset.level = String(i);
            const input = document.createElement('input');
            input.type = 'color';
            input.className = 'prism-color-input';
            input.value = _vennLevelColor(i);
            input.title = 'Colour of this level\'s box';
            input.addEventListener('input', () => {
                const venn = MC.ui.venn;
                (venn.colors ||= [])[i] = input.value;
                for (const mesh of venn._boundingVolumes) {
                    if (mesh.userData.vennLevel === i) mesh.material.color.set(input.value);
                }
            });
            widgetEl.appendChild(input);
        }
    }

    function _refreshVennComboDropdown() {
        comboSel.innerHTML = '';
        const mem = MC.ui.venn._membership;
        if (!mem) {
            statsEl.textContent = MC.ui.venn.enabled ? 'Select at least 2 samples' : '';
            return;
        }

        const { nonEmptySignatures, sampleNames } = mem;
        for (const entry of nonEmptySignatures) {
            if (entry.reactions.size === 0) continue;
            const names = entry.samples.map(s => sampleNames.get(s) || s).join(' + ');
            const opt = document.createElement('option');
            opt.value = entry.sig;
            opt.textContent = `${names} (${entry.k}/${mem.N}, ${entry.reactions.size} rx)`;
            comboSel.appendChild(opt);
        }

        // A2: Re-sync selected option with exactCombo state
        const venn = MC.ui.venn;
        if (comboSel.options.length > 0) {
            const validValues = [...comboSel.options].map(o => o.value);
            if (venn.exactCombo && validValues.includes(venn.exactCombo)) {
                comboSel.value = venn.exactCombo;
            } else {
                venn.exactCombo = comboSel.options[0].value;
                comboSel.value = venn.exactCombo;
            }
        }

        // Update stats
        const stats = [];
        for (let k = mem.N; k >= 1; k--) {
            const set = mem.byDegree.get(k);
            if (set?.size) stats.push(`${k}/${mem.N}: ${set.size}`);
        }
        statsEl.textContent = stats.join(' | ');

        // Sync k slider display
        kSlider.max = String(Math.max(1, mem.N));
        kSlider.value = String(venn.k);
        kVal.textContent = String(venn.k);
    }

    // Store for ControlPanel mounting (Phase D: no longer uses #settingsPanel)
    MC.ui._booleanOpsElement = guiRoot;

    // Boolean ops stay detached until a METAGENOME selection places them
    // in Visualization Controls (index.js control section).
    // Fall back to settingsPanel only if no PRISM panels exist.
    if (!window.APP?.controlPanel) {
        const panel = document.getElementById("settingsPanel");
        if (panel) panel.appendChild(guiRoot);
    }
}



/* ── old lil-gui settings code removed ──
    (block deleted — contained nested comments that broke block-comment syntax)
── end old lil-gui settings code ── */

function onMouseMove(event) {

    // No preventDefault here — it kills native slider drag even when
    // event.target is the document (during pointer-captured slider drags).

    const rect = updateRender.renderer.domElement.getBoundingClientRect();

    // 2) compute mouse in [-1,1] based on the canvas, not the window
    updateRender.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    updateRender.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    //raycaster.setFromCamera(mouse, camera);


}

function onMouseUp(event) {

    // No preventDefault — it runs in capture phase and can break UI controls.

    // The mouse in [-1,1] on the canvas, as onMouseMove (in PRISM the view is a window, not the page)
    const rect = updateRender.renderer.domElement.getBoundingClientRect();
    updateRender.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    updateRender.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    updateRender.raycaster.setFromCamera(updateRender.mouse, updateRender.camera);
    /*
        var intersections = updateRender.raycaster.intersectObjects(plotsScene.children);
    
        var intersectionsLines = updateRender.raycaster.intersectObjects(linksScene.children);
    
        if (intersections.length > 0 && previousInstanceId == instanceId) {
    
            //console.log(intersections);
    
            instanceId = intersections[0].instanceId;
    
            previousInstanceId = instanceId;
    
    
    
            if (settingsGUIParameters.common_reaction && samplesReady) {
                if (!selectedReactions.includes(instanceId) && samplesReady) {
    
                    selectedReactions.push(instanceId);
                    selectReaction(instanceId);
    
                    //console.log(selectedReactions);
    
                }
                else {
                    for (let i = 0; i < links[instanceId].length; i++) {
                        selectedReactions = selectedReactions.filter(item => item !== links[instanceId][i]);
                    }
                    //selectedReactions = selectedReactions.filter(item => item !== instanceId);
                    console.log(selectedReactions);
                    pointerSelector.remove(...pointerSelector.children);
                    selector.remove(...selector.children);
    
    
                    for (let i = 0; i < selectedReactions.length; i++) {
    
                        selectReaction(selectedReactions[i]);
    
                    }
                }
    
            }
    
    
        }
    
        else if (intersectionsLines.length > 0 && previousInstanceId == instanceId) {
    
            //console.log(intersections);
    
            instanceId = linksArray[intersectionsLines[0].instanceId];
    
            previousInstanceId = instanceId;
    
            if (settingsGUIParameters.common_reaction && samplesReady) {
                if (!selectedReactions.includes(instanceId)) {
                    selectedReactions.push(instanceId);
                    selectReaction(instanceId);
                    //console.log(selectedReactions);
                }
                else {
                    for (let i = 0; i < links[instanceId].length; i++) {
                        selectedReactions = selectedReactions.filter(item => item !== links[instanceId][i]);
                    }
                    //selectedReactions = selectedReactions.filter(item => item !== instanceId);
                    //console.log(selectedReactions);
    
                    pointerSelector.remove(...pointerSelector.children);
                    selector.remove(...selector.children);
    
    
                    for (let i = 0; i < selectedReactions.length; i++) {
    
                        selectReaction(selectedReactions[i]);
    
                    }
                }
    
    
    
    
            }
    
    
        }*/
}

// ───────────────────────────────────────────────────────────────────────────────
// BOOLEAN MODE TREE HELPERS
// These functions toggle the #sceneGraphTree between normal per-sample mode and
// a single "AUB result" sample that contains only the boolean operation result.
// They do not mutate MC.data.currentProject; they only rebuild the tree UI.
// ───────────────────────────────────────────────────────────────────────────────

function enterBooleanTreeMode() {

    MC.ui.__wasBooleanTreeOnce = true;
    const tree = $("#sceneGraphTree").fancytree("getTree");
    if (!tree) return;

    const root = tree.getRootNode();
    // Clear everything under the scene root
    root.removeChildren();

    // Re-add the root node like your normal rebuild path does
    const rootNode = {
        title: `scene graph [${MC.data.currentProject.title}]`,
        key: "mcproject",
        folder: true,
        expanded: true,
        children: [],
        type: "sceneRoot",
        icon: false
    };
    tree.reload([rootNode]);

    // Compute boolean rows (union of the currently selected operator semantics)
    const opSel = MC.ui.booleanOperator && MC.ui.booleanOperator.selectEl ? MC.ui.booleanOperator.selectEl.value : '';
    const aSel = MC.ui.ctrlA && MC.ui.ctrlA.selectEl ? MC.ui.ctrlA.selectEl.value : '';
    const bSel = MC.ui.ctrlB && MC.ui.ctrlB.selectEl ? MC.ui.ctrlB.selectEl.value : '';

    if (!opSel || !aSel) return;

    const findRows = (id) => {
        const group = MC.data.currentProject.children.find(c => c.id === id);
        if (!group || !group.children || !group.children[0] || !Array.isArray(group.children[0].data)) return [];
        // Keep the same inclusion filter you use for geometry build
        return group.children[0].data.filter(r => Array.isArray(MC.data.uniqueReactions) ? MC.data.uniqueReactions.includes(r[2]) : true);
    };

    const A = findRows(aSel);
    const B = (bSel && bSel !== aSel) ? findRows(bSel) : [];

    const setA = new Set(A.map(r => r[2])); // reaction ids
    const setB = new Set(B.map(r => r[2]));

    let RA = [], RB = [];
    switch (opSel) {
        case 'A∪B': RA = [...A, ...B.filter(r => !setA.has(r[2]))]; RB = [...RA]; break;
        case 'A∩B': RA = A.filter(r => setB.has(r[2])); RB = [...RA]; break;
        case 'A∧¬B': RA = A.filter(r => !setB.has(r[2])); RB = []; break;
        case 'B∧¬A': RA = []; RB = B.filter(r => !setA.has(r[2])); break;
        case 'A△B': RA = A.filter(r => !setB.has(r[2])); RB = B.filter(r => !setA.has(r[2])); break;
        default: RA = []; RB = [];
    }

    // Union of RA and RB, unique by reaction id r[2]
    const seen = new Set();
    const UNION = [];
    for (const r of RA) { if (!seen.has(r[2])) { seen.add(r[2]); UNION.push(r); } }
    for (const r of RB) { if (!seen.has(r[2])) { seen.add(r[2]); UNION.push(r); } }

    // Group union rows by pathway name (r[0]) → Set(reactionId)
    const grouped = new Map();
    for (const r of UNION) {
        const pathwayName = r[0];
        const rxId = r[2];
        if (!grouped.has(pathwayName)) grouped.set(pathwayName, new Set());
        grouped.get(pathwayName).add(rxId);
    }

    // Add the single "AUB result" sample to the mcproject node
    const mcNode = tree.getNodeByKey("mcproject");
    if (!mcNode) return;

    const sampleKey = "sample|AUB";
    const sampleNode = mcNode.addNode({
        title: `${opSel} result (sample)`,
        key: sampleKey,
        folder: true,
        expanded: true,
        type: "sample",
        children: [],
        icon: false
    });

    sampleNode.data = Object.assign({}, sampleNode.data, { isBooleanResult: true });

    // We need pathway model IDs to be consistent with selectElement().
    // We try to resolve pathway UUID via MC.data.pathwayModels (rebuilt by geometry).
    // Fallback: use the pathway name as ID (constructor uses name-based ids in your build path).
    const idByName = {};
    if (Array.isArray(MC.data.pathwayModels)) {
        for (const m of MC.data.pathwayModels) {
            if (m && m.name && m.id) idByName[m.name] = m.id;
        }
    }

    // Build pathway→reaction nodes
    grouped.forEach((rxSet, pathwayName) => {
        const pathwayUUID = idByName[pathwayName] || pathwayName;

        const pwNode = sampleNode.addNode({
            title: `${pathwayName} (pathway)`,
            key: pathwayUUID,      // IMPORTANT: pathway node key is the pathway UUID (used by selectElement)
            folder: true,
            expanded: true,
            type: "pathway",
            icon: false
        });

        // Reactions under this pathway
        rxSet.forEach(rxId => {
            // IMPORTANT KEY SHAPE for reactions:
            // uuid = `${pathway_model.id}|${sampleKey}|${rxId}` (matches selectElement() parsing)
            const reactionUuid = `${pathwayUUID}|AUB|${rxId}`;
            pwNode.addNode({
                title: rxId,
                key: reactionUuid,
                folder: false,
                expanded: false,
                type: "reaction",
                icon: false
            });
        });
    });

    // Refresh UI
    mcNode.setExpanded(true);
    sampleNode.setExpanded(true);
}

function exitBooleanTreeMode() {
    const tree = $("#sceneGraphTree").fancytree("getTree");
    if (!tree) return;

    // 1. Reload the tree with just the root node (like loadMGPFile does)
    const rootNode = {
        title: `scene graph [${MC.data.currentProject.title || 'project'}]`,
        key: "mcproject",
        folder: true,
        expanded: true,
        children: [],
        type: "sceneRoot",
        icon: false
    };
    tree.reload([rootNode]);

    // 2. Get the mcproject node to add children to
    const mcNode = tree.getNodeByKey("mcproject");
    if (!mcNode) return;

    // 3. Rebuild the tree structure exactly like loadMGPFile does
    if (MC.data.currentProject && Array.isArray(MC.data.currentProject.children)) {
        MC.data.currentProject.children.forEach(parent => {
            if (parent.children && Array.isArray(parent.children)) {
                parent.children.forEach(child => {
                    // Create sample node with proper structure
                    const sampleNode = {
                        title: `${child.name} (sample)`,
                        key: child.key || `${parent.key}|${child.name}`,
                        folder: true,
                        expanded: false,
                        type: "sample",
                        children: [],
                        icon: false
                    };

                    mcNode.addChildren([sampleNode]);
                });
            }
        });
    }

    // 4. Expand the root to show samples
    mcNode.setExpanded(true);

    updateRender.rebuildGeometry();
}

MC.functions.exitBooleanTreeMode = exitBooleanTreeMode;

MC.functions.ensureSceneGraphMatchesBooleanMode = function ensureSceneGraphMatchesBooleanMode() {
    console.debug('ensureSceneGraphMatchesBooleanMode()', { val: MC.ui.booleans?.booleans, type: typeof MC.ui.booleans?.booleans });

    const isBoolean = !!(MC.ui.booleans && (typeof MC.ui.booleans.booleans === 'boolean') && MC.ui.booleans.booleans);
    if (isBoolean) {
        enterBooleanTreeMode();
    } else if (MC.ui.__wasBooleanTreeOnce) { exitBooleanTreeMode(); }
};
