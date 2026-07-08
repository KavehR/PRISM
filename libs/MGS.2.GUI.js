import { GUI } from './lil-gui.esm.min.js';

import * as updateRender from './MGS.2.geometry.js';
import * as bioModels from './MGS.2.js';
import * as UI from './ui.js';
import { MC } from './MGS.2.state.js';
//----------------------------------------------------------------------------------------- GUI functions
export let fileGUIParameters, settingsGUIParameters;
let settingsGUI;
let orbitControls;

MC.data.currentProject = new bioModels.MCProject();
MC.data.currentSample = new bioModels.Sample();

MC.data.allProjects = [];

MC.ui.ui = new UI.UI(updateRender.canvas, updateRender.renderer, updateRender.camera);

export let depthWrite = false;



// jqueryui defaults
$.extend($.ui.dialog.prototype.options, {
    create: function () {
        var $this = $(this);

        // focus first button and bind enter to it
        $this.parent().find('.ui-dialog-buttonpane button:first').focus();
        $this.keypress(function (e) {
            if (e.keyCode == $.ui.keyCode.ENTER) {
                $this.parent().find('.ui-dialog-buttonpane button:first').click();
                return false;
            }
        });
    }
});

function onWindowResize() {
    const w = sceneContainer.clientWidth;
    const h = sceneContainer.clientHeight;
    updateRender.camera.aspect = w / h;
    updateRender.camera.updateProjectionMatrix();
    updateRender.renderer.setSize(w, h);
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

            // jQuery-UI selectmenus + boolean toggle
            // Prefer the real select elements created by addJQueryUISelectToController (selectEl),
            // and gracefully fallback to #operand_A/#operand_B if present.
            const jqState = {
                // operands
                operand_A:
                    (MC.ui.ctrlA && MC.ui.ctrlA.selectEl && MC.ui.ctrlA.selectEl.value) ||
                    ($("#operand_A").length ? $("#operand_A").val() : null) || null,
                operand_B:
                    (MC.ui.ctrlB && MC.ui.ctrlB.selectEl && MC.ui.ctrlB.selectEl.value) ||
                    ($("#operand_B").length ? $("#operand_B").val() : null) || null,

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
                        }

                        // 2. Branch on how many true data‑folders we found:
                        if (usablePrefixes.length > 1) {
                            // multiple choices → show dialog
                            // build the selectmenu element
                            const $select = $('<select id="folderSelect">').append(
                                usablePrefixes.map(p => $('<option>').val(p).text(p))
                            );

                            // wrap into dialog
                            const $dialog = $('<div id="folderChoiceDialog">').append(
                                $('<p>').text('Multiple data folders detected. Please select which one to keep:'),
                                $select
                            );

                            // open the dialog
                            $dialog.dialog({
                                modal: true,
                                title: 'Select data folder',
                                width: 350,
                                create: function () {
                                    // turn the select into a themed Selectmenu
                                    $select.selectmenu({
                                        width: '100%'
                                    });
                                },
                                buttons: {
                                    'OK': function () {
                                        const choice = $select.val();
                                        const filtered = importedArchive.filter(item =>
                                            item.relativePath.startsWith(choice)
                                        );
                                        $(this).dialog('destroy').remove();
                                        handleArchive(filtered);
                                    }
                                },
                                close: function () {
                                    $(this).dialog('destroy').remove();
                                    handleArchive(importedArchive);
                                }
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
                $.each(datasetsOptions, (_, option) => {
                    optionsMarkup += `<option value="${option[0]}">${option[1]}</option>`;
                });

                // 2) Replace operand A’s <select>
                MC.ui.operand_A.empty().append(optionsMarkup).selectmenu("refresh");
                // 3) Replace operand B’s <select>
                MC.ui.operand_B.empty().append(optionsMarkup).selectmenu("refresh");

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
                const allValues = MC.ui.operand_A.find("option").map((_, opt) => opt.value).get();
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
                        if (typeof updateOperandsEnabled === 'function') {
                            updateOperandsEnabled(false);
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
                        $(MC.ui.booleanOperator.selectEl).selectmenu('refresh');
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
                            $(rxSel).selectmenu('refresh');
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
                            $(pwSel).selectmenu('refresh');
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
                    if (typeof updateOperandsEnabled === 'function') {
                        updateOperandsEnabled(true);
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


    fileGUIParameters = {

        newMCProject: function () {
            newMCProject.click();
        },

        loadMGPFile: function () {
            loadMGPFile.click();
        },

        saveMGPFileAs: function () {
            saveMGPFileAs.click();
        },
        /*
                loadData: function () {
                    loadMGSFile.click();
                },
        
                saveData: function () {
        
                    saveMGSFileButton.click();
        
                },
        
                saveSelection: function () {
                    saveSelectionButton.click();
                },
                */

        importCompressed: function () {
            loadZipFile.click();
        },

        exportCompressed: function () {
            document.getElementById('loadFileInputElement').click();
        }
    };

    const fileGUI = new GUI({ width: 100 });
    fileGUI.domElement.id = 'fileGUI';

    fileGUI.add(fileGUIParameters, 'newMCProject').name('New project...');

    fileGUI.add(fileGUIParameters, 'loadMGPFile').name('Load project..');

    fileGUI.add(fileGUIParameters, 'saveMGPFileAs').name('Save project as...');
    /*
        fileGUI.add(fileGUIParameters, 'loadData').name('Load sample...');
    
        fileGUI.add(fileGUIParameters, 'saveData').name('Save sample as...');
    
        fileGUI.add(fileGUIParameters, 'saveSelection').name('Save selection as...');
        */

    fileGUI.add(fileGUIParameters, 'importCompressed').name('Import (MetaDAG) zip...');

    fileGUI.add(fileGUIParameters, 'exportCompressed').name('Export (MetaDAG) zip...');

    //console.log(fileGUI.domElement.onMouseOver);

    fileGUI.$title.innerHTML = "File";

    fileGUI.close();

    fileGUI.domElement.onMouseOver = "fileGUI.open();";

    fileGUI.domElement.addEventListener('mouseover', onMouseOverFile, false);
    fileGUI.domElement.addEventListener('mouseout', onMouseOutFile, false);


    function onMouseOverFile() {
        event.preventDefault();
        fileGUI.open();
    }

    function onMouseOutFile() {
        event.preventDefault();
        fileGUI.close();
    }



}

export function createGUI() {

    // ── “Create” menu ───────────────────────────────────────────────────────────────
    const createGUI = new GUI({ width: 80 });
    createGUI.domElement.style.marginLeft = '120px';
    createGUI.domElement.id = 'createGUI';

    const createGUIParameters = {
        createMetagenome: () => {
            // 1) Create & append the dialog container
            const $dlg = $('<div>', { id: 'createMetagenomeDialog' })
                .append(
                    $('<form>').append(
                        $('<label>').text('Name: '),
                        $('<input>', { type: 'text', id: 'newName', required: true })
                    )
                )
                .appendTo('body');

            // 2) Turn it into a jQuery UI dialog
            $dlg.dialog({
                title: 'New Metagenome',
                modal: true,
                autoOpen: true,
                buttons: {
                    OK: function () {
                        const sampleId = $('#newSampleId').val().trim();
                        if (!sampleId) {
                            alert('Please enter a name');
                            return;
                        }
                        // your creation logic here:
                        const mg = new Metagenome(sampleId);
                        //project.addMetagenome(mg);

                        $(this).dialog('close');
                    },
                    Cancel: function () {
                        $(this).dialog('close');
                    }
                },
                close: function () {
                    // remove it when done
                    $(this).dialog('destroy').remove();
                }
            });
        },
        createOrganism: () => { updateRender.openTaxonomyGraph(); },
        createMetabolism: () => { /* … */ },
        createPathway: () => { /* … */ },
        createReaction: () => {

            // 1) Create & append the dialog container
            const $dlg = $('<div>', { id: 'createReactionDialog' })
                .append(
                    $('<form>').append(
                        $('<label>').text('reaction ID: '),
                        $('<input>', { type: 'text', id: 'newReactionId', required: true })
                    )
                )
                .appendTo('body');

            // 2) Turn it into a jQuery UI dialog
            $dlg.dialog({
                title: 'New Reaction',
                modal: true,
                autoOpen: true,
                buttons: {
                    OK: function () {

                        const sampleId = $('#newReactionId').val().trim();
                        if (!sampleId) {
                            alert('Please enter a name');
                            return;
                        }
                        // your creation logic here:
                        const re = new bioModels.Reaction(sampleId);

                        MC.data.currentProject.addReaction(re);
                        //project.addMetagenome(re);
                        //console.log(currentProject);

                        updateRender.createReactionsGeometry(re);

                        $(this).dialog('close');
                    },
                    Cancel: function () {
                        $(this).dialog('close');
                    }
                },
                close: function () {
                    // remove it when done
                    $(this).dialog('destroy').remove();
                }
            });


        },
        createEnzyme: () => { /* … */ },
        createEnzymeSubType: () => { /* … allow user to pick subclass */ },
        createGene: () => { /* … */ }
    };

    createGUI.add(createGUIParameters, 'createMetagenome').name('Metagenome');
    createGUI.add(createGUIParameters, 'createOrganism').name('Organism');
    createGUI.add(createGUIParameters, 'createMetabolism').name('Metabolism');
    createGUI.add(createGUIParameters, 'createPathway').name('Pathway');
    createGUI.add(createGUIParameters, 'createReaction').name('Reaction');
    createGUI.add(createGUIParameters, 'createEnzyme').name('Enzyme');
    createGUI.add(createGUIParameters, 'createEnzymeSubType').name('Custom Enzyme SubType');
    /*createGUI.add(createGUIParameters, 'createGene').name('Gene');*/

    createGUI.$title.innerHTML = 'Create';
    createGUI.close();

    createGUI.domElement.onMouseOver = "createGUI.open();";

    createGUI.domElement.addEventListener('mouseover', onMouseOverFile, false);
    createGUI.domElement.addEventListener('mouseout', onMouseOutFile, false);

    function onMouseOverFile() {
        event.preventDefault();
        createGUI.open();
    }

    function onMouseOutFile() {
        event.preventDefault();
        createGUI.close();
    }
    // ────────────────────────────────────────────────────────────────────────────────
}
let guard = false;
// 6) when A changes
function onA(val) {

    if (guard) return;
    MC.ui.operand_A = val;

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
        $(MC.ui.ctrlB.selectEl).selectmenu('refresh');
        MC.ui.operand_B = other;

        updateRender.rebuildGeometry();
        guard = false;
    }
}

// B’s handler
function onB(val) {

    if (guard) return;
    MC.ui.operand_B = val;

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
        $(MC.ui.ctrlA.selectEl).selectmenu('refresh');
        MC.ui.operand_A = other;

        updateRender.rebuildGeometry();
        guard = false;
    }
}

// ────────────────────────────────────────────────────────────────────────────────
// Examples menu (next to Create) — loads a .mgp from a URL just like loadMGPFile
// ────────────────────────────────────────────────────────────────────────────────
export function createExamplesGUI() {
    // 1) Define the examples list (label, url)
    const examplesList = [
        ["Korean vs Western diet", "https://prism.ciesm.org/metacube/data/LastKoreanWestern.mgp"]/*,
        ["Korean and Western pathways (local)", "Giuseppe/LastKoreanWestern.mgp"]*/
    ];

    // 2) Build the lil-gui panel
    const examplesGUI = new GUI({ width: 160 });
    examplesGUI.domElement.id = 'examplesGUI';
    examplesGUI.domElement.style.marginLeft = '250px';
    examplesGUI.$title.innerHTML = "Examples";
    examplesGUI.close();

    // 3) Add hover behavior
    examplesGUI.domElement.addEventListener('mouseover', () => examplesGUI.open(), false);
    examplesGUI.domElement.addEventListener('mouseout', () => examplesGUI.close(), false);

    // 4) Add one button per example
    for (let i = 0; i < examplesList.length; i++) {
        const label = examplesList[i][0];
        const url = examplesList[i][1];

        const action = {};
        action[label] = async () => {
            try {
                console.info("[Examples] Loading example:", label);

                // Fetch the remote .mgp file
                const resp = await fetch(url, { mode: "cors" });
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
                MC.ui.operand_A.empty().append(optionsMarkup).selectmenu("refresh");
                // 3) Replace operand B’s <select>
                MC.ui.operand_B.empty().append(optionsMarkup).selectmenu("refresh");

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
                const allValues = MC.ui.operand_A.find("option").map((_, opt) => opt.value).get();
                const pickFirst = () => allValues[0] || "";

                // (B) Restore boolean enable and operator BEFORE operands/operator cause rebuilds
                if (savedJQ) {
                    // boolean enabler
                    if (typeof savedJQ.booleans === 'boolean' && MC.ui.booleans) {
                        MC.ui.booleans.booleans = savedJQ.booleans;
                        if (typeof updateOperandsEnabled === 'function') {
                            updateOperandsEnabled(savedJQ.booleans);
                        }
                    }

                    // Mirror restored value into the lil-gui checkbox WITHOUT firing onChange:
                    if (MC.ui.booleansCtrl && typeof MC.ui.booleansCtrl.updateDisplay === 'function') {
                        MC.ui.booleansCtrl.updateDisplay();
                    }


                    // operator
                    if (savedJQ.operator && MC.ui.booleanOperator && MC.ui.booleanOperator.selectEl) {
                        MC.ui.booleanOperator.selectEl.value = savedJQ.operator;
                        $(MC.ui.booleanOperator.selectEl).selectmenu('refresh');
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
                            $(rxSel).selectmenu('refresh');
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
                            $(pwSel).selectmenu('refresh');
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
                    if (typeof updateOperandsEnabled === 'function') {
                        updateOperandsEnabled(true);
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
        };

        examplesGUI.add(action, label);
    }
}

export function createWindowsGUI() {
    const windowsGUI = new GUI({ width: 120 });
    windowsGUI.domElement.id = 'windowsGUI';
    windowsGUI.domElement.style.marginLeft = '420px';
    windowsGUI.$title.innerHTML = "Windows";
    windowsGUI.close();

    // Add hover behavior
    windowsGUI.domElement.addEventListener('mouseover', () => windowsGUI.open(), false);
    windowsGUI.domElement.addEventListener('mouseout', () => windowsGUI.close(), false);


    const windowsGUIParameters = {
        sceneGraph: function () {
            const $dialog = $("#sceneGraphDialog");
            if ($dialog.length === 0) {
                console.error('sceneGraphDialog element not found');
                return;
            }

            // Check if dialog instance exists and is initialized
            if ($dialog.dialog('instance')) {
                // Dialog exists, just open it
                if (!$dialog.dialog('isOpen')) {
                    $dialog.dialog('open');
                }
            }
        },
        taxonomyGraph: function () {
            const $dialog = $("#TaxonomyGraphDialog");
            if ($dialog.length === 0) {
                console.error('TaxonomyGraphDialog element not found');
                return;
            }

            // Check if dialog instance exists and is initialized
            if ($dialog.dialog('instance')) {
                // Dialog exists, just open it
                if (!$dialog.dialog('isOpen')) {
                    $dialog.dialog('open');
                }
            }
            else {

                MC.ui.ui.initTaxonomyGraphDialog();
            }
        }
    };

    windowsGUI.add(windowsGUIParameters, 'taxonomyGraph').name('Taxonomy Graph');

    windowsGUI.add(windowsGUIParameters, 'sceneGraph').name('Scene Graph');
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

    const settingsGUI = new GUI({ width: 300 });

    // Store lil-gui controllers so we can refresh them without firing onChange
    MC.ui._settingsCtrls = MC.ui._settingsCtrls || {};


    window.dispatchEvent(new Event('MC_UI:ready'));

    /*    // 1) root container
        const guiElSG = settingsGUI.domElement;
        guiElSG.classList.add('ui-widget', 'ui-widget-content', 'ui-corner-all');
    
        // 2) the title bar
        const titleEl = guiElSG.querySelector('.title');
        if (titleEl) {
            titleEl.classList.add('ui-widget-header', 'ui-corner-top', 'ui-corner-all');
        }
    
        // 3) each folder header
        guiElSG.querySelectorAll('.folder > .title').forEach(el => {
            el.classList.add('ui-widget-header', 'ui-corner-all');
        });
    
        // 4) each controller row
        guiElSG.querySelectorAll('.controller').forEach(el => {
            el.classList.add('ui-widget-content');
        });
    
        // 5) buttons & selects & inputs
        guiElSG.querySelectorAll('button, .button, select, input').forEach(el => {
            // use jQuery‑UI’s button theming
            el.classList.add('ui-button', 'ui-widget', 'ui-state-default', 'ui-corner-all');
    
            // if you want the hover states:
            el.addEventListener('mouseenter', () => el.classList.add('ui-state-hover'));
            el.addEventListener('mouseleave', () => el.classList.remove('ui-state-hover'));
        });
    */

    const settingsPanel = document.getElementById("settingsPanel");

    const el = settingsGUI.domElement;
    el.style.position = 'absolute';
    el.style.top = '0px';
    el.style.right = '0px';
    el.style.overflow = 'auto';
    el.style.minWidth = '150px';

    settingsGUI.domElement.id = 'settingsGUI';





    function makeResizable(panel) {
        const leftHandle = panel.querySelector('.resizer.left');
        const bottomHandle = panel.querySelector('.resizer.bottom');

        let startX, startY;
        let startW, startH;

        function onLeftDown(e) {
            e.preventDefault();
            startX = e.clientX;
            startW = panel.getBoundingClientRect().width;
            document.addEventListener('mousemove', onLeftMove);
            document.addEventListener('mouseup', onUp);
        }
        function onLeftMove(e) {
            const dx = startX - e.clientX;
            const newW = startW + dx;
            if (newW >= parseFloat(getComputedStyle(panel).minWidth)) {
                panel.style.width = `${newW}px`;
            }
        }
        /*
                function onBottomDown(e) {
                    e.preventDefault();
                    startY = e.clientY;
                    startH = panel.getBoundingClientRect().height;
                    document.addEventListener('mousemove', onBottomMove);
                    document.addEventListener('mouseup', onUp);
                }
                function onBottomMove(e) {
                    const dy = e.clientY - startY;
                    const newH = startH + dy;
                    if (newH >= parseFloat(getComputedStyle(panel).minHeight)) {
                        panel.style.height = `${newH}px`;
                    }
                }
        */
        function onUp() {
            document.removeEventListener('mousemove', onLeftMove);
            //document.removeEventListener('mousemove', onBottomMove);
            document.removeEventListener('mouseup', onUp);
        }

        leftHandle.addEventListener('mousedown', onLeftDown);
        //bottomHandle.addEventListener('mousedown', onBottomDown);
    }





    //gui.add(settingsGUIParameters, 'display_all_reactions_labels').name('display all reactions labels');

    //gui.add(settingsGUIParameters, 'common_reaction').name('Highlight reaction on all pathways').onChange(selectCommonReaction);

    MC.ui._settingsCtrls.reactions_opacity = settingsGUI.add(settingsGUIParameters, 'reactions_opacity', 0.0, 1.0, 0.01).name('all reactions opacity').onChange(updateRender.updateReactionsOpacity);
    MC.ui._settingsCtrls.links_opacity = settingsGUI.add(settingsGUIParameters, 'links_opacity', 0.0, 1.0, 0.01).name('all links opacity').onChange(updateRender.updateLinksOpacity);
    MC.ui._settingsCtrls.pathways_opacity = settingsGUI.add(settingsGUIParameters, 'pathways_opacity', 0.0, 1.0, 0.01).name('all pathways opacity').onChange(updateRender.updatePathwaysOpacity);
    MC.ui._settingsCtrls.grid_opacity = settingsGUI.add(settingsGUIParameters, 'grid_opacity', 0.0, 1.0, 0.01).name('grid opacity').onChange(updateRender.updateGridOpacity);
    MC.ui._settingsCtrls.reactions_X_scale = settingsGUI.add(settingsGUIParameters, 'reactions_X_scale', 0.01, 20.000, 0.01).name('reactions X scale').onChange(updateRender.updateReactionsScale);
    MC.ui._settingsCtrls.reactions_Y_scale = settingsGUI.add(settingsGUIParameters, 'reactions_Y_scale', 0.01, 20.000, 0.01).name('reactions Y scale').onChange(updateRender.updateReactionsScale);
    MC.ui._settingsCtrls.reactions_Z_scale = settingsGUI.add(settingsGUIParameters, 'reactions_Z_scale', 0.01, 20.000, 0.01).name('reactions Z scale').onChange(updateRender.updateReactionsScale);




    const sortFolder = settingsGUI.addFolder('sort');

    function addJQueryUISelectToController({ folder, label, options, initialValue, onChange }) {
        const holder = { [label]: initialValue };
        const ctrl = folder.add(holder, label);

        const view = ctrl.domElement;      // <div class="view">
        const row = view.parentElement;   // <div class="controller">
        const labelEl = row.children[0];      // ALWAYS the <div class="name">

        // strip lil‑gui’s native widget
        view.querySelector('input, select')?.remove();
        const widget = row.querySelector('.widget');
        if (widget?.querySelector('select')) widget.remove();

        // build & insert our <select>
        const sel = document.createElement('select');
        sel.style.minWidth = '140px';
        for (const [txt, val] of options) {
            const o = document.createElement('option');
            o.value = val;
            o.textContent = txt;
            if (val === initialValue) o.selected = true;
            sel.appendChild(o);
        }
        view.appendChild(sel);

        const men = $(sel).selectmenu({
            width: sel.style.minWidth,
            change: (_e, ui) => {

                onChange(ui.item.value);
                ctrl.updateDisplay();
            }
        });

        // upgrade to jQuery‑UI
        if (label === "operand A") {
            MC.ui.operand_A = men;
        }
        else if (label === "operand B") {
            MC.ui.operand_B = men;

        }


        // your existing margin hack:
        document
            .getElementById(men[0].id + '-button')
            .style.marginLeft = '-200px';

        // hide the hover icon
        row.querySelector('.controller-icon')?.classList.add('hidden');

        return { rowEl: row, selectEl: sel, labelEl };
    }





    // then your two calls remain the same...
    addJQueryUISelectToController({
        folder: sortFolder,
        label: 'reactions by',
        options: [
            ['reaction name', 'reaction'],
            ['pathway name', 'pathway'],
            ['reactions occurrences', 'occurrence'],
            ['primary pathway', 'primaryPathway'],
            ['median pathway', 'medianPathway']

        ],
        initialValue: 'reaction',
        onChange: v => {
            MC.settings.sortReactionsBy = v;
            updateRender.rebuildGeometry();
        }
    });

    addJQueryUISelectToController({
        folder: sortFolder,
        label: 'pathways by',
        options: [
            ['reaction name', 'reaction'],
            ['pathway name', 'pathway'],
            ['reactions occurrences', 'occurrence'],
            ['top enzyme', 'topEnzyme'],
            ['median reaction', 'medianReaction']
        ],
        initialValue: 'pathway',
        onChange: v => {
            MC.settings.sortPathwaysBy = v;
            updateRender.rebuildGeometry();
        }
    });


    const operationsFolder = settingsGUI.addFolder('operations');
    MC.ui.booleans = { booleans: false };
    MC.ui.booleansCtrl = null; // NEW: keep a reference; used on load to refresh the UI
    const controls = [];  // only operand rows go here

    MC.ui.booleansCtrl = operationsFolder
        .add(MC.ui.booleans, 'booleans')
        .name('boolean')
        .onChange(enabled => {
            updateOperandsEnabled(enabled);
            try { updateRender.rebuildGeometry(); }
            finally {
                if (typeof MC.functions.ensureSceneGraphMatchesBooleanMode === 'function') {
                    MC.functions.ensureSceneGraphMatchesBooleanMode();
                }
            }
        });



    // Operand A
    MC.ui.ctrlA = addJQueryUISelectToController({
        folder: operationsFolder,
        label: 'operand A',
        options: [["none", "none"]],
        initialValue: 'none',
        onChange: onA
    });
    controls.push(MC.ui.ctrlA);


    // Operand B
    MC.ui.ctrlB = addJQueryUISelectToController({
        folder: operationsFolder,
        label: 'operand B',
        options: [["none", "none"]],
        initialValue: 'none',
        onChange: onB
    });
    controls.push(MC.ui.ctrlB);

    MC.ui.booleanOperator = addJQueryUISelectToController({
        folder: operationsFolder,
        label: 'operator',
        options: [
            ['union A ∪ B', 'A∪B'],
            ['intersection A ∩ B', 'A∩B'],
            ['difference A \∖ B', 'A∧¬B'],
            ['difference B \∖ A', 'B∧¬A'],
            ['sym. diff. A △ B', 'A△B']

        ],
        initialValue: '',
        onChange: v => {
            updateRender.rebuildGeometry();

            // If boolean mode is active, refresh the tree to reflect the new result
            if (MC.ui.booleans && (typeof MC.ui.booleans.booleans === 'boolean') && MC.ui.booleans.booleans) {
                ensureSceneGraphMatchesBooleanMode();
            }
        }

    });

    controls.push(MC.ui.booleanOperator);


    // Shared enabler
    MC.ui.updateOperandsEnabled = function (enabled) {
        for (const { rowEl, selectEl, labelEl } of controls) {
            selectEl.parentElement.classList.toggle('ui-state-disabled', !enabled);
            $(selectEl).selectmenu(enabled ? 'enable' : 'disable');
        }
    }

    // Initialize on page load
    updateOperandsEnabled(booleans.booleans);




    const panel = document.getElementById('settingsPanel');
    const guiEl = settingsGUI.domElement;

    const { width, height } = guiEl.getBoundingClientRect();
    //panel.style.width = `${width}px`;
    panel.style.height = height + "px";

    const initialHeight = height;


    panel.appendChild(settingsGUI.domElement);




    makeResizable(panel);


    settingsGUI.onOpenClose(changedGUI => {

    });





}

function onMouseMove(event) {

    event.preventDefault();

    const rect = updateRender.renderer.domElement.getBoundingClientRect();

    // 2) compute mouse in [-1,1] based on the canvas, not the window
    updateRender.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    updateRender.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    //raycaster.setFromCamera(mouse, camera);


}

function onMouseUp(event) {

    event.preventDefault();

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
