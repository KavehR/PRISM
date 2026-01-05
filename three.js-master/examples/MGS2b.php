<!DOCTYPE html>
<html lang="en">
    <head>
        <title>MetaGenomic Sampler 0.1b</title>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, user-scalable=no, minimum-scale=1.0, maximum-scale=1.0">
        <link type="text/css" rel="stylesheet" href="main.css">
        <style>
        .lil-gui {
            z-index: 10000000 !important;
        }
        .reactionLabelDiv {
            position: relative;
            color: #5F5;
            font-family: sans-serif;
            font-weight: normal;
            font-size: 11px;
            padding: 5px;
            background: rgba( 0, 0, 66, 0.9 );
            -webkit-text-stroke-width: 1px;
            -webkit-text-stroke-color:  rgba(0, 0, 0, 0.3);
            border-radius: 10px;
            border: 1px solid rgba(210, 210, 255, 0.2);

user-select: none;
		
	    }

        .gridXLabelsDiv {
            position: relative;
            color: #F55;
            font-family: sans-serif;
            font-weight: normal;
            font-size: 12px;
            padding: 5px;
            -webkit-text-stroke-width: 1px;
            -webkit-text-stroke-color:  rgba(0, 0, 0, 0.3);

            
            /*
            border: 1px solid rgba(210, 210, 255, 0.2);
            */
            user-select: none;
		
	    }

        .gridZLabelsDiv {
            position: relative;
            color: #55F;
            font-family: sans-serif;
            font-weight: normal;
            font-size: 12px;
            padding: 5px;
            -webkit-text-stroke-width: 1px;
            -webkit-text-stroke-color:  rgba(0, 0, 0, 0.3);

            
            /*
            border: 1px solid rgba(210, 210, 255, 0.2);
            */
            user-select: none;
		
	    }

         .reactionLabelDiv:hover {
            
            user-select: none;

		
	    }

        .pathwayLabel {
            position: relative;
            color: #006;
            font-family: sans-serif;
            font-size: 11px;
            padding: 5px;
            padding-left: 5px;
            padding-right: 5px;
            background: rgba( 150, 150, 255, 0.7 );
            -webkit-text-stroke-width: 1px;
            -webkit-text-stroke-color:  rgba(0, 0, 0, 0.3);
            border-radius: 3px;
            border: 1px solid rgba(120, 120, 255, 0.2);
            line-height: 11px;
            user-select: none;

        }

        .pathwayLabel:hover {
            color: #5F5;
            font-size: 12px;
            font-weight: bold;
            cursor: pointer;
            -webkit-user-select: none;
            user-select: none;

        }

        	#fileGUI { position: absolute; top: 2px; left: 2px;  }


        .name{
            text-align: left;
            padding-left: 5px;
        }

        </style>
        
        <script type="importmap">
        {
            "imports": {
                "three": "../build/three.module.js",
                "three/addons/": "./jsm/"
            }
        }
	    </script>

    </head>

    <body>
        <script src="libs/jszip.min.js"></script>
        <script src="libs/sha3.min.js"></script>
        <script>

//---------------------------------------------------------------------------------------------- GUIs variables
            let fileGUIParameters, settingsGUIParameters;



//----------------------------------------------------------------------------------------------/GUIs variables       

            var renderer, labelRenderer, plotsScene, linksScene, labelsScene, camera, raycaster, mouse, gridScene, gridLabelsScene, selectionScene, pathwaysLabelsScene;
            let plotsMesh, linksMesh, voxelMaterial, linksMaterial, pathwaysMaterial, selector, linksLines, pointerSelector, pathwaysPlanes, pathwaysScene;


            var selectedReactions = [];

            var selectedPathways = [];

            var pointedPlot;

            var links = [];

            var labels = [];selector

            let instanceId, previousInstanceId;

            let datasets;

            let reactionsObject = {};

            let linksArray = [];

            let pathways = [];

            let importedArchive = [];

            let samplesReady = false;

            let datasetsFolder;

            let settingsGUI;

/*
            let datasetObject = {};

            datasetObject.name = "KEGG";

            datasetObject.pathways = {};
*/
        </script>
        <script type="module">
            import * as THREE from 'three';
            import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
            import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
            import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

            import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
            import WebGL from 'three/addons/capabilities/WebGL.js';

            import { Line2 } from 'three/addons/lines/Line2.js';
            import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
            import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
            import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

            if (WebGL.isWebGL2Available() === false) { document.body.appendChild(WebGL.getWebGL2ErrorMessage()); }

            function docReady(fn) {
                // see if DOM is already available
                if (document.readyState === "complete" || document.readyState === "interactive") {
                    // call on next available tick
                    setTimeout(fn, 1);
                } else {
                    document.addEventListener("DOMContentLoaded", fn);
                }
            }    

            docReady(function() { console.info("Document ready"); init(); });

            //----------------------------------------------------------------------------------------- settings functions

            function updateReactionsOpacity()
            {

                voxelMaterial.opacity = settingsGUIParameters.reactions_opacity;
            }

            function updateLinksOpacity()
            {

                linksMaterial.opacity = settingsGUIParameters.links_opacity;
            }

            function updatePathwaysOpacity()
            {

                pathwaysMaterial.opacity = settingsGUIParameters.pathways_opacity;

                for(let i = 0; i < pathwaysLabelsScene.children.length; i++){

                    pathwaysScene.children[i].material.opacity = settingsGUIParameters.pathways_opacity;

                }
            }

            function updateGridOpacity()
            {


                for (let i = 0; i < gridScene.children[1].children.length; i++){
                    gridScene.children[1].children[i].material.opacity = settingsGUIParameters.grid_opacity;
                }
            }

            function countPathways(dataset)
            {

                let previousPathway = "";

                let count = 0;

                for(let i = 0; i < dataset.data.length; i++){

                    if(previousPathway !== dataset.data[i][0]){
                        previousPathway = dataset.data[i][0];
                        count++;
                    }
                }

                return count;
            
            }

            function selectCommonReaction()
            {

                if(GUIParameters.common_reaction)
                {

                }
            }

            //---------------------------------------------------------------------------------------- /settings functions


            //---------------------------------------------------------------------------------------- data parser functions


            function parseArchive(importedArchive)
            {
                console.log(importedArchive[0].relativePath.split("/")[0]);

                let newDataset = {name: importedArchive[0].relativePath.split("/")[0], data: []};


                let mainArray = [];

                let x = 0;
                let y = 0;
                let z = 0;

                const xRes = 100;

                for(var i = 0; i < importedArchive.length; i++)
                {


                    if(importedArchive[i].content !== "")
                    {
                        let pathwayArray = importedArchive[i].relativePath.split("/");

                        //console.log(pathwayArray);

                        if(pathwayArray[pathwayArray.length-1].substr(pathwayArray[pathwayArray.length-1].length - 5 === ".csv") || pathwayArray[pathwayArray.length-1].substr(pathwayArray[pathwayArray.length-1].length - 5 === ".CSV"))
                        {
                            let pathwayName = pathwayArray[pathwayArray.length-1].replace('.csv', '');
                            pathwayName = pathwayName.replace('.CSV', '');

                            //importedArchive[i].content

                            let pathwayContentArray = importedArchive[i].content.split("\n");

                            pathwayContentArray.shift();

                            pathwayContentArray = pathwayContentArray.filter(n => n);

                            //console.log(pathwayContentArray);

                            for(let j = 0; j < pathwayContentArray.length; j++)
                            {
                                pathwayContentArray[j] = pathwayContentArray[j].replaceAll('"','');
                                let line = pathwayContentArray[j].split(";");

                                if(line[1] !== undefined && pathwayContentArray[j] !== "")
                                {
                                    //console.log(line[1]);
                                    if(line[1].substr(0,1) === "R")
                                    {
                                        let pr = line[1].split(")");
                                        if(pr.length  > 2)
                                            console.log("error: cannot import this element => " + pathwayContentArray[j]);

                                        let par = line[1].split("(");
                                        par[par.length-1] = par[par.length-1].replaceAll(")","");



                                        if(par[0].includes("|") && par[1].includes("|"))
                                        {
                                            //console.log(line[1]);

                                            const pipesLeft = par[0].split("|");
                                            const pipesRight = par[1].split("|");

                                            for(let k = 0; k < pipesLeft.length; k++){

                                                for(let l = 0; l < pipesRight.length; l++){

                                                    const final = pipesLeft[k]+"("+pipesRight[l]+")";
                                                    
                                                    //console.log(final);

                                                    mainArray.push([pathwayName, line[0], final, x, y, z]);

                                                }

                                            }

                                        }

                                        else if(par[0].includes("|"))
                                        {

                                            const pipes = par[0].split("|");

                                            for(let k = 0; k < pipes.length; k++){

                                                const final = pipes[k]+"("+par[1]+")";

                                                mainArray.push([pathwayName, line[0], final, x, y, z]);

                                            }

                                        }

                                        else if(par[1].includes("|"))
                                        {

                                            const pipes = par[1].split("|");

                                            for(let k = 0; k < pipes.length; k++){

                                                const final = par[0]+"("+pipes[k]+")";

                                                mainArray.push([pathwayName, line[0], final, x, y, z]);

                                            }

                                        }

                                        else
                                        {
                                            mainArray.push([pathwayName, line[0], line[1], x, y, z]);
                                        }




                                    }
                                    
                                
                                }
                                else    
                                {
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

                let lastReact = "";

                for(let i = 0; i < mainArray.length; i++)
                {
                    if (lastReact !== mainArray[i][2]) {

                        if (lastReact === "")
                            {lastReact = mainArray[i][2];}

                        else if(x > xRes)
                        {
                            x = 0;
                            z += 1;
                            lastReact = mainArray[i][2];
                        }

                        else {
                            x += 1;
                            lastReact = mainArray[i][2];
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

                for(let i = 0; i < mainArray.length; i++)
                {
                    if (lastPathway !== mainArray[i][0]) {


                        if(lastPathway !== "")
                            y++;

                        lastPathway = mainArray[i][0];


                    }


                    mainArray[i][4] = y;
                    
                }
                
                console.log(mainArray);

                newDataset.data = mainArray;

                return newDataset;
                //console.log(newDataset);
            
            }

            //---------------------------------------------------------------------------------------- /data parser functions

            //----------------------------------------------------------------------------------------- GUI functions
            
            function createFileGUI()
            {

                let loadMGSFile = document.createElement( 'input' );

                loadMGSFile.id = "loadMGSFile";
                loadMGSFile.type = "file";
                loadMGSFile.style.display = "none";
                loadMGSFile.accept = ".mgs,.mgp";

                let loadZipFile = document.createElement( 'input' );

                loadZipFile.id = "loadZipFile";
                loadZipFile.type = "file";
                loadZipFile.style.display = "none";
                loadZipFile.accept = ".zip";



                let saveFileButton = document.createElement( 'button' );

                saveFileButton.id = "saveFileInputElement";
                saveFileButton.style.display = "none";



                saveFileButton.addEventListener('click', async () => {
                    if (window.showSaveFilePicker) {
                            // Using File System Access API for supported browsers
                            const options = {
                                types: [{
                                    description: 'MetaGenomic Sampler Files',
                                    accept: {'application/mgs': ['.mgs', '.mgp']}
                                }],
                                suggestedName: 'NewSample.mgs'
                            };

                            try {
                                const fileHandle = await window.showSaveFilePicker(options);
                                const writableStream = await fileHandle.createWritable();
                                const content = 'Hello, world!';
                                await writableStream.write(content);
                                await writableStream.close();
                                alert('File saved successfully!');
                            } catch (error) {
                                if (error.name !== 'AbortError') {
                                    console.error('Save file error:', error);
                                }
                            }
                    } 
                    else 
                    {
                        const fileName = prompt('Enter file name:', 'NewSample');
                        if (fileName) {



                            const content = 'Hello, world!';
                            let sampleObject = 
                            {
                                date :                            
                            
                            };








                            const blob = new Blob([content], { type: 'application/mgs' });
                            const link = document.createElement('a');
                            link.href = URL.createObjectURL(blob);
                            link.download = fileName+".mgs";
                            link.click();
                        }
                            
                    }
                });

                

                loadZipFile.addEventListener('change', function(event) {
                    const file = event.target.files[0];
                    if (file) {
                        const reader = new FileReader();
                        reader.onload = function(e) {
                            const arrayBuffer = e.target.result;
                            JSZip.loadAsync(arrayBuffer).then(function(zip) {
                                // Array to store promises for asynchronous operations
                                const promises = [];
                                zip.forEach(function(relativePath, zipEntry) {
                                    // Push each async operation's promise to the array
                                    promises.push(zipEntry.async("string").then(function(content) {
                                        // Return object containing relativePath, zipEntry, and content
                                        return { relativePath: relativePath, zipEntry: zipEntry, content: content };
                                    }));
                                });

                                // Wait for all promises to resolve
                                Promise.all(promises).then(function(importedArchive) {
                                    // Once all promises are resolved, call parseArchive
                                    createSample(parseArchive(importedArchive));
                                }).catch(function(error) {
                                    console.error('Error processing zip entries:', error);
                                });
                            }).catch(function(error) {
                                console.error('Error loading zip file:', error);
                            });
                        };
                        reader.readAsArrayBuffer(file);
                    }
                });


                fileGUIParameters = {
			
                    loadData : function() { 
                        loadMGSFile.click();
                    },

                    saveData : function() { 

                        saveFileButton.click();
                        
                    },

                    saveSelection : function() { 
                        document.getElementById('loadFileInputElement').click();
                    },

                    importCompressed : function() { 
                        loadZipFile.click();
                    },

                    exportCompressed : function() { 
                        document.getElementById('loadFileInputElement').click();
                    }
                };

                const fileGUI = new GUI( { width: 100 } );
                fileGUI.domElement.id = 'fileGUI';

                fileGUI.add(fileGUIParameters, 'loadData').name('Load sample...');

                fileGUI.add(fileGUIParameters, 'saveData').name('Save sample as...');

                fileGUI.add(fileGUIParameters, 'saveSelection').name('Save selection as...');

                fileGUI.add(fileGUIParameters, 'importCompressed').name('Import zip...');

                fileGUI.add(fileGUIParameters, 'exportCompressed').name('Export zip...');

                //console.log(fileGUI.domElement.onMouseOver);

                fileGUI.$title.innerHTML = "File";

                fileGUI.close();

                fileGUI.domElement.onMouseOver = "fileGUI.open();";

                fileGUI.domElement.addEventListener('mouseover', onMouseOverFile, false);
                fileGUI.domElement.addEventListener('mouseout', onMouseOutFile, false);

                function onMouseOverFile(){
                    event.preventDefault();
                    fileGUI.open();
                }

                function onMouseOutFile(){
                    event.preventDefault();
                    fileGUI.close();
                }
            }

            function createSettingsGUI()
            {
                settingsGUIParameters = {

                    display_all_reactions_labels: true,
                    common_reaction: true,
                    reactions_opacity: 0.15,
                    links_opacity: 0.15,
                    search_field: "",
                    pathways_opacity: 0.0,
                    grid_opacity: 0.1
                };

                settingsGUI = new GUI({ width: 400 });

                settingsGUI.add(settingsGUIParameters, "search_field").name('search (nodes, labels, pathways)').onChange(function (value) {
                    //console.log(value);

                    selectedReactions = [];
                    selectedPathways = [];

                    for(let i = 0; i < labelsScene.children.length; i++){

                        labelsScene.children[i].visible = false;

                    }

                    for(let i = 0; i < pathwaysLabelsScene.children.length; i++){

                        pathwaysLabelsScene.children[i].visible = false;
                        pathwaysScene.children[i].material.opacity = settingsGUIParameters.pathways_opacity;

                    }

                    const vals = value.split(',');

                    for(var a = 0; a < vals.length; a++){

                        for(var i = 0; i < datasets.length; i++){

                            for(var j = 0; j < datasets[i].data.length; j++){

                                //console.log(datasets[i].data[j][2]);R08764
                                if(vals[a].length > 3 && datasets[i].data[j][2].includes(vals[a]))
                                {
                                    //console.log("match:"+vals[a]+" | "+datasets[i].data[j][2]);

                                    //console.log(datasets[i].data[j][2]);
                                    

                                    selectedReactions.push(j);

                                    //break;

                                }

                                
                                if(vals[a].length > 3 && datasets[i].data[j][1].includes(vals[a]))
                                {
                                    //console.log("match:"+vals[a]+" | "+datasets[i].data[j][2]);

                                    //console.log(datasets[i].data[j][2]);
                                    

                                    selectedReactions.push(j);

                                    //break;

                                }

                                if(vals[a].length > 3 && datasets[i].data[j][0].includes(vals[a]))
                                {
                                    //console.log("match:"+vals[a]+" | "+datasets[i].data[j][2]);

                                    //console.log(datasets[i].data[j][2]);
                                    

                                    selectedReactions.push(j);

                                    //break;

                                }
                                    

                        
                            }
                        
                        }
                        
                    }

                    

                    //console.log(selectedReactions);

                    selector.remove(...selector.children);

                    for(let i = 0; i < selectedReactions.length; i++){
                    
                        selectReaction(selectedReactions[i]);
                    
                    }
                    
                });

                //gui.add(settingsGUIParameters, 'display_all_reactions_labels').name('display all reactions labels');
                
                //gui.add(settingsGUIParameters, 'common_reaction').name('Highlight reaction on all pathways').onChange(selectCommonReaction);

                settingsGUI.add(settingsGUIParameters, 'reactions_opacity', 0.0, 1.0, 0.01).name('all reactions opacity').onChange(updateReactionsOpacity);
                settingsGUI.add(settingsGUIParameters, 'links_opacity', 0.0, 1.0, 0.01).name('all links opacity').onChange(updateLinksOpacity);
                settingsGUI.add(settingsGUIParameters, 'pathways_opacity', 0.0, 1.0, 0.01).name('all pathways opacity').onChange(updatePathwaysOpacity);
                settingsGUI.add(settingsGUIParameters, 'grid_opacity', 0.0, 1.0, 0.01).name('grid opacity').onChange(updateGridOpacity);
               
                //datasetsFolder = settingsGUI.addFolder('datasets');

                //datasetsFolder.destroy();

                
            }

            function updateDatasetsFolder()
            {
            
                if(datasetsFolder !== undefined)
                    datasetsFolder.destroy();
                datasetsFolder = settingsGUI.addFolder('datasets');


                for(let i = 0; i < datasets.length; i++)
                {

                    let pathwaysFolder = datasetsFolder.addFolder(datasets[i].name+" ("+countPathways(datasets[i])+")");

                    pathwaysFolder.close();

                    let previousPathway = "";   

                    for(let j = 0; j < datasets[i].data.length; j++){

                        var reactionsFolder;

                        if(previousPathway !== datasets[i].data[j][0]){

                            reactionsFolder = pathwaysFolder.addFolder(datasets[i].data[j][0]+" reactions");
                            reactionsFolder.close();
                            previousPathway = datasets[i].data[j][0];
                            
                        }

                        settingsGUIParameters[datasets[i].data[j][2]+"_visible"] = false;
                        reactionsFolder.add(settingsGUIParameters, datasets[i].data[j][2]+"_visible").name("node: "+datasets[i].data[j][1]+" - label: "+datasets[i].data[j][2]);
                    
                    
                    }

                }
            
            }
            
            //---------------------------------------------------------------------------------------- /GUI functions


            //----------------------------------------------------------------------------------------- helpers functions

            function createGrid(dimensions, gridMin, gridMax, gridLines, gridColor, gridOpacity)
            {

				const linesGroup = new THREE.Group();

				for (var i = 0; i < dimensions.length; i++) {

                    //console.log(dimensions[i]);

                    if(dimensions[i] === "X")
                    {
                        
                        for(var j = 0; j <= gridLines; j++)
                        {

                            var lineMaterial = new THREE.LineBasicMaterial({ color: gridColor[i], opacity: gridOpacity, transparent: true});
                            const points = [];

                            points.push(new THREE.Vector3(j, 0.0, 0));
							points.push(new THREE.Vector3(j, 0.0, gridLines));

                            const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
                            const line = new THREE.Line(lineGeometry, lineMaterial);

                            linesGroup.add(line);
                            
                            let gridLabelDiv = document.createElement( 'div' );
                            gridLabelDiv.className = 'gridXLabelsDiv';
                            gridLabelDiv.textContent = j;

                            gridLabelDiv.style.backgroundColor = 'transparent';
                            //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                            gridLabelDiv.id = "X1_"+j;
                            gridLabelDiv.style.userSelect = "none";

                            const gridLabel = new CSS2DObject( gridLabelDiv );
                            gridLabel.position.set( j, -1, -2);
                            gridLabel.center.set( 0, 1 );
                            gridLabel.visible = false;

                            gridLabelsScene.add(gridLabel);


                            let gridLabelDiv2 = document.createElement( 'div' );
                            gridLabelDiv2.className = 'gridXLabelsDiv';
                            gridLabelDiv2.textContent = j;

                            gridLabelDiv2.style.backgroundColor = 'transparent';
                            //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                            gridLabelDiv2.id = "X2_"+j;
                            gridLabelDiv2.style.userSelect = "none";

                            const gridLabel2 = new CSS2DObject( gridLabelDiv2 );
                            gridLabel2.position.set( j, -1, 102);
                            gridLabel2.center.set( 0, 1 );
                            gridLabel2.visible = false;

                            gridLabelsScene.add(gridLabel2);

                        }

                        

                    }

                    if(dimensions[i] === "Z")
                    {

                        for(var j = 0; j <= gridLines; j++)
                        {
                            var lineMaterial = new THREE.LineBasicMaterial({ color: gridColor[i], opacity: gridOpacity, transparent: true});

                            const points = [];

                            points.push(new THREE.Vector3(0, 0.0, j));
							points.push(new THREE.Vector3(gridLines, 0.0, j));

                            const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
                            const line = new THREE.Line(lineGeometry, lineMaterial);
                            linesGroup.add(line);

                            let gridLabelDiv = document.createElement( 'div' );
                            gridLabelDiv.className = 'gridZLabelsDiv';
                            gridLabelDiv.textContent = j;

                            gridLabelDiv.style.backgroundColor = 'transparent';
                            //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                            gridLabelDiv.id = "Z1_"+j;
                            gridLabelDiv.style.userSelect = "none";

                            const gridLabel = new CSS2DObject( gridLabelDiv );
                            gridLabel.position.set( -2, -1, j+0.5);
                            gridLabel.center.set( 0, 1 );
                            gridLabel.visible = false;

                            gridLabelsScene.add(gridLabel);


                            let gridLabelDiv2 = document.createElement( 'div' );
                            gridLabelDiv2.className = 'gridZLabelsDiv';
                            gridLabelDiv2.textContent = j;

                            gridLabelDiv2.style.backgroundColor = 'transparent';
                            //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
                            gridLabelDiv2.id = "Z2_"+j;
                            gridLabelDiv2.style.userSelect = "none";

                            const gridLabel2 = new CSS2DObject( gridLabelDiv2 );
                            gridLabel2.position.set( 102, -1, j);
                            gridLabel2.center.set( 0, 1 );
                            gridLabel2.visible = false;

                            gridLabelsScene.add(gridLabel2);

                        }


                    }

                    

				}


                linesGroup.position.set(0,0,0);

				return linesGroup;

			}
            
            //---------------------------------------------------------------------------------------- /helpers functions


            //----------------------------------------------------------------------------------------- geometry functions


            function setupScenes(){

                const swapXZMatrix = new THREE.Matrix4();
                swapXZMatrix.set(
                    0, 0, 1, 0,
                    0, 1, 0, 0,
                    1, 0, 0, 0,
                    0, 0, 0, 1
                );

                plotsScene = new THREE.Scene();
                plotsScene.applyMatrix4(swapXZMatrix);

                linksScene = new THREE.Scene(); 
                linksScene.applyMatrix4(swapXZMatrix);

                labelsScene = new THREE.Scene();
                labelsScene.applyMatrix4(swapXZMatrix);

                pathwaysLabelsScene = new THREE.Scene();
                pathwaysLabelsScene.applyMatrix4(swapXZMatrix);

                pathwaysScene = new THREE.Scene();
                pathwaysScene.applyMatrix4(swapXZMatrix);

                selectionScene = new THREE.Scene();
                selectionScene.applyMatrix4(swapXZMatrix);

                               plotsScene.position.set(0.5,0.5,0.5);
                
                linksScene.position.set(0.5,0.5,0.5);

                gridScene = new THREE.Scene();
                gridScene.applyMatrix4(swapXZMatrix);

                gridLabelsScene = new THREE.Scene();
                gridLabelsScene.applyMatrix4(swapXZMatrix);

                
                selector = new THREE.Group();

                pointerSelector = new THREE.Group();

                selectionScene.add(selector);
                selectionScene.add(pointerSelector);

                const light = new THREE.AmbientLight( 0xffffff, 0.0 ); // soft white light
                selectionScene.add( light );

                const intensity = 5000;

                let pointLight = new THREE.PointLight( 0xffffff, intensity, 5000 );
                pointLight.position.set( -50, -100, -50 );
                selectionScene.add( pointLight );

                pointLight = new THREE.PointLight( 0xffffff, intensity, 5000);
                pointLight.position.set( 50, -100, -50 );
                selectionScene.add( pointLight );

                pointLight = new THREE.PointLight( 0xffffff, intensity, 5000);
                pointLight.position.set( 50, -100, 50 );
                selectionScene.add( pointLight );

                pointLight = new THREE.PointLight( 0xffffff, intensity, 5000 );
                pointLight.position.set( -50, -100, 50 );
                selectionScene.add( pointLight );

                pointLight = new THREE.PointLight( 0xffffff, intensity, 5000);
                pointLight.position.set( -50, 100, -50 );
                selectionScene.add( pointLight );

                pointLight = new THREE.PointLight( 0xffffff, intensity, 5000);
                pointLight.position.set( 50, 100, -50 );
                selectionScene.add( pointLight );

                pointLight = new THREE.PointLight( 0xffffff, intensity, 5000);
                pointLight.position.set( 50, 100, 50 );
                selectionScene.add( pointLight );

                pointLight = new THREE.PointLight( 0xffffff, intensity, 5000);
                pointLight.position.set( -50, 100, 50 );
                selectionScene.add( pointLight );
                

                selectionScene.position.set(0.5,0.5,0.5);

                //console.log(plotsScene);

                labelsScene.position.set(0,0,0);

                pathwaysLabelsScene.position.set(0,0,0);

                var gridColor = [0xffffff, 0xffffff, 0xffffff];

                //var gridColor = [0xff5555, 0x5555ff, 0x55ff55];

                var gridDimensions = ["X", "Z"];

                var gridMin = [new THREE.Vector3(-10.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, -10.0)];

                var gridMax = [new THREE.Vector3(10.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, 0.0), new THREE.Vector3(0.0, 0.0, 10.0)];

                var gridLines = 101;

                var gridGroup = createGrid(gridDimensions, gridMin, gridMax, gridLines, gridColor, 0.1);

                const axesHelper = new THREE.AxesHelper( 5 );

                axesHelper.setColors("rgba(255,0,0,1)", "rgba(0,255,0,1)", "rgba(0,0,255,1)");

                axesHelper.position.set(0, 0, 0);
                
                gridScene.add( axesHelper );
                
                gridScene.add(gridGroup);
            }

            function createSample(dataset)
            {
                samplesReady = false;
 
                setupScenes();

                createPlots('voxels', new THREE.Vector3(0.0, 0.0, 0.0), new THREE.Vector3(1.0, 1.0, 1.0), dataset.data);
                createLinks(dataset.data);
                createPathways(dataset.data);

                return new Promise((resolve, reject) => {
                    // Simulate an asynchronous operation with setTimeout
                    setTimeout(() => {
                        console.log('geometries ready');
                        samplesReady = true;
                        datasets[0] = dataset;
                        updateDatasetsFolder();
                        console.log(dataset);
                        resolve();
                    }, 0); 
                });
                
            }

            function createPlots(primitive, position, size, data){
                
                switch(primitive){
                    case 'voxels':
                        const voxelGeometry = new THREE.BoxGeometry( size.x, size.y, size.z );
                        voxelMaterial = new THREE.MeshBasicMaterial({ opacity: 0.15, side: THREE.DoubleSide, transparent: true, depthWrite: true, wireframe: false }); 
                        //voxelMaterial.depthWrite = false;
				        plotsMesh = new THREE.InstancedMesh( voxelGeometry, voxelMaterial, data.length);

                        for(var i = 0; i < data.length; i++){

                            var hue = data[i][3] * 3;

                            

                            const matrix = new THREE.Matrix4();
                            matrix.setPosition(data[i][3], data[i][4], data[i][5]);
                            plotsMesh.setMatrixAt( i, matrix );
                            
                            plotsMesh.setColorAt( i, new THREE.Color("hsl("+hue+", 100%, 50%)") );

                            

                        }

                        plotsScene.add(plotsMesh);
                        //console.log(labelsScene);
                        
                        break;
                        
                }
            
            }

            function createLinks(data)
            {
                linksLines = [];

                let previousPathway = "";

                let counter = -1;

                links = [];

                pathways = [];

                for(var i = 0; i < data.length; i++)
                {


                    if(previousPathway !== data[i][0]){

                        counter++;
                    
                        previousPathway = data[i][0];

                        pathways[counter] = [i];

                        //pathways[counter].push(i);

                        
                    }

                    else
                        pathways[counter].push(i);
                }

                for(var i = 0; i < data.length; i++)
                {
                    links[i] = [i];
                    

                    for(var j = 0; j < data.length; j++)
                    {
                        if(i != j && data[i][2] ===  data[j][2])
                        {
                            links[i].push(j);
                            
                        }

                        //pathways[i] = 
  
                    }

                    
                    //pathways[i] = links[i];

                }

                
                for(var i = 0; i < links.length; i++)
                {
                        var hue = data[i][3] * 3; 
                        const reactionLabelDiv = document.createElement( 'div' );
                        reactionLabelDiv.className = 'reactionLabelDiv';
                        reactionLabelDiv.textContent = data[links[i][0]][2];
                        reactionLabelDiv.style.backgroundColor = 'rgba(0,0,66,0.9)';
                        reactionLabelDiv.id = "reactionLabelDiv_"+data[i][2];

                        reactionLabelDiv.style.userSelect = "none";

                        reactionLabelDiv.style.color = "hsl("+hue+", 100%, 70%)";

                        reactionLabelDiv.style.fontSize ="11px";
                        reactionLabelDiv.style.lineHeight ="11px";

                        

                        const reactionLabel = new CSS2DObject( reactionLabelDiv );

                        reactionLabel.position.set(data[i][3]-1, data[i][4], data[i][5]+2);
                        reactionLabel.center.set( 0, 0 );

                        reactionLabel.visible = false;
                        //if(i == 0)reactionLabel.visible = true;
                        

                        labelsScene.add(reactionLabel);
                
                }

            

                    //console.log(links);
                    //console.log(linksLines);


                // Helper function to check if two arrays contain the same elements
                function arraysMatch(arr1, arr2) {
                if (arr1.length !== arr2.length) return false;
                const sorted1 = arr1.slice().sort();
                const sorted2 = arr2.slice().sort();
                return sorted1.every((value, index) => value === sorted2[index]);
                }

                let uniqueArrays = [];
                for (let i = 0; i < links.length; i++) {
                    let isUnique = true;
                    for (let j = 0; j < uniqueArrays.length; j++) {
                        if (arraysMatch(links[i], uniqueArrays[j])) {
                            isUnique = false;
                            break;
                        }
                    }
                    if (isUnique) {
                        uniqueArrays.push(links[i]);
                    }
                }

                //console.log(uniqueArrays);

                linksLines = uniqueArrays;



                const linksGeometry = new THREE.BoxGeometry( 0.1, 0.1, 0.1 );
                linksMaterial = new THREE.MeshBasicMaterial( {opacity: 0.15, side: THREE.DoubleSide, transparent: true, depthWrite: true, wireframe: false }); 

                linksMesh = new THREE.InstancedMesh( linksGeometry, linksMaterial, linksLines.length);

                for(var i = 0; i < linksLines.length; i++)
                {
                    if(linksLines[i].length > 1)
                    {
                        const first = linksLines[i][0];
                        const last = linksLines[i][linksLines[i].length - 1];
            
                        let matrix = new THREE.Matrix4();

                        const length = data[last][4] - data[first][4];
                        matrix.setPosition(data[first][3], data[first][4] + 0.5, data[first][5]);

                        linksMesh.setMatrixAt( i, matrix );
                        var hue = data[first][3] * 3;         
                        linksMesh.setColorAt(i, new THREE.Color("hsl("+hue+", 100%, 50%)") );

                        const dummy = new THREE.Object3D();
                        linksMesh.getMatrixAt(i, matrix);
                        matrix.decompose(dummy.position, dummy.quaternion, dummy.scale);
                        
                        dummy.scale.set(1.0, length * 10.0, 1.0);
                        dummy.position.set(data[first][3], data[first][4] + length / 2.0, data[first][5]);

                        dummy.updateMatrix();

                        linksMesh.setMatrixAt(i, dummy.matrix);

                        linksMesh.instanceMatrix.needsUpdate = true;



                        const reactionLabelDiv = document.createElement( 'div' );
                        reactionLabelDiv.className = 'reactionLabelDiv';
                        reactionLabelDiv.textContent = data[first][2];
                        reactionLabelDiv.style.backgroundColor = 'rgba(0,0,66,0.9)';
                        reactionLabelDiv.id = "reactionLabelDiv_"+data[first][2];

                        reactionLabelDiv.style.userSelect = "none";

                        reactionLabelDiv.style.color = "hsl("+hue+", 100%, 70%)";

                        reactionLabelDiv.style.fontSize ="11px";
                        reactionLabelDiv.style.lineHeight ="11px";

                        

                        const reactionLabel = new CSS2DObject( reactionLabelDiv );

                        reactionLabel.position.set(data[first][3]-1, data[first][4] + length / 2.0, data[first][5]+2);
                        reactionLabel.center.set( 0, 0 );

                        reactionLabel.visible = false;
                        //if(i == 0)reactionLabel.visible = true;
                        

                        labelsScene.add(reactionLabel);

                        linksArray.push(first);

                    }

                    else if(linksLines[i].length == 1)
                    {

                        var hue = data[linksLines[i][0]][3] * 3; 
                        const reactionLabelDiv = document.createElement( 'div' );
                        reactionLabelDiv.className = 'reactionLabelDiv';
                        reactionLabelDiv.textContent = data[linksLines[i][0]][2];
                        reactionLabelDiv.style.backgroundColor = 'rgba(0,0,66,0.9)';
                        reactionLabelDiv.id = "reactionLabelDiv_"+data[linksLines[i][0]][2];

                        reactionLabelDiv.style.userSelect = "none";

                        reactionLabelDiv.style.color = "hsl("+hue+", 100%, 70%)";

                        reactionLabelDiv.style.fontSize ="11px";
                        reactionLabelDiv.style.lineHeight ="11px";

                        

                        const reactionLabel = new CSS2DObject( reactionLabelDiv );

                        reactionLabel.position.set(data[linksLines[i][0]][3]-1, data[linksLines[i][0]][4] + length / 2.0, data[linksLines[i][0]][5]+2);
                        reactionLabel.center.set( 0, 0 );

                        reactionLabel.visible = false;
                        //if(i == 0)reactionLabel.visible = true;

                        labelsScene.add(reactionLabel);

                        linksArray.push(linksLines[i][0]);
                    }

                    //console.log(labelsScene);
                    

                }

                //console.log(linksArray);

                linksScene.add(linksMesh);
            }

            function createPathways(data)
            {
                let previousPathway = "";



                for(let i = 0; i < data.length; i++)
                {
                    if(data[i][0] !== previousPathway)
                    {


                        previousPathway = data[i][0];

                        const pathwayDiv = document.createElement( 'div' );
						pathwayDiv.className = 'pathwayLabel';
						pathwayDiv.textContent = data[i][0];
						//pathwayDiv.style.backgroundColor = 'transparent';
                        //pathwayDiv.style.backgroundColor = 'rgba(0,66,66,0.9)';
						pathwayDiv.id = data[i][0];
                        pathwayDiv.style.userSelect = "none";

						

						const pathwayLabel = new CSS2DObject( pathwayDiv );
						pathwayLabel.position.set( 105, data[i][4] + 1.5, 10);
						pathwayLabel.center.set( 0, 1 );
                        pathwayLabel.visible = false;
						
						var planeGeo = new THREE.PlaneGeometry(101, 101, 1, 1);
						pathwaysMaterial = new THREE.MeshBasicMaterial({ wireframe: false, color: 0xaaaaff, opacity: 0.0, side: THREE.DoubleSide, transparent: true });
						pathwaysMaterial.needsUpdate = true;
						var pathwayPlane = new THREE.Mesh(planeGeo, pathwaysMaterial);
						pathwayPlane.rotation.x = Math.PI / 2;
						pathwayPlane.position.set(50.5, data[i][4] + 0.5, 50.5);


						pathwaysLabelsScene.add(pathwayLabel);
                        //console.log(pathwayPlane);
						pathwaysScene.add(pathwayPlane);

						//currentPathway = pathways[pathways.length - 1];
                    }
                }
                //console.log(pathwaysScene);
            }
            
            //---------------------------------------------------------------------------------------- /geometry functions


            function init()
            {
                createFileGUI();

                createSettingsGUI();




                renderer = new THREE.WebGLRenderer(); //console.info("WebGLRenderer created");
                renderer.setPixelRatio(window.devicePixelRatio); //console.info("renderer / device window pixel ratio synced");
                renderer.setSize(window.innerWidth, window.innerHeight); //console.info("renderer to window size set");
                document.body.appendChild(renderer.domElement); console.info("Renderer added to DOM");

                labelRenderer = new CSS2DRenderer();
                labelRenderer.setSize( window.innerWidth, window.innerHeight );
                labelRenderer.domElement.style.position = 'absolute';
                labelRenderer.domElement.style.top = '0px';
                document.body.appendChild( labelRenderer.domElement );

                raycaster = new THREE.Raycaster();
			    mouse = new THREE.Vector2();

                setupScenes();


                camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 1, 10000);
                //camera = new THREE.OrthographicCamera(-window.innerWidth/2, window.innerWidth/2, window.innerHeight/2, -window.innerHeight/2, 1, 10000 );

			    //camera.position.set(-360, 168, 240);
                camera.position.set(-360, 168, 240);
                //camera.lookAt(new THREE.Vector3(100, 30, 100));
                //new OrbitControls(camera, renderer.domElement);
                let orbitControls = new OrbitControls(camera, labelRenderer.domElement);

                orbitControls.object.position.set(-100, 100, 150);
                orbitControls.target = new THREE.Vector3(50, 30, 50);


                document.addEventListener( 'mousemove', onMouseMove );

                document.addEventListener( 'mouseup', onMouseUp );

            
                

            
                animate();
            }


            
            function unfocusReaction(instance)
            {

                var linked = links[instance];



                voxelMaterial.opacity = settingsGUIParameters.reactions_opacity;

                linksMaterial.opacity = settingsGUIParameters.links_opacity;

                pointerSelector.remove(...pointerSelector.children);

                for(var i = 0; i < labelsScene.children.length; i++)
                {
                
                    labelsScene.children[i].visible = false;
                }

                for(var i = 0; i < gridLabelsScene.children.length; i++)
                {
                
                    gridLabelsScene.children[i].visible = false;
                }

                for(var i = 0; i < gridScene.children[1].children.length/2; i++)
                {
                    gridScene.children[1].children[i].material.color.setHex(0xffffff);
                    gridScene.children[1].children[i].material.opacity = settingsGUIParameters.grid_opacity;
                }

                for(var i = gridScene.children[1].children.length / 2; i < gridScene.children[1].children.length; i++)
                {          
                    gridScene.children[1].children[i].material.color.setHex(0xffffff);
                    gridScene.children[1].children[i].material.opacity = settingsGUIParameters.grid_opacity;
                }




                for(let j = 0; j < pathways.length; j++)
                {
                        pathwaysScene.children[j].material.opacity = settingsGUIParameters.pathways_opacity;
                        pathwaysLabelsScene.children[j].visible = false;
                    
                }
                        

                for(let i = 0; i < selectedReactions.length; i++){
                    
                        selectReaction(selectedReactions[i]);
                    
                }

                

            }

            function focusReaction(instance, type)
            {

                
                var linked = links[instance];
                //selector.remove(...selector.children);

                for(var i = 0; i < linked.length; i++)
                {
                    if(selectedReactions.includes(linked[i]))
                        return false;
                }

                let lineReady = false;

                voxelMaterial.depthWrite = true;
                voxelMaterial.opacity = settingsGUIParameters.reactions_opacity;

                linksMaterial.depthWrite = true;
                linksMaterial.opacity = settingsGUIParameters.links_opacity;

                //console.log(selectedReactions);

                if(type === "plot")
                {
                    labelsScene.children[instance].visible = true;

                    //console.log(labelsScene);
                    //console.log(links);
                
                }


                for(var i = 0; i < linked.length; i++){

                    if(!lineReady)
                    {

                        
                        
                        for(let j = 0; j < linksLines.length; j++)
                        {
                            
                            if(linked[i] == linksLines[j][0]){

                                if(linked.length < 2){

                                    labelsScene.children[(j+links.length)].visible = true;

                                    lineReady = true;
                                    break;

                                }



                                pointerSelector.matrixAutoUpdate = true;
                                const selectorLineGeometry = new THREE.BoxGeometry( 0.1, 0.1, 0.1 );
                                var hue = datasets[0].data[linked[i]][3] * 3;
                                const selectorLineMaterial = new THREE.MeshPhongMaterial( { color: "hsl("+hue+", 100%, 60%)", opacity: 1.0, opacity: 1.0, transparent: true, specular: 0x111111, specular: 0xffffff, shininess: 30, depthWrite: false } );
                                const selectorLineMesh = new THREE.Mesh( selectorLineGeometry, selectorLineMaterial );
                                const matrix = new THREE.Matrix4();
                                linksMesh.getMatrixAt(j, matrix);
                                matrix.decompose(selectorLineMesh.position, selectorLineMesh.quaternion, selectorLineMesh.scale);
                                selectorLineMesh.scale.set(5.0, selectorLineMesh.scale.y, 5.0);
                                selectorLineMesh.updateMatrix();
                                pointerSelector.add(selectorLineMesh);
                                lineReady = true;
                                //console.log(linked[i]);
                                if(type === "line")
                                    labelsScene.children[(j+links.length)].visible = true;
                                break;
                            }

                                

                        }

                    }


                    pointerSelector.matrixAutoUpdate = true;
                    const selectorBoxGeometry = new RoundedBoxGeometry(2.0, 1.0, 2.0, 2, 0.1 );
                    var hue = datasets[0].data[linked[i]][3] * 3;
                    const selectorBoxMaterial = new THREE.MeshPhongMaterial( { color: "hsl("+hue+", 100%, 60%)", opacity: 1.0, transparent: true, specular: 0x111111, specular: 0xffffff, shininess: 10, depthWrite: false } );
                    const selectorBoxMesh = new THREE.Mesh( selectorBoxGeometry, selectorBoxMaterial );
                    const matrix = new THREE.Matrix4();
                    plotsMesh.getMatrixAt(linked[i], matrix);
                    matrix.decompose(selectorBoxMesh.position, selectorBoxMesh.quaternion, selectorBoxMesh.scale);
                    pointerSelector.add(selectorBoxMesh);


                    


                    for(var j = 0; j < pathways.length; j++)
                    {
                        if(pathways[j].includes(linked[i]))
                        {
                            pathwaysScene.children[j].material.opacity = settingsGUIParameters.pathways_opacity + 0.2;
                            pathwaysLabelsScene.children[j].visible = true;
                            break;
                        }
                    }


                    //gridLabelsScene.children[(datasets[0].data[linked[i]][3]*2)].material.color = 'rgba(255,0,0,1)';
                    gridLabelsScene.children[(datasets[0].data[linked[i]][3]*2)].visible = true;
                    gridLabelsScene.children[(datasets[0].data[linked[i]][3]*2)+1].visible = true;

                    gridLabelsScene.children[204+(datasets[0].data[linked[i]][5]*2)].visible = true;
                    gridLabelsScene.children[204+(datasets[0].data[linked[i]][5]*2)+1].visible = true;


                    //console.log(gridScene.children[1].children[0]);
                    gridScene.children[1].children[datasets[0].data[linked[i]][3]].material.color.setHex(0xff1111);
                    gridScene.children[1].children[datasets[0].data[linked[i]][3]].material.opacity = 1.0;
                    gridScene.children[1].children[datasets[0].data[linked[i]][5]+102].material.color.setHex(0x1111ff);
                    gridScene.children[1].children[datasets[0].data[linked[i]][5]+102].material.opacity = 1.0;
                    //gridScene.children[1].children[0].material.opacity = 1.0;
                    //gridScene.children[1].children[(datasets[0].data[linked[i]][3])].material.color(0xff0000);
                    //gridScene.children[0].children[102+(datasets[0].data[linked[i]][5])].material.color(0x0000ff);



                   /* for(let j = 0; j < pathways.length; j++){

                        if(pathways[i] === )
                    }
*/
                    //labelsScene.children[linked[i]].visible = true;



                

                }
                
                plotsMesh.instanceMatrix.needsUpdate = true;
                plotsMesh.instanceColor.needsUpdate = true;

                voxelMaterial.needsUpdate = true;
                linksMaterial.needsUpdate = true;
                

            }

            function isSelected(elem)
            {
                return selectedReactions.includes(elem);
            
            }

            function selectReaction(reaction){

                var linked = links[reaction];
                

                let lineReady = false;

                voxelMaterial.depthWrite = true;
                voxelMaterial.opacity = settingsGUIParameters.reactions_opacity;

                linksMaterial.depthWrite = true;
                linksMaterial.opacity = settingsGUIParameters.links_opacity;


                for(var i = 0; i < linked.length; i++){

                    if(!lineReady)
                    {
                        if(linked.length < 2){

                            labelsScene.children[linked[i]].visible = true;

                            lineReady = true;

                        }
                        
                        else
                        for(let j = 0; j < linksLines.length; j++)
                        {
                            


                            if(linked[i] == linksLines[j][0]){



                                selector.matrixAutoUpdate = true;
                                const selectorLineGeometry = new THREE.BoxGeometry( 0.1, 0.1, 0.1 );
                                var hue = datasets[0].data[linked[i]][3] * 3;
                                const selectorLineMaterial = new THREE.MeshPhongMaterial( { color: "hsl("+hue+", 100%, 60%)", opacity: 1.0, opacity: 1.0, transparent: true, specular: 0x111111, specular: 0xffffff, shininess: 30, depthWrite: false } );
                                const selectorLineMesh = new THREE.Mesh( selectorLineGeometry, selectorLineMaterial );
                                const matrix = new THREE.Matrix4();
                                linksMesh.getMatrixAt(j, matrix);
                                matrix.decompose(selectorLineMesh.position, selectorLineMesh.quaternion, selectorLineMesh.scale);
                                selectorLineMesh.scale.set(5.0, selectorLineMesh.scale.y, 5.0);
                                selectorLineMesh.updateMatrix();
                                selector.add(selectorLineMesh);
                                lineReady = true;
                                //console.log(linked[i]);
                                labelsScene.children[(j+links.length)].visible = true;
                                break;
                            }

                                

                        }

                    }


                    selector.matrixAutoUpdate = true;
                    const selectorBoxGeometry = new RoundedBoxGeometry(2.0, 1.0, 2.0, 2, 0.1 );
                    var hue = datasets[0].data[linked[i]][3] * 3;
                    const selectorBoxMaterial = new THREE.MeshPhongMaterial( { color: "hsl("+hue+", 100%, 60%)", opacity: 1.0, transparent: true, specular: 0x111111, specular: 0xffffff, shininess: 10, depthWrite: false } );
                    const selectorBoxMesh = new THREE.Mesh( selectorBoxGeometry, selectorBoxMaterial );
                    const matrix = new THREE.Matrix4();
                    plotsMesh.getMatrixAt(linked[i], matrix);
                    matrix.decompose(selectorBoxMesh.position, selectorBoxMesh.quaternion, selectorBoxMesh.scale);
                    selector.add(selectorBoxMesh);

                    for(var j = 0; j < pathways.length; j++)
                    {
                        if(pathways[j].includes(linked[i]))
                        {
                            pathwaysScene.children[j].material.opacity = settingsGUIParameters.pathways_opacity + 0.2;
                            pathwaysLabelsScene.children[j].visible = true;
                            break;
                        }
                    }

                   /* for(let j = 0; j < pathways.length; j++){

                        if(pathways[i] === )
                    }
*/
                    //labelsScene.children[linked[i]].visible = true;



                

                }
                
                plotsMesh.instanceMatrix.needsUpdate = true;
                plotsMesh.instanceColor.needsUpdate = true;

                voxelMaterial.needsUpdate = true;
                linksMaterial.needsUpdate = true;
            
            }

            function animate() {

				requestAnimationFrame(animate);

                //camera.updateMatrixWorld();
                raycaster.setFromCamera( mouse, camera );

                var intersections = raycaster.intersectObjects( plotsScene.children );
                var intersectionsLines = raycaster.intersectObjects( linksScene.children );

                //console.log(intersections);

                

                


                if ( intersections.length > 0 && previousInstanceId == instanceId){
                    
                    //console.log(intersections);

                    instanceId = intersections[ 0 ].instanceId;

                    previousInstanceId = instanceId;

                    

                    if(settingsGUIParameters.common_reaction)
                    {
                        if(!isSelected(instanceId) && samplesReady)
                        {
                            focusReaction(instanceId, "plot");

                            setTimeout(unfocusReaction, 50, instanceId);
                        }
                            
                        
                        
                    }


                }

                else if ( intersectionsLines.length > 0 && previousInstanceId == instanceId){
                    
                    //console.log(intersections);

                    linksArray

                    instanceId = linksArray[intersectionsLines[ 0 ].instanceId];

                    previousInstanceId = instanceId;

                    

                    if(settingsGUIParameters.common_reaction && samplesReady)
                    {

                        focusReaction(instanceId, "line");

                        setTimeout(unfocusReaction, 50, instanceId);
                        
                        
                    }


                }
                /*
                else if(intersections.length > 0 && previousInstanceId != instanceId){

                    for(let i = 0; i < links.length; i++)
                        unfocusReaction(previousInstanceId);
                    
                    previousInstanceId = instanceId;

                }
                else
                {

                    for(let i = 0; i < links.length; i++)
                        unfocusReaction(i);

                }
                */



                renderer.autoClear = true;

                renderer.render(gridScene, camera);

                renderer.autoClear = false;

                renderer.render(selectionScene, camera);

                labelRenderer.render( labelsScene, camera );
                labelRenderer.render( pathwaysLabelsScene, camera );
                labelRenderer.render( gridLabelsScene, camera );

				renderer.render(plotsScene, camera);
                renderer.render(linksScene, camera);
                renderer.render(pathwaysScene, camera);


                

			}

            function onMouseMove( event ) {

                event.preventDefault();

				mouse.x = ( event.clientX / window.innerWidth ) * 2 - 1;
				mouse.y = - ( event.clientY / window.innerHeight ) * 2 + 1;

			}

            function onMouseUp( event ) {

                event.preventDefault();

				mouse.x = ( event.clientX / window.innerWidth ) * 2 - 1;
				mouse.y = - ( event.clientY / window.innerHeight ) * 2 + 1;

                raycaster.setFromCamera( mouse, camera );
                var intersections = raycaster.intersectObjects( plotsScene.children );

                if ( intersections.length > 0 )
                {

                    const instanceId = intersections[ 0 ].instanceId;

              
                    //console.log(intersections);

                }
            }


datasets = [];
			
        </script>

    </body>
    
</html>
