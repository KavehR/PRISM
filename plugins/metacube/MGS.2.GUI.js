import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { MenuBar } from '../../src/ui/components/MenuBar.js';

import * as updateRender from './MGS.2.geometry.js';
import * as bioModels from './MGS.2.js';
import * as UI from './ui.js';
import { MC } from './MGS.2.state.js';
import { KEGGLoader } from './kegg/KEGGLoader.js';
import { KEGGRenderer } from './kegg/KEGGRenderer.js';
import { NetworkRenderer } from './kegg/NetworkRenderer.js';
import { StringLoader, STRING_COLORS } from './kegg/StringLoader.js';
import { ReactomeLoader, REACTOME_COLORS } from './kegg/ReactomeLoader.js';
import { MegaGraph } from './kegg/MegaGraph.js';
import { MegaGraphBuilder } from './kegg/MegaGraphBuilder.js';
import { entityRegistry } from './mc-entity-registry.js';
import { mcInteraction } from './mc-interaction.js';
import { RenderPanel, RenderPanelManager } from './mc-render-panel.js';
import { projectManager } from '../../src/project/ProjectManager.js';
import { Dataset, DataSpec } from '../../src/project/Dataset.js';
import { codeUrl, dataUrl } from '../../src/utils/appUrls.js';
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
//----------------------------------------------------------------------------------------- GUI functions
export let fileGUIParameters, settingsGUIParameters;
let settingsGUI;
let orbitControls;

MC.data.currentProject = new bioModels.MCProject();
MC.data.currentSample = new bioModels.Sample();

MC.data.allProjects = [];

MC.ui.ui = new UI.UI(updateRender.canvas, updateRender.renderer, updateRender.camera);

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
    document.body.appendChild(overlay);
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


        function buildProjectPayload(name) {
            const uuid = bioModels.generateUUID();
            const date = new Date().toUTCString();

            // flatten any one‐deep Sample wrappers (unchanged)
            const flattenedChildren = MC.data.currentProject.children.map(s => {
                if (s.children.length === 1 && s.children[0].type === 'sample') {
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

            const payload = {
                id: `${uuid}_${name}`,
                date: date,
                project: projectToSave,
                // already present in your file (kept intact)
                selection: Array.isArray(MC.selection.selection) ? [...MC.selection.selection] : [],
                // NEW
                ui: {
                    settings: savedSettings,
                    jquery: jqState
                }
            };

            return JSON.stringify(payload);
        }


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
                const jsonPayload = buildProjectPayload(baseName);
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

            const jsonPayload = buildProjectPayload(baseName);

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
                _resetVennState();
                let __savedBoolean = null;
                const arrayBuffer = e.target.result;
                const zip = await JSZip.loadAsync(arrayBuffer);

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
                const envelope = JSON.parse(jsonEntry.content);
                // envelope has shape { id, date, project }
                MC.data.currentProject = bioModels.MCProject.fromJSON(envelope.project);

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
                _registerMetaDAGDataset(MC.data.currentProject?.title || 'MetaDAG Project');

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

                // === BOOLEAN TREE SYNC ON LOAD (INSERT THIS AT THE VERY END OF THE try {} BLOCK) ===
                // If boolean mode is currently enabled, switch the fancytree to the single "AUB" sample view.
                // If disabled, ensure we’re back to the normal per-sample view.
                if (typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
                    MC.functions.ensureSceneGraphMatchesBooleanMode();
                }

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

// Create menu action handlers (menu UI created in createMenuBar)
const _createActions = {
    metagenome: () => {
        const _nameIn = document.createElement('input');
        _nameIn.type = 'text'; _nameIn.required = true;
        const _form = document.createElement('form');
        const _lbl = document.createElement('label');
        _lbl.textContent = 'Name: ';
        _form.append(_lbl, _nameIn);

        _mcModal('New Metagenome', _form, {
            OK: (close) => {
                const name = _nameIn.value.trim();
                if (!name) { alert('Please enter a name'); return; }
                new Metagenome(name);
                close();
            },
            Cancel: (close) => close()
        });
    },
    organism: () => { updateRender.openTaxonomyGraph(); },
    metabolism: () => { /* … */ },
    pathway: () => { /* … */ },
    reaction: () => {
        const _idIn = document.createElement('input');
        _idIn.type = 'text'; _idIn.required = true;
        const _form2 = document.createElement('form');
        const _lbl2 = document.createElement('label');
        _lbl2.textContent = 'reaction ID: ';
        _form2.append(_lbl2, _idIn);

        _mcModal('New Reaction', _form2, {
            OK: (close) => {
                const id = _idIn.value.trim();
                if (!id) { alert('Please enter a name'); return; }
                const re = new bioModels.Reaction(id);
                MC.data.currentProject.addReaction(re);
                updateRender.createReactionsGeometry(re);
                close();
            },
            Cancel: (close) => close()
        });
    },
    enzyme: () => { /* … */ },
    enzymeSubType: () => { /* … */ }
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
// Examples menu (next to Create) — loads a .mgp from a URL just like loadMGPFile
// ────────────────────────────────────────────────────────────────────────────────
// Example loader (menu UI created in createMenuBar)
const MC_EXAMPLES = [
    { label: 'Korean vs Western diet', url: 'data/metacube/LastKoreanWestern.mgp' },
    { label: 'Legionella \u2014 5-Strain Venn Analysis', type: 'legionella-venn', action: 'mc:example:load' },
    { type: 'separator' },
    { label: 'KEGG Reference Maps', hasSubmenu: true, items: [
        { label: 'Metabolic pathways',                      type: 'kegg', mapId: 'map01100', action: 'mc:example:load' },
        { label: 'Biosynthesis of secondary metabolites',   type: 'kegg', mapId: 'map01110', action: 'mc:example:load' },
        { label: 'Microbial metabolism in diverse env.',    type: 'kegg', mapId: 'map01120', action: 'mc:example:load' },
        { label: 'Carbon metabolism',                       type: 'kegg', mapId: 'map01200', action: 'mc:example:load' },
        { label: '2-Oxocarboxylic acid metabolism',         type: 'kegg', mapId: 'map01210', action: 'mc:example:load' },
        { label: 'Fatty acid metabolism',                   type: 'kegg', mapId: 'map01212', action: 'mc:example:load' },
        { label: 'Degradation of aromatic compounds',       type: 'kegg', mapId: 'map01220', action: 'mc:example:load' },
        { label: 'Biosynthesis of amino acids',             type: 'kegg', mapId: 'map01230', action: 'mc:example:load' },
        { label: 'Nucleotide metabolism',                   type: 'kegg', mapId: 'map01232', action: 'mc:example:load' },
        { label: 'Biosynthesis of cofactors',               type: 'kegg', mapId: 'map01240', action: 'mc:example:load' },
        { label: 'Biosynthesis of nucleotide sugars',       type: 'kegg', mapId: 'map01250', action: 'mc:example:load' },
    ]},
    { label: 'Reactome Pathways', hasSubmenu: true, items: [
        { label: 'Metabolism',                type: 'reactome', pathwayId: 'R-HSA-1430728', action: 'mc:example:load' },
        { label: 'Signal Transduction',       type: 'reactome', pathwayId: 'R-HSA-162582',  action: 'mc:example:load' },
        { label: 'Immune System',             type: 'reactome', pathwayId: 'R-HSA-168256',  action: 'mc:example:load' },
        { label: 'Cell Cycle',                type: 'reactome', pathwayId: 'R-HSA-1640170', action: 'mc:example:load' },
        { label: 'Gene Expression',           type: 'reactome', pathwayId: 'R-HSA-74160',   action: 'mc:example:load' },
        { label: 'DNA Repair',                type: 'reactome', pathwayId: 'R-HSA-73894',   action: 'mc:example:load' },
        { label: 'Programmed Cell Death',     type: 'reactome', pathwayId: 'R-HSA-5357801', action: 'mc:example:load' },
    ]},
    { label: 'STRING Networks', hasSubmenu: true, items: [
        { label: 'TP53 DNA Damage Response',  type: 'string', proteins: ['TP53','BRCA1','BRCA2','ATM','ATR','CHEK1','CHEK2'], action: 'mc:example:load' },
        { label: 'EGFR Signaling Cascade',    type: 'string', proteins: ['EGFR','ERBB2','KRAS','BRAF','MAP2K1','MAPK1','PIK3CA','AKT1'], action: 'mc:example:load' },
        { label: 'Cell Cycle Regulators',     type: 'string', proteins: ['MYC','MAX','CDK4','CDK6','CCND1','RB1','E2F1','CDKN2A'], action: 'mc:example:load' },
        { label: 'Wnt Signaling Pathway',     type: 'string', proteins: ['WNT1','FZD1','CTNNB1','APC','AXIN1','GSK3B','TCF7','LEF1'], action: 'mc:example:load' },
    ]},
];

async function _loadExampleFromURL(url, label) {
            _resetVennState();
            let __savedBoolean = null;
            try {
                console.info("[Examples] Loading example:", label);

                // Fetch the remote .mgp file
                const resp = await fetch(dataUrl(url), { mode: "cors" });
                if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
                const arrayBuffer = await resp.arrayBuffer();

                // Process exactly like the loadMGPFile handler does
                const zip = await JSZip.loadAsync(arrayBuffer);

                const entryPromises = [];
                zip.forEach((relativePath, zipEntry) => {
                    entryPromises.push(
                        zipEntry.async("string").then(content => ({ relativePath, content }))
                    );
                });
                const entries = await Promise.all(entryPromises);

                const jsonEntry = entries.find(ent =>
                    ent.relativePath.toLowerCase().endsWith(".json")
                );
                if (!jsonEntry) {
                    throw new Error("No .json entry found in the archive");
                }

                // Parse and rehydrate project
                const envelope = JSON.parse(jsonEntry.content);
                MC.data.currentProject = bioModels.MCProject.fromJSON(envelope.project);

                // Populate entity registry from project data
                entityRegistry.populateFromProject(MC.data.currentProject);

                // Rebuild FancyTree UI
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

                // Populate operand dropdowns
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
                    // boolean enabler
                    if (typeof savedJQ.booleans === 'boolean' && MC.ui.booleans) {
                        MC.ui.booleans.booleans = savedJQ.booleans;
                        if (typeof MC.ui.updateOperandsEnabled === 'function') {
                            MC.ui.updateOperandsEnabled(savedJQ.booleans);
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


                // Add samples to tree
                MC.data.currentProject.children.forEach(parent => {
                    parent.children.forEach(child => {
                        const sample = new bioModels.Sample(child.name, "");
                        sample.title = `${child.name} (${sample.type})`;
                        sample.key = child.key || `${parent.key}|${child.name}`;
                        const node = tree.getNodeByKey("mcproject");
                        node.addChildren([sample]);
                    });
                });

                updateRender.buildGeometry();

                // Register MetaDAG data as PRISM Dataset
                _registerMetaDAGDataset(MC.data.currentProject?.title || label);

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
 * Register MetaDAG project data as a PRISM Dataset (METAGENOME DataSpec).
 * Exposes mcSettings + mcUpdateRender on APP so the bridge can reach them.
 */
function _registerMetaDAGDataset(projectTitle) {
    // Remove previous MetaDAG dataset if reloading
    if (MC.data._metadagDatasetId) {
        projectManager.removeDataset(MC.data._metadagDatasetId);
        MC.data._metadagDatasetId = null;
    }

    // Build hierarchy from MC.data.currentProject for OutlinerPanel
    const hierarchy = [];
    const proj = MC.data.currentProject;
    if (proj && proj.children) {
        for (const parent of proj.children) {
            if (!parent.children) continue;
            for (const child of parent.children) {
                const sampleNode = {
                    id: child.key || child.id || `${parent.key || parent.id}|${child.name}`,
                    name: child.name || child.title || 'Sample',
                    type: child.type || 'sample',
                    visible: true,
                    children: _buildMetaDAGSubtree(child.children),
                };
                hierarchy.push(sampleNode);
            }
        }
    }

    const dataset = new Dataset({
        name: projectTitle || 'MetaDAG Project',
        dataSpec: DataSpec.METAGENOME,
        dataMetadata: { group: 'Metacube' },
    });
    dataset.metadagMetadata = { hierarchy };

    projectManager.addDataset(dataset);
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
}

function _registerKEGGDataset(graph, label) {
    // Remove previous KEGG dataset if reloading
    if (MC.data._keggDatasetId) {
        projectManager.removeDataset(MC.data._keggDatasetId);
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

    const dataset = new Dataset({
        name: label,
        dataSpec: DataSpec.KEGG_NETWORK,
        dataMetadata: { group: 'KEGG Metabolic Network' },
    });
    dataset.keggMetadata = { hierarchy };

    projectManager.addDataset(dataset);
    MC.data._keggDatasetId = dataset.id;

    console.info(`[KEGGDataset] ${hierarchy.length} categories, ${graph.nodes.size} compounds registered`);
}

// ── KEGG panel click-to-lock handler ──────────────────────────────────────────

/** Click in KEGG panel: toggle cross-view lock on the hovered compound/reaction */
function _onKeggPanelClick() {
    if (!_keggLastHoverId) return;
    if (mcInteraction.isLocked) {
        // Already locked — unlock (deselect)
        mcInteraction.unlockCrossView();
        _keggLastHoverId = null;
        mcInteraction.clearBreathe();
        mcInteraction.hideCrossTooltip();
        mcInteraction.hideTooltip();
        return;
    }
    // Lock: freeze current highlights, enable tooltip text selection
    mcInteraction.lockCrossView();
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

async function _ensureKeggPanel() {
    if (_keggPanel && !_keggPanel._disposed) {
        // Clear previous scene objects but keep the panel
        while (_keggPanel.scene.children.length) {
            _keggPanel.scene.remove(_keggPanel.scene.children[0]);
        }
        return _keggPanel;
    }
    _keggPanel = new RenderPanel({
        id: 'kegg-network',
        title: 'SON — Network View',
        width: 600,
        height: 450,
        labels: false,
        clearColor: 0x1a1a2e
    });
    _keggPanel.mount(document.body);
    RenderPanelManager.register(_keggPanel);
    RenderPanelManager.tile();
    MC.scene.keggPanel = _keggPanel;
    if (window.APP) window.APP.keggPanel = _keggPanel;

    // Wire with DockManager if available
    if (window.APP?.dockManager) {
        const { applyDockableBehavior } = await import('../../src/ui/mixins/DockablePanelMixin.js');
        window.APP.dockManager.registerPanel(_keggPanel);
        applyDockableBehavior(_keggPanel, window.APP.dockManager);
    }

    // Orbit suppression: clear hover state when orbit starts
    _keggPanel.onOrbitStart = () => {
        if (_keggLastHoverId) {
            _keggLastHoverId = null;
            mcInteraction.clearBreathe();
            mcInteraction.hideCrossTooltip();
            mcInteraction.hideTooltip();
        }
    };

    // KEGG panel click: toggle cross-view lock
    _keggPanel.canvas.addEventListener('click', _onKeggPanelClick, { passive: true });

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

function _tickKeggRaycast(panel) {
    if (!MC.scene.keggCubes?.children?.length) return;
    if (!panel._mouse) return;
    // Only raycast when mouse is over THIS panel — prevents fighting with MetaDAG loop
    if (!panel.mouseOver) return;
    // Skip during orbit drag
    if (panel._orbiting) return;
    // Skip if cross-view locked (user clicked in MetaDAG, highlights are frozen)
    if (mcInteraction.isLocked) return;

    const targets = [...MC.scene.keggCubes.children];
    const hits = panel.raycast(targets);

    if (hits.length) {
        const h = hits[0];
        if (h.object?.isInstancedMesh && h.instanceId >= 0) {
            const ids = h.object.userData.compoundIds;
            const compoundId = ids?.[h.instanceId];
            if (compoundId && compoundId !== _keggLastHoverId) {
                _keggLastHoverId = compoundId;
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

    // No hit — clear hover (unless cross-view is locked)
    if (_keggLastHoverId && !mcInteraction.isLocked) {
        _keggLastHoverId = null;
        mcInteraction.clearBreathe();
        mcInteraction.hideCrossTooltip();
        mcInteraction.hideTooltip();
    }
}

/** @returns {RenderPanel|null} The KEGG panel if it exists */
export function getKeggPanel() { return _keggPanel; }

async function _loadKEGGExample(mapId, label) {
    _resetVennState();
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
            return;
        }

        console.info(`[KEGGExample] ${graph.nodes.size} compounds, ${graph.edges.length} reactions`);

        // Save for restore-on-hover-miss
        _fullKeggLabel = label;

        // Populate entity registry
        entityRegistry.populateFromKEGG(graph);

        // Dispose previous renderers (full-map + any stale neighborhood)
        if (_fullMapRenderer && _fullMapRenderer !== MC.scene.keggRenderer) {
            _fullMapRenderer.dispose();
        }
        if (_neighborhoodRenderer) { _neighborhoodRenderer.dispose(); _neighborhoodRenderer = null; }
        if (MC.scene.keggRenderer) MC.scene.keggRenderer.dispose();
        _fullMapRenderer = null;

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

        // ── Register KEGG data as PRISM Dataset (OutlinerPanel auto-refreshes) ──
        _registerKEGGDataset(graph, label);

        // Auto-overlay if a MetaDAG project is already loaded
        _computeOverlay();

        console.info('[KEGGExample] Scene built successfully');
    } catch (err) {
        console.error('[KEGGExample] Load failed:', err);
    } finally {
        gauge?.remove();
    }
}

// ── Generic network loader (Reactome, STRING, future sources) ────────────────
async function _loadNetworkExample(source, params, label) {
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
            return;
        }

        const graph = await loader.load();
        if (!graph || !graph.nodes.size) {
            console.warn(`[Network] No data loaded for ${label}`);
            return;
        }

        console.info(`[Network] ${graph.nodes.size} nodes, ${graph.edges.length} edges`);

        // Dispose previous network scene
        if (MC.scene.keggRenderer) MC.scene.keggRenderer.dispose();

        // Create/reuse KEGG RenderPanel
        const keggPanel = await _ensureKeggPanel();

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

        _registerKEGGDataset(graph, label);
        _computeOverlay();

        console.info(`[Network] ${source} scene built successfully`);
    } catch (err) {
        console.error(`[Network] ${source} load failed:`, err);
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
let _fullKeggLabel = '';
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

MC._renderMegaGraphNeighborhood = function(cleanRNumber) {
    console.log('[NBR] _renderMegaGraphNeighborhood', cleanRNumber,
        'last=', _lastNeighborhoodRx, 'fullMap=', !!_fullMapRenderer);
    if (cleanRNumber === _lastNeighborhoodRx) { console.log('[NBR]   → skip (same rx)'); return; }
    _lastNeighborhoodRx = cleanRNumber;

    const mg = MC.megaGraph;
    if (!mg?.hasReaction(cleanRNumber)) { console.log('[NBR]   → skip (no reaction in megaGraph)'); return; }
    if (!_keggPanel || _keggPanel._disposed) { console.log('[NBR]   → skip (keggPanel missing/disposed)'); return; }
    const keggPanel = _keggPanel;

    // Lazy cache: compute once, reuse on re-hover
    let graph = _neighborhoodCache.get(cleanRNumber);
    if (!graph) {
        const sub = mg.getNeighborhood(cleanRNumber, 2);
        if (!sub) return;
        graph = _buildStratifiedLayout(sub, mg);
        _neighborhoodCache.set(cleanRNumber, graph);
    }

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

    const titleSpan = keggPanel.headerElement?.querySelector('span');
    if (titleSpan) {
        const desc = MC.data.reactionsDescription?.[cleanRNumber] || '';
        titleSpan.textContent = `Neighborhood: ${cleanRNumber}${desc ? ' — ' + desc : ''}`;
    }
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

MC._restoreFullKeggNetwork = function() {
    console.log('[NBR] _restoreFullKeggNetwork called.',
        'lastRx=', _lastNeighborhoodRx,
        'fullMap=', !!_fullMapRenderer,
        'panel=', !!_keggPanel, 'disposed=', _keggPanel?._disposed);
    if (!_lastNeighborhoodRx) { console.log('[NBR]   → early-return: no _lastNeighborhoodRx'); return; }
    if (!_fullMapRenderer || !_keggPanel || _keggPanel._disposed) { console.log('[NBR]   → early-return: missing renderer/panel'); return; }
    console.log('[NBR]   → proceeding with restore');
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

    // Restore panel title
    const titleSpan = _keggPanel.headerElement?.querySelector('span');
    if (titleSpan) titleSpan.textContent = `SON — ${_fullKeggLabel}`;

    // Force GPU buffer re-upload + immediate render so canvas updates this frame
    const im = _fullMapRenderer.cubesGroup?.children?.[0];
    if (im?.isInstancedMesh) {
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    _keggPanel.render();
};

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

        // Collect reaction IDs from this sample (strip EC suffix: "R00014(1.2.4.1)" → "R00014")
        const reactions = new Set();
        for (const row of data) {
            const raw = row[2]; // [pathway, enzyme, reaction, ...]
            if (!raw || typeof raw !== 'string') continue;
            const m = raw.match(/^(R\d{5})/);
            if (m) reactions.add(m[1]);
        }

        // Cross-reference: reaction → KEGG compounds (substrates + products)
        const compoundIds = new Set();
        for (const rxId of reactions) {
            const entity = entityRegistry.get(rxId);
            if (!entity) continue;
            for (const cid of entity.getRel('has_substrate')) compoundIds.add(cid);
            for (const cid of entity.getRel('has_product'))   compoundIds.add(cid);
        }

        if (compoundIds.size > 0) {
            const name = child.children?.[0]?.name || child.title || `Sample ${s + 1}`;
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

const VENN_LAYER_COLORS = [
    0xff4444, // 1/N — unique (red)
    0xff8844, // 2/N (orange)
    0xffcc44, // 3/N (yellow)
    0x44cc88, // 4/N (green)
    0x4488ff, // 5/N — core (blue)
    0xaa44ff, // 6+ (purple)
    0x44cccc, // 7+ (cyan)
    0xff44aa, // 8+ (magenta)
];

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
    // Clear derived position lookups and spatial metadata
    venn._derivedXZ = null;
    venn._bandBounds = null;
    venn._vennPitch = null;
    venn._vennCenter = null;
    venn._maxOuterR = null;
    // Clear per-instance derived positions
    if (MC.scene.allReactionsInstancesMeshes) {
        MC.scene.allReactionsInstancesMeshes.traverse(obj => {
            if (obj.isInstancedMesh) delete obj.userData.vennPositions;
        });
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

    // ── 3. Assign Chebyshev cells as (dx,dz) offsets from (0,0) ──
    //    Track band boundaries for concentric volume construction.
    //    Algorithm unchanged from A.1.3; centre shifted to origin.
    const derivedOffsets = new Map();
    const bandBounds = new Map();
    let nextStartR = 0;

    for (const group of degreeGroups) {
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
    const denom = 2 * maxOuterR + 1;
    const pitch = denom > 0 ? Math.max(usable / denom, 0.5) : 1;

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
 * Build cumulative >=k bounding volumes from Chebyshev band boundaries.
 * Volumes are concentric around the grid visual centre, sized by the
 * outermost band radius for each cumulative >=k threshold.  Simple
 * BoxGeometry avoids rounded corners cutting into reaction footprints.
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
        const padSceneY = 1.0;
        const minDim = pitch * 0.5 * Math.min(xScale, zScale / autoZ);
        const sizeX = Math.max(minDim, halfSceneX * 2 + padSceneX * 2);
        const sizeY = Math.max(2, (globalMaxY - globalMinY) + padSceneY * 2);
        const sizeZ = Math.max(minDim, halfSceneZ * 2 + padSceneZ * 2);

        const color = VENN_LAYER_COLORS[Math.min(N - k, VENN_LAYER_COLORS.length - 1)];
        const opacity = 0.06 + (k / N) * 0.10;
        const geom = new THREE.BoxGeometry(sizeX, sizeY, sizeZ);
        const mat = new THREE.MeshBasicMaterial({
            color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.position.set(sceneCX, sceneCY, sceneCZ);
        mesh.renderOrder = -10 + k;
        scene.add(mesh);
        venn._boundingVolumes.push(mesh);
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
    MC.ui.venn.mode = 'core';
    MC.ui.venn.k = 1;
    MC.ui.venn.exactCombo = null;
    _revertVennLayout();
    if (MC.ui.vennCtrl) MC.ui.vennCtrl.updateDisplay();
    MC.ui.__wasVennTreeOnce = false;
}

// ── Legionella example loader ───────────────────────────────────────────────

async function _loadLegionellaVenn(label) {
    try {
        console.info('[Examples] Loading Legionella Venn:', label);
        _resetVennState();

        const resp = await fetch(new URL('data/legionella_venn.json', import.meta.url));
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const vennData = await resp.json();

        // Build MCProject with 5 samples
        const project = new bioModels.MCProject('Legionella pneumophila');
        for (const strain of vennData.strains) {
            const metagenome = new bioModels.Metagenome(strain.name);
            metagenome.key = metagenome.id; // A7: geometry uses parent.key
            const sample = new bioModels.Sample(strain.name, strain.sourceFile);
            sample.name = strain.name;
            sample.data = strain.rows;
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

        console.info('[Examples] Legionella Venn loaded:', vennData.strains.length, 'strains');

    } catch (err) {
        console.error('[Examples] Legionella Venn error:', err);
        alert('Failed to load Legionella Venn example. See console.');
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
    },
    taxonomyGraph() {
        const dlg = MC.ui.ui._taxDialog;
        if (dlg) {
            if (!dlg.isOpen()) dlg.open();
        } else {
            MC.ui.ui.initTaxonomyGraphDialog();
        }
    }
};

// ============================================================================
// PRISM MenuBar — replaces 4 lil-gui menus (File, Create, Examples, Windows)
// ============================================================================
const MC_MENUS = {
    file: {
        id: 'file',
        label: 'File',
        items: [
            { id: 'mc-new', label: 'New project...', action: 'mc:file:new' },
            { id: 'mc-load', label: 'Load project...', action: 'mc:file:load' },
            { id: 'mc-save', label: 'Save project as...', action: 'mc:file:save' },
            { type: 'separator' },
            { id: 'mc-import', label: 'Import (MetaDAG) zip...', action: 'mc:file:import' },
            { id: 'mc-export', label: 'Export (MetaDAG) zip...', action: 'mc:file:export' },
        ]
    },
    create: {
        id: 'create',
        label: 'Create',
        items: [
            { id: 'mc-metagenome', label: 'Metagenome', action: 'mc:create:metagenome' },
            { id: 'mc-organism', label: 'Organism', action: 'mc:create:organism' },
            { id: 'mc-metabolism', label: 'Metabolism', action: 'mc:create:metabolism', disabled: true },
            { id: 'mc-pathway', label: 'Pathway', action: 'mc:create:pathway', disabled: true },
            { id: 'mc-reaction', label: 'Reaction', action: 'mc:create:reaction' },
            { id: 'mc-enzyme', label: 'Enzyme', action: 'mc:create:enzyme', disabled: true },
            { id: 'mc-enzyme-sub', label: 'Custom Enzyme SubType', action: 'mc:create:enzyme-sub', disabled: true },
        ]
    },
    examples: {
        id: 'examples',
        label: 'Examples',
        items: MC_EXAMPLES.map((ex, i) => ({
            id: `mc-example-${i}`,
            action: 'mc:example:load',
            ...ex
        }))
    },
    windows: {
        id: 'windows',
        label: 'Windows',
        items: [
            { id: 'mc-outliner', label: 'Outliner', action: 'mc:window:outliner' },
            { id: 'mc-controls', label: 'Visualization controls', action: 'mc:window:controls' },
            { id: 'mc-analysis', label: 'Data analysis', action: 'mc:window:analysis' },
            { id: 'mc-rawdata', label: 'Raw Data', action: 'mc:window:rawdata' },
            { type: 'separator' },
            { id: 'mc-megagraph-update', label: 'Update Mega-Graph...', action: 'mc:megagraph:update' },
            { id: 'mc-megagraph-save', label: 'Save Mega-Graph', action: 'mc:megagraph:save' },
            { id: 'mc-megagraph-load', label: 'Load Mega-Graph...', action: 'mc:megagraph:load' },
        ]
    }
};

export function createMenuBar() {
    const menuBar = new MenuBar({
        logoUrl: codeUrl('logo/prism_logo_64x64.png'),
        menus: MC_MENUS
    });

    // Wire menu actions to existing handlers
    const actionMap = {
        'mc:file:new':      () => fileGUIParameters.newMCProject(),
        'mc:file:load':     () => fileGUIParameters.loadMGPFile(),
        'mc:file:save':     () => fileGUIParameters.saveMGPFileAs(),
        'mc:file:import':   () => fileGUIParameters.importCompressed(),
        'mc:file:export':   () => fileGUIParameters.exportCompressed(),
        'mc:create:metagenome': () => _createActions.metagenome(),
        'mc:create:organism':   () => _createActions.organism(),
        'mc:create:reaction':   () => _createActions.reaction(),
        'mc:window:outliner':    () => window.APP?.outlinerPanel?.toggle(),
        'mc:window:controls':    () => window.APP?.controlPanel?.toggle(),
        'mc:window:analysis':    () => window.APP?.analysisPanel?.toggle(),
        'mc:window:rawdata':     () => window.APP?.rawDataPanel?.toggle(),
        'mc:megagraph:update':   () => _buildMegaGraph(),
        'mc:megagraph:save':     () => _saveMegaGraph(),
        'mc:megagraph:load':     () => _loadMegaGraphFromFile(),
    };

    menuBar.on('action', ({ action, item }) => {
        if (action === 'mc:example:load') {
            if (item?.type === 'legionella-venn') {
                _loadLegionellaVenn(item.label);
            } else if (item?.type === 'kegg') {
                _loadKEGGExample(item.mapId, item.label);
            } else if (item?.type === 'reactome') {
                _loadNetworkExample('reactome', item.pathwayId, item.label);
            } else if (item?.type === 'string') {
                _loadNetworkExample('string', item.proteins, item.label);
            } else if (item?.url) {
                _loadExampleFromURL(item.url, item.label);
            }
            return;
        }
        const handler = actionMap[action];
        if (handler) handler();
    });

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

    // ── Vanilla dropdown builder (kept for operations section) ──────────────
    function _mcDropdown(container, label, options, initialValue, onChange) {
        const row = document.createElement('div');
        row.className = 'mc-ctrl-row';
        const lbl = document.createElement('span');
        lbl.className = 'mc-ctrl-label';
        lbl.textContent = label;
        const sel = document.createElement('select');
        sel.className = 'mc-ctrl-select';
        for (const [txt, val] of options) {
            const o = document.createElement('option');
            o.value = val; o.textContent = txt;
            if (val === initialValue) o.selected = true;
            sel.appendChild(o);
        }
        sel.addEventListener('change', () => onChange(sel.value));
        row.append(lbl, sel);
        container.appendChild(row);
        return { rowEl: row, selectEl: sel, labelEl: lbl };
    }

    // ── Boolean Operations section (mounts into PRISM ControlPanel) ────────
    const guiRoot = document.createElement('div');
    guiRoot.id = 'settingsGUI';
    guiRoot.className = 'mc-settings-panel';

    // Operations folder styled like PRISM panel folders
    const opsHdr = document.createElement('div');
    opsHdr.className = 'mc-folder-header';
    opsHdr.textContent = 'Boolean operations';
    opsHdr.style.cssText = 'cursor:pointer; padding:6px 10px; background:rgba(30,30,50,0.6); border-bottom:1px solid #333355; color:#4fc3f7; font-size:13px;';
    const opsBody = document.createElement('div');
    opsBody.className = 'mc-folder-body';
    opsHdr.addEventListener('click', () => opsBody.style.display = opsBody.style.display === 'none' ? '' : 'none');
    guiRoot.append(opsHdr, opsBody);

    MC.ui.booleans = { booleans: false };
    MC.ui.booleansCtrl = null;
    const operandCtrls = [];

    // Boolean toggle
    const boolRow = document.createElement('div');
    boolRow.className = 'mc-ctrl-row';
    const boolLbl = document.createElement('span');
    boolLbl.className = 'mc-ctrl-label';
    boolLbl.textContent = 'boolean';
    const boolChk = document.createElement('input');
    boolChk.type = 'checkbox';
    boolChk.className = 'mc-ctrl-checkbox';
    boolChk.checked = false;
    boolChk.addEventListener('change', () => {
        MC.ui.booleans.booleans = boolChk.checked;
        // Mutual exclusivity: disable Venn when Boolean enabled
        if (boolChk.checked && MC.ui.venn.enabled) {
            _resetVennState();
            _setVennControlsEnabled(false);
        }
        updateOperandsEnabled(boolChk.checked);
        try { updateRender.rebuildGeometry(); }
        finally {
            if (typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
                MC.functions.ensureSceneGraphMatchesBooleanMode();
            }
        }
    });
    boolRow.append(boolLbl, boolChk);
    opsBody.appendChild(boolRow);
    MC.ui.booleansCtrl = {
        updateDisplay() { boolChk.checked = !!MC.ui.booleans.booleans; }
    };

    // Operand A
    MC.ui.ctrlA = _mcDropdown(opsBody, 'operand A', [['none', 'none']], 'none', onA);
    MC.ui.operand_A = MC.ui.ctrlA.selectEl;
    operandCtrls.push(MC.ui.ctrlA);

    // Operand B
    MC.ui.ctrlB = _mcDropdown(opsBody, 'operand B', [['none', 'none']], 'none', onB);
    MC.ui.operand_B = MC.ui.ctrlB.selectEl;
    operandCtrls.push(MC.ui.ctrlB);

    // Operator
    MC.ui.booleanOperator = _mcDropdown(opsBody, 'operator', [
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
            rowEl.classList.toggle('mc-ctrl-disabled', !enabled);
            selectEl.disabled = !enabled;
        }
    }
    MC.ui.updateOperandsEnabled = updateOperandsEnabled;
    updateOperandsEnabled(false);

    // ── Venn / Multi-sample section (inside Boolean Operations body) ────
    const vennSep = document.createElement('div');
    vennSep.style.cssText = 'border-top:1px solid #333355; margin:6px 0 4px;';
    opsBody.appendChild(vennSep);

    const vennLabel = document.createElement('div');
    vennLabel.style.cssText = 'color:#4fc3f7; font-size:12px; padding:2px 10px 4px; font-weight:600;';
    vennLabel.textContent = 'Venn / Multi-sample';
    opsBody.appendChild(vennLabel);

    // Venn enable toggle
    const vennEnRow = document.createElement('div');
    vennEnRow.className = 'mc-ctrl-row';
    const vennEnLbl = document.createElement('span');
    vennEnLbl.className = 'mc-ctrl-label';
    vennEnLbl.textContent = 'venn analysis';
    const vennEnChk = document.createElement('input');
    vennEnChk.type = 'checkbox';
    vennEnChk.className = 'mc-ctrl-checkbox';
    vennEnChk.checked = false;
    vennEnChk.addEventListener('change', () => {
        MC.ui.venn.enabled = vennEnChk.checked;
        // Mutual exclusivity: disable Boolean when Venn enabled
        if (vennEnChk.checked && MC.ui.booleans?.booleans) {
            MC.ui.booleans.booleans = false;
            updateOperandsEnabled(false);
            if (MC.ui.booleansCtrl) MC.ui.booleansCtrl.updateDisplay();
            if (MC.ui.__wasBooleanTreeOnce) {
                MC.ui.__wasBooleanTreeOnce = false;
                exitBooleanTreeMode();
            }
        }
        _setVennControlsEnabled(vennEnChk.checked);
        if (vennEnChk.checked) {
            _refreshVennUI();
        } else {
            _revertVennLayout();
            if (MC.ui.__wasVennTreeOnce) exitVennTreeMode();
        }
    });
    vennEnRow.append(vennEnLbl, vennEnChk);
    opsBody.appendChild(vennEnRow);
    MC.ui.vennCtrl = {
        updateDisplay() { vennEnChk.checked = !!MC.ui.venn.enabled; }
    };

    // Sample checkboxes container
    const sampleBoxLabel = document.createElement('div');
    sampleBoxLabel.className = 'mc-ctrl-row';
    sampleBoxLabel.style.cssText = 'color:#889; font-size:11px; padding:4px 10px;';
    sampleBoxLabel.textContent = 'Samples:';
    opsBody.appendChild(sampleBoxLabel);

    const sampleContainer = document.createElement('div');
    sampleContainer.id = 'venn-sample-checkboxes';
    sampleContainer.style.cssText = 'padding:2px 10px; max-height:120px; overflow-y:auto;';
    opsBody.appendChild(sampleContainer);

    // Analysis mode
    const vennModeSel = _mcDropdown(opsBody, 'mode', [
        ['Core (all selected)', 'core'],
        ['Unique (1 only)', 'unique'],
        ['Shared by exactly k', 'exactK'],
        ['Shared by at least k', 'atLeastK'],
        ['Exact combination', 'exact'],
    ], 'core', v => {
        MC.ui.venn.mode = v;
        _updateVennKVisibility();
        if (MC.ui.venn.enabled) _refreshVennUI();
    });

    // k slider row
    const kRow = document.createElement('div');
    kRow.className = 'mc-ctrl-row';
    kRow.id = 'venn-k-row';
    const kLbl = document.createElement('span');
    kLbl.className = 'mc-ctrl-label';
    kLbl.textContent = 'k';
    const kSlider = document.createElement('input');
    kSlider.type = 'range';
    kSlider.min = '1'; kSlider.max = '5'; kSlider.value = '5';
    kSlider.style.cssText = 'flex:1; cursor:pointer;';
    const kVal = document.createElement('span');
    kVal.style.cssText = 'color:#ccc; font-size:12px; min-width:20px; text-align:right;';
    kVal.textContent = '5';
    kSlider.addEventListener('input', () => {
        MC.ui.venn.k = parseInt(kSlider.value, 10);
        kVal.textContent = kSlider.value;
        if (MC.ui.venn.enabled) _refreshVennUI();
    });
    kRow.append(kLbl, kSlider, kVal);
    opsBody.appendChild(kRow);

    // Exact combination dropdown
    const comboRow = document.createElement('div');
    comboRow.className = 'mc-ctrl-row';
    comboRow.id = 'venn-combo-row';
    const comboLbl = document.createElement('span');
    comboLbl.className = 'mc-ctrl-label';
    comboLbl.textContent = 'combination';
    const comboSel = document.createElement('select');
    comboSel.className = 'mc-ctrl-select';
    comboSel.id = 'venn-combo-select';
    comboSel.addEventListener('change', () => {
        MC.ui.venn.exactCombo = comboSel.value;
        if (MC.ui.venn.enabled) _refreshVennUI();
    });
    comboRow.append(comboLbl, comboSel);
    opsBody.appendChild(comboRow);

    // Display mode
    _mcDropdown(opsBody, 'display', [
        ['Isolate', 'isolate'],
        ['Highlight context', 'highlight'],
    ], 'isolate', v => {
        MC.ui.venn.displayMode = v;
        if (MC.ui.venn.enabled) _refreshVennUI();
    });

    // Stats label
    const statsEl = document.createElement('div');
    statsEl.id = 'venn-stats';
    statsEl.style.cssText = 'color:#889; font-size:11px; padding:4px 10px;';
    opsBody.appendChild(statsEl);

    // Venn controls: enable/disable helpers
    const vennCtrls = [vennModeSel, { rowEl: kRow, selectEl: kSlider }, { rowEl: comboRow, selectEl: comboSel }];
    function _setVennControlsEnabled(enabled) {
        for (const c of vennCtrls) {
            c.rowEl.classList.toggle('mc-ctrl-disabled', !enabled);
            if (c.selectEl) c.selectEl.disabled = !enabled;
        }
        sampleContainer.style.opacity = enabled ? '1' : '0.4';
        sampleContainer.style.pointerEvents = enabled ? 'auto' : 'none';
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

    function _refreshVennSampleCheckboxes() {
        sampleContainer.innerHTML = '';
        const project = MC.data.currentProject;
        if (!project?.children?.length) return;

        const selected = new Set(MC.ui.venn.selectedSamples);

        for (const child of project.children) {
            const sampleId = child.id || child.key;
            const name = child.children?.[0]?.name || child.title || sampleId;

            const row = document.createElement('div');
            row.style.cssText = 'display:flex; align-items:center; gap:6px; padding:2px 0;';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = selected.has(sampleId);
            cb.style.cssText = 'cursor:pointer; margin:0;';
            cb.addEventListener('change', () => {
                if (cb.checked) {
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
                // _refreshVennUI handles N < 2 safely (A3)
                if (MC.ui.venn.enabled) _refreshVennUI();
            });

            const lbl = document.createElement('span');
            lbl.style.cssText = 'color:#ccc; font-size:12px;';
            lbl.textContent = name;

            row.append(cb, lbl);
            sampleContainer.appendChild(row);
        }

        // Update k slider max
        const N = MC.ui.venn.selectedSamples.length;
        kSlider.max = String(Math.max(1, N));
        kVal.textContent = kSlider.value;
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

    // Boolean ops stay detached until ACTIVE_DATASET_CHANGED mounts them
    // into the analysis panel for METAGENOME datasets.
    // Fall back to settingsPanel only if no PRISM panels exist.
    if (!window.APP?.analysisPanel) {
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

    updateRender.mouse.x = (event.clientX / window.innerWidth) * 2 - 1;
    updateRender.mouse.y = - (event.clientY / window.innerHeight) * 2 + 1;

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
