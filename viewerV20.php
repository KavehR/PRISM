<!DOCTYPE html>
<html lang="en">
	<head>
		<title>Bathymetry elevation model viewer</title>
		<meta charset="utf-8">
		<meta name="viewport" content="width=device-width, user-scalable=no, minimum-scale=1.0, maximum-scale=1.0">
		<style>



			#info {
				position: fixed;
				top: 0px; width: 100%;
				padding: 5px;
			}

			a {

				color: #a06851;
			}
			
			#follower{
                pointer-events: none;
				position:absolute;
				top: 0px;
				left: 200px;
				color:#eeeeff;
				/*font-family:Gotham, "Helvetica Neue", Helvetica, Arial, sans-serif;*/
                font-family:mainFont;
				font-size:10px;
				border-radius: 3px;
				height : auto;
				width: auto;
				background-color:#001176;
				box-shadow: 3px 3px 2px #666666;
				padding : 5px;
                text-align: left;
                opacity:0.8;
			}
            .dg li.save-row {

                background: #000000 !important;

            }
            .dg li.save-row .button {
                background: #ddddff !important;
                color: #006 !important;
                text-shadow: 0 1px 0 #b0a58f;
                box-shadow: 0 -1px 0 #b0a58f;
                cursor: pointer
            }

            .dg li.save-row .button.gears {
            background: #000000 url(data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAsAAAANCAYAAAB/9ZQ7AAAAGXRFWHRTb2Z0d2FyZQBBZG9iZSBJbWFnZVJlYWR5ccllPAAAAQJJREFUeNpiYKAU/P//PwGIC/ApCABiBSAW+I8AClAcgKxQ4T9hoMAEUrxx2QSGN6+egDX+/vWT4e7N82AMYoPAx/evwWoYoSYbACX2s7KxCxzcsezDh3evFoDEBYTEEqycggWAzA9AuUSQQgeYPa9fPv6/YWm/Acx5IPb7ty/fw+QZblw67vDs8R0YHyQhgObx+yAJkBqmG5dPPDh1aPOGR/eugW0G4vlIoTIfyFcA+QekhhHJhPdQxbiAIguMBTQZrPD7108M6roWYDFQiIAAv6Aow/1bFwXgis+f2LUAynwoIaNcz8XNx3Dl7MEJUDGQpx9gtQ8YCueB+D26OECAAQDadt7e46D42QAAAABJRU5ErkJggg==) 2px 1px no-repeat !important;
            height: 7px;
            width: 8px
        }

        .targets {
margin: 0 auto;
text-align: center;
border: 1px solid #ccc;
background: #f8f8f8;
margin: 0 auto;
border-radius: 4px;
width: auto;
padding: 10px;
}
.target_text {
margin: 0px auto;
margin-top: 40%;
background: #f8f8f8;
width: 70px;
border: 1px solid #ddd;
padding: 2px;
border-radius: 2px;
color: #111;
}
.target {
border: 1px solid;
margin: 0px 10%;
width: 150px;
height: 150px;
display: inline-block;
}
#target {
border-radius: 150px;
}
.result {
text-align: center;
text-transform: uppercase;
font-weight: bold;
padding: 12px;
padding-left: 15px;
margin: 10px 0px;
border: 1px solid #ddd;
background: #f8f8f8;
}

#depth_gradient_editor {
    display: none;
    position:absolute;
    top: 50px;
    z-index:1000000000;
height: 200px;
/*margin: 0px 34%;*/
background-color: #000;
}

#gradientDiv{

    position:absolute;
    transform: rotate(90deg);
    margin: auto;
    width: 50%;
    margin-left:-80px;
    

    width:250px;
    height:25px;
    max-width:250px;
    max-height:25px;
    bottom:140px;
    border-radius: 10px;
    display:none;

}

#depth_gradient_canvas{
    position: absolute;
    border: 1px solid #CCCCFF;
    border-radius: 6px;
    /*box-shadow: 20px 20px 50px #00d2c6, -30px -30px 60px #00ffff;*/
    width: 250px;
    height: 26px;
    left: 0px;
    top: 0px;
}



#depth_parameter_container {
      position: absolute;
      width: 500px;
      max-width: 500px;
      height: 200px;
      /*left: 0px;
      right: 0;
      margin: auto;
      top: 0px;*/
      /*bottom: 0;*/
      display: none;

      z-index: 10000000;



      
      
    }

    .brand {
      user-select: none;
      margin: -12rem 0 3rem;
      text-align: center;
      font-size: 9rem;
      font-weight: 100;
      color: white;
      font-family: 'Romanesco', cursive;
      /*text-shadow: 2px 0 0 #555, -2px 0 0 #555, 0 2px 0 #555, 0 -2px 0 #555, 1px 1px #555, -1px -1px 0 #555, 1px -1px 0 #555, -1px 1px 0 #555;*/
    }

    .grapick-cont {
        position: absolute;
        left: 50%;
        top: 50%;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.3);
        border-radius: 8px;
        margin: -15px;
        padding: 15px 30px;
        min-width: 600px;
        min-height: 300px;
        background-color: #000;
        color: #bbf;
        background-color: rgba(0, 0, 0, 0.8);
      
    }

    .grp-preview {
        
      border-radius: 6px;
      width: auto;
    }

    
    .grp-ruler{

        position: absolute;
        bottom :-4px;
        left: 0px;
        height: 1px;
        width: 100%;
        background-color: #BBF;

    }

    .grp-rulerGrads{
        position:absolute;
        bottom: -23px;
        font-size:10px;
        left:-8px;
    }

    .grp-rulerGrads:focus {
        outline: 1px solid #006;
        background-color: #BBF;
        color:#006;
        border-radius:3px;
        padding:3px;
        z-index:10000;
    }

    .grp-rulerGradsStep{
        position: absolute;
        bottom:-5px;
        left:3px;
        background-color: #BBF;
        width:1px;
        height:7px;
    }

    .grp-wrapper {
      height: 40px !important;
      border-radius: 6px;
      margin:auto;
      width:auto;

      background-color: #F00;
    }

    .inputs {
      margin: 25px 0px 15px;
    }

    .form-control {
      background-color: transparent;
      border: 1px solid #bbf;
      border-radius: 3px;
      height: 30px;
      width: 49%;
      background-color: #000;
      color: #bbf;
    }
    .copy-grid {
      display: flex;
    }
    .txt-value {
      flex-grow: 1;
      background-color: #f1f1f1;
      padding: 5px 7px;
      color: #555;
      min-height: 30px;
    }
    .copy-btn {
      margin-left: 5px;
      background-color: #4491a1;
      color: white;
      cursor: pointer;
      padding: 10px 15px;
    }
    .txt-value, .copy-btn {
      display: block;
      border: 1px solid rgba(0, 0, 0, 0.1);
      border-radius: 3px;
    }
    .copy-btn svg {
      height: 20px;
      fill: currentColor;
    }

    #mydivheader {
    border-radius: 5px; 
    padding: 0px;
    cursor: move;
    z-index: 10;
    background-color: rgba(0, 0, 0, 0.6);
    color: #bbf;
    }
/*
    #depth_parameter_ruler{

        position: absolute;
        top:115px;
        left: 30px;
        height: 1px;
        width: 150px;
        background-color: #BBF;

    }
*/
.ui-widget-overlay {
    background: #000;
    opacity: .4;
    filter: Alpha(Opacity=40);
}

		</style>

        <link type="text/css" rel="stylesheet" href="jquery/jquery-ui-1.12.1.custom/jquery-ui.min.css" />

        <script src="jquery/jquery-3.6.0.min.js"></script>
        <script src="jquery/jquery-ui-1.12.1.custom/jquery-ui.min.js"></script>

        <script src="three.js-master/build/three.js"></script>
        <!--<script src="MeshLine/THREE.MeshLine.js"></script>-->
        

        <script src="three.js-master/examples/js/controls/OrbitControls.js"></script>

        <!--<script src="three.js-master/examples/js/WebGL.js" type="module"></script>-->
        <script src="three.js-master/examples/js/libs/stats.min.js"></script>       
        <!--<script src="three.js-master/examples/js/libs/dat.gui.min.js"></script>-->
        <script src="dat.gui/dat.gui.js"></script>
        <script src="three.js-master/src/helpers/GridHelper.js" type="module"></script>
        
        <script src="pngtoy-master/tests/Promise.js"></script>
        <script src="pngtoy-master/pngtoy.min.js"></script>
        <script src="keydrown/keydrown.min.js"></script>
        <script src="proj4js/proj4.min.js"></script>
        <script src="debug_libs/asvr.js"></script>

        <link type="text/css" rel="stylesheet" href="gradX/gradX.css" />

        <link type="text/css" rel="stylesheet" href="gradX/colorpicker/css/colorpicker.css" />
<!--
        <link rel="stylesheet" href="grapick-master/dist/grapick.min.css">
        <script src="grapick-master/src/grapick.min.js"></script>
-->

    <script src="jscolor.js"></script>

    <link rel="stylesheet" href="grapick-master/src/styles/main.css">
    <script src="grapick-master/src/Custom.js"></script>
    <script src="libs/interact.js"></script>
    <link rel="stylesheet" href="libs/kvsgui.css">
    <script src="libs/kvsgui.js"></script>
    <script src="libs/lz-string.min.js"></script>


<style>
#canvas-container {
    position: relative;
}

#overlay {
    position: absolute;
    top: 10px;
    left: 10px;
    background-color: rgba(255, 255, 255, 0.0); /* Set background with transparency */
    color: #ccccff;
    padding: 10px;
}

#canvas-container2 {
    position: relative;
}

#overlay2 {
    position: fixed;
    bottom: 10px; /* Adjust this value as needed */
    right: 20px;  /* Adjust this value as needed */
    background-color: rgba(0, 0, 0, 0.0); /* Set background with transparency */
    color: #ccccff;
    padding: 10px;
}

    .ui-widget-overlay {
    background: #000;
    opacity: .4;
    filter: Alpha(Opacity=40);
}

.ui-widget {
	font-family: mainFont;
	font-size: 1.1em;
}


.ui-widget button {
	font-family: mainFont;
	font-size: 1em;
}

.ui-dialog .ui-dialog-titlebar {
	padding: .4em 1em;
	position: relative;
    text-align: left;
}

</style>


	</head>
	<body spellcheck="false">		

    <!-- <div id="canvas-container"></div>
<div id="overlay">
    Your overlay content goes here
    <div id="overlay-content"><table><tr><td><img src="libs/ciesm_small.png" width="50" /></td><td>Mediterranean Science Commission - CIESM</td></tr></table>
    </div>
</div>


<div id="canvas-container2"></div>
<div id="overlay2">
    <div id="overlay2-content"><img src="libs/mtg.png" width="320" />
    </div>
</div>
</div> -->


    <div id="gradientDiv"></div>

    <div id="depth_parameter_container">
      <div class="grapick-cont" id="mydiv"><div id="mydivheader"><div id="parameter_name" style = "padding: 5px;"><strong>Parameter</strong> : Bathymetry (m) - <strong>Dataset provider</strong> : EMODNET (2020)</div></div>

            
            <br><br>

          <div id="depth_parameter"></div>
          
        <div class="inputs">
         
            <table style="width: 500px; display:none;">
                <tr><td>
                <select class="form-control" id="switch-type">
                <option value="">- Gradient Type -</option>
                <option value="radial">Radial</option>
                <option value="linear">Linear</option>
                <option value="repeating-radial">Repeating Radial</option>
                <option value="repeating-linear">Repeating Linear</option>
                </select>
            </td><td>
                <select class="form-control" id="switch-angle">
                <option value="">- Direction -</option>
                <option value="top">Top</option>
                <option value="right">Right</option>
                <option value="center">Center</option>
                <option value="bottom">Bottom</option>
                <option value="left">Left</option>
                </select>
            </td></tr>
            </table>    
          </div>
          <div class="copy-grid" style="display:none;">
            <textarea class="txt-value" readonly></textarea>
            <button title="Copy" class="copy-btn">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M19 21H8V7h11m0-2H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2m-3-4H4c-1.1 0-2 .9-2 2v14h2V3h12V1z"></path></svg>
            </button>
          </div>
      </div>
    </div>

<div style='position: relative;'><div id="follower"></div></div>
		<div id="container"><br /><br /><br /><br /><br />CIESM Bathymetry - Loading data...</div><canvas id="myCanvas"></canvas>


        <div id="depth_gradient_editor" ></div>

</div>


<script>


var mainGUI = new kvsgui("mainGUI", "main", "Parameters toolbox", 600, 600);

//https://erddap.emodnet-physics.eu/erddap/tabledap/EP_ERD_INT_SLCW_AL_PR_NRT.html

//dragElement(document.getElementById("mainGUI_container"));

var workspace;
var currentGroup;

function loadDefaultWorkspace()
{
    mainGUI.createGUI();

    $( mainGUI.GUI_container ).draggable({

        cursor: 'grabbing',
        cancel: ".mainGUI_folders_container, .mainGUI_folder_handler"

    });

    $( mainGUI.GUI_container ).resizable({
        //alsoResize: mainGUI.GUI_folders_container,
        minHeight: mainGUI.GUI_container.offsetHeight,
        minWidth: 512,
        start: function() {
            
            //mainGUI.GUI_folders_container.style.height = mainGUI.GUI_container.offsetHeight - 120 + 'px';

        },

        resize: function() {
            
            mainGUI.GUI_folders_container.style.height = mainGUI.GUI_container.offsetHeight - 120 + 'px';
            mainGUI.GUI_folders_container.style.width = mainGUI.GUI_container.offsetWidth + 'px';

        },

        stop: function() {
            if(mainGUI.GUI_container.offsetHeight < 80)
                mainGUI.toggleGUI();

                //mainGUI.GUI_folders_container.style.height = mainGUI.GUI_container.offsetHeight - 120 + 'px';
        }
    });

    $.ajax({
        url: "libs/default_workspace_bck.c3gw",
        beforeSend: function(xhr){
        if (xhr.overrideMimeType)
        {
            xhr.overrideMimeType("application/json");
        }
        },
        dataType: 'json',
        success: function(data)
        {
        workspace = data.workspace;
        console.log("||||||||||||||||||| Workspace successfully loaded");


        for (let group in workspace.groups)
        {
            mainGUI.createFolder(workspace.groups[group].group_id, workspace.groups[group].group_name);
            currentGroup = group;

            for (let parameter in workspace.groups[group].parameters)
            {
            mainGUI.createParameter(workspace.groups[group].parameters[parameter]);
            setTimeout(() => {

  var currentObject = scene.getObjectByProperty( 'uuid' , allSceneObjects[0][1]);
  var currentfeature = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[5][1]);

              //var currentObject = scene.getObjectByProperty( 'uuid' , allSceneObjects[0][1]);
              console.log("current object : ", currentObject);
            console.log("current feature : ", currentfeature);

            //console.log("current object : ", currentObject);
            //if(currentObject.uuid === 'D3FA6E5B-1666-47ED-AFBD-F961E60445FF')
                //currentObject.visible = true;
                //currentfeature.visible = true;
}, "5000");

            }
        }

        }
    });
}

$( function() {

    //var all_parameters = {id:"bathymetry", dataset_name :"Bathymetry (EMODNET - 2020)", color:"white"};

    var all_parameters = {};

    all_parameters.seafloor = {};

    all_parameters.seafloor.id = "seafloor";

    all_parameters.seafloor.name = "Seafloor parameters";

    all_parameters.seafloor.parameters = {};
/*
    all_parameters.seafloor.parameters.bathymetry = {};

    all_parameters.seafloor.parameters.bathymetry.id = "bathymetry";

    all_parameters.seafloor.parameters.bathymetry.name = "Bathymetry (m)";

    all_parameters.seafloor.parameters.bathymetry.provider = "EMODNET 2020";

    all_parameters.seafloor.parameters.bathymetry.bounding_box = [ [ 4.66733101 , 89.99947917, 10 ] , [ -35.99947917 , 49.33272899, 10 ] , [ -6582.36 , 0, 50 ] ];          
    // lat[start, end], lat[start, end], depth[start, end] longitude%3E=-35.99947917&longitude%3C=49.33272899&latitude%3E=4.66733101&latitude%3C=89.99947917

    all_parameters.seafloor.parameters.bathymetry.dateRange = ["2020-01-01", "2020-01-01", 1];

    all_parameters.seafloor.parameters.bathymetry.parameter_gradient_dir = "right";
    all_parameters.seafloor.parameters.bathymetry.parameter_bounds = [ 0 , -6582.36, 0.01 ];
    all_parameters.seafloor.parameters.bathymetry.unit = "m";


    all_parameters.seafloor.parameters.bathymetry.range_size = 6582.36;

    all_parameters.seafloor.parameters.bathymetry.color_preset = 
    [[[255, 255, 255, 1.0], 0.00],
    [[255, 0, 0, 1.0], -100.00], 
    [[255, 128, 51, 1.0], -1000.00], 
    [[255, 204, 51, 0.1], -2000.00], 
    [[0, 255, 77, 1.0], -3000.00], 
    [[0, 0, 255, 1.0], -4000.00], 
    [[0, 0, 130, 1.0], -5000.00], 
    [[26, 0, 64, 1.0], -6582.36]]; // multidim array [][0] = stopColor value || [][1] = stopColor position || [][2] = stopColor ruler value

    all_parameters.seafloor.parameters.bathymetry.isToggled = false;


*/
//salinity europe : 34.78, 35.48, 36.19, 36.6, 41.16

    all_parameters.samples = {};

    all_parameters.samples.id = "samples";

    all_parameters.samples.name = "Sample parameters (misc DAPs examples)";

    all_parameters.samples.parameters = {};

    all_parameters.samples.parameters.salinity = {};

    all_parameters.samples.parameters.salinity.id = "salinity";

    all_parameters.samples.parameters.salinity.name = "Salinity (PSU)";

    all_parameters.samples.parameters.salinity.provider = "Salinity dataset provider";

    all_parameters.samples.parameters.salinity.bounding_box = [ [ 30.00 , 70.00, 10 ] , [ -35.99947917 , 40.0625, 10 ] , [ -5000 , 0, 100 ] ];

    all_parameters.samples.parameters.salinity.dateRange = ["2013-03-22", "2013-03-22", 1];

    all_parameters.samples.parameters.salinity.parameter_gradient_dir = "right";
    all_parameters.samples.parameters.salinity.parameter_bounds = [ 0 , 38, 0.0001 ];
    all_parameters.samples.parameters.salinity.unit = "PSU";

    all_parameters.samples.parameters.salinity.range_size = 38;
    all_parameters.samples.parameters.salinity.color_preset = [[[0, 0, 0, 1.0], 0], [[0, 0, 255, 1.0], 35.00], [[0, 255, 255, 1.0], 35.36], [[255, 255, 255, 1.0], 38]]; // multidim array [][0] = stopColor value || [][1] = stopColor position || [][2] = stopColor ruler value

    all_parameters.samples.parameters.salinity.isToggled = false;


    
/*    $.getJSON( "default_workspace.c3gw", function( data ) {
      workspace = data;
      console.log(workspace);
    });
*/



/*

    for (let key in all_parameters) {

        if (all_parameters.hasOwnProperty(key)) {

            mainGUI.createFolder(key, all_parameters[key].name); //console.log(key, all_parameters[key]);

            for (let parameter_key in all_parameters[key].parameters) {

                if (all_parameters[key].parameters.hasOwnProperty(parameter_key)) {

                    //mainGUI.createParameter(
                        /*parameter_key,
                        all_parameters[key].parameters[parameter_key].name,
                        all_parameters[key].id,
                        all_parameters[key].parameters[parameter_key].bounding_box,
                        all_parameters[key].parameters[parameter_key].dateRange,
                        all_parameters[key].parameters[parameter_key].parameter_gradient_dir,
                        all_parameters[key].parameters[parameter_key].parameter_bounds,
                        all_parameters[key].parameters[parameter_key].unit,                                          
                        all_parameters[key].parameters[parameter_key].range_size,
                        all_parameters[key].parameters[parameter_key].color_preset,
                        all_parameters[key].parameters[parameter_key].isToggled,
                        //all_parameters[key].parameters[parameter_key].newParameterObj);

                        mainGUI.createParameter(all_parameters.samples.parameters[parameter_key].medSalinity);

                }
            }
        }
        
    }

   

    mainGUI.toggleFolder("samples", $("#samples_folder_handler"));
 */
    

    //console.log($("#samples_parameters_container")[0].firstChild);


 



} );






mainGUI.destroyGUI();

var depth_default_color_preset = [[[255, 255, 255, 1.0], 0.00], [[255, 0, 0, 1.0], -100.00], [[255, 128, 51, 1.0], -1000.00], [[255, 204, 51, 0.1], -2000.00], [[0, 255, 77, 1.0], -3000.00], [[0, 0, 255, 1.0], -4000.00], [[0, 0, 130, 1.0], -5000.00], [[26, 0, 64, 1.0], -6582.36]]; // multidim array [][0] = stopColor value || [][1] = stopColor position || [][2] = stopColor ruler value

var depthParameterObject = {"key": "depth", "unit": "m", "start": 0, "end": -6582.36, "colorPresets": {"default": depth_default_color_preset}, "scale_display": true}; // parameter key name, unit, range start / end, color preset(s) if any..

var currentParameters = {}; 

currentParameters.depth_parameter = depthParameterObject;

function createParameter(key){

    const parameter_div_container = document.createElement("div");

}


function openGradientEditor(key){
//console.log('here');
createGrapick(key);

}

var createGrapick = function(key) {
gp = new Grapick({
    el: '#'+key+'_parameter',
    direction: 'right',
    min: 0,
    max: 100,
    unit: 'm'
});

if(currentParameters[key+'_parameter'].colorPresets.default.length != 0)
{
    var colorPreset = currentParameters[key+'_parameter'].colorPresets.default;

    for(var i = 0; i <  colorPreset.length; i++){

        var stopPosition = (colorPreset[i][1] * 100.00) / -6582.36;
        gp.addHandler(stopPosition, 'rgb('+colorPreset[i][0][0]+','+colorPreset[i][0][1]+','+colorPreset[i][0][2]+')', colorPreset[i][0][3]);


    }
}

else{

    gp.addHandler(0, '#085078', 1);
    gp.addHandler(100, '#85D8CE', 1, { keepSelect: 1 });

}

gp.on('change', function(complete) {
    const value = gp.getValue();
    document.body.style.backgroundImage = value;
    copyTxt.value = value;

    window[key + '_gradientTexture'] = new THREE.Texture(updateGradientCanvas(key, 512));
    window[key + '_material'].uniforms.gradientTexture.value.needsUpdate = true;
})
gp.emit('change');

$('#'+key+'_parameter_container').css('display','block');
console.log(gp);
};

var destroyGrapick = function() {
gp.destroy();
gp = 0;
}


// Make the DIV element draggable:
dragElement(document.getElementById("mydiv"));

function dragElement(elmnt) {
  var pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;
  if (document.getElementById(elmnt.id + "header")) {
    // if present, the header is where you move the DIV from:
    document.getElementById(elmnt.id + "header").onmousedown = dragMouseDown;
  } else {
    // otherwise, move the DIV from anywhere inside the DIV:
    elmnt.onmousedown = dragMouseDown;
  }

  function dragMouseDown(e) {
    e = e || window.event;
    e.preventDefault();
    // get the mouse cursor position at startup:
    pos3 = e.clientX;
    pos4 = e.clientY;
    document.onmouseup = closeDragElement;
    // call a function whenever the cursor moves:
    document.onmousemove = elementDrag;
  }

  function elementDrag(e) {

    //elmnt.style.display = "block";
    elmnt.style.left = e.clientX - 250 +"px";
    elmnt.style.top =  e.clientY + "px";
/*
    e = e || window.event;
    e.preventDefault();
    // calculate the new cursor position:
    pos1 = pos3 - e.clientX;
    pos2 = pos4 - e.clientY;
    pos3 = e.clientX;
    pos4 = e.clientY;
    // set the element's new position:
    elmnt.style.top = (elmnt.offsetTop - pos2) + "px";
    elmnt.style.left = (elmnt.offsetLeft - pos1) + "px";
    */
  }

  function closeDragElement() {
    // stop moving when mouse button is released:
    document.onmouseup = null;
    document.onmousemove = null;
  }
}

var upType, unAngle, gp;

var copyTxt = document.querySelector('.txt-value');
var swType = document.getElementById('switch-type');
var swAngle = document.getElementById('switch-angle');
var copyToClipboard = function(str) {
var el = document.createElement('textarea');
el.value = str;
el.setAttribute('readonly', '');
el.style.position = 'absolute';
el.style.left = '-9999px';
document.body.appendChild(el);
el.select();
document.execCommand('copy');
document.body.removeChild(el);
};

swType.addEventListener('change', function(e) {
    alert('zob');
gp && gp.setType(this.value || 'linear');
});

swAngle.addEventListener('change', function(e) {
gp && gp.setDirection(this.value || 'right');
});

var copyBtn = document.querySelector('.copy-btn');
copyBtn.addEventListener('click', function(e) {
var iconOrig = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M19 21H8V7h11m0-2H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2m-3-4H4c-1.1 0-2 .9-2 2v14h2V3h12V1z"></path></svg>';
var iconDone = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M21 7L9 19l-5.5-5.5 1.41-1.41L9 16.17 19.59 5.59 21 7z"></path></svg>';
copyToClipboard(copyTxt.value);
copyBtn.innerHTML = iconDone;
setTimeout(() => copyBtn.innerHTML = iconOrig, 2000)
});




// createGrapick(); destroyGrapick();




   var NorthLimit,SouthLimit,EastLimit,WestLimit;
$(function() {
    //setInterval("console.log('\\n totalJSHeapSize : '+window.performance.memory.totalJSHeapSize+'\\n jsHeapSizeLimit : '+window.performance.memory.jsHeapSizeLimit+'\\n usedJSHeapSize  : '+window.performance.memory.usedJSHeapSize);",1000);
    //initBuffer(0, 0, 0, composeZoneBuffer);
    //initMainBuffer(-22,-12,0); //Gibraltar
    //initMainBuffer(-18,-8,0); //Spain - France
    //initMainBuffer(-6,-12,0); //Italy
    //initMainBuffer(6,-8,0); //Greece / Lybia
    //initMainBuffer(12,-3,0); //  Turkey / Egypt
    //initMainBuffer(17,-13,0); //  Black Sea

    //initMainBuffer2(53,49,0);

    initMainBuffer2(initialPosition[0],initialPosition[1],0);
/*
    NorthLimit = 47.3;
    SouthLimit = 25.0;
    EastLimit = 41.77;
    WestLimit = -16.25;
*/    
});

var initialPosition = [126,99,0];

var ERDAPP_Request = "https://coastwatch.pfeg.noaa.gov/erddap/tabledap/erdGtsppBest.json?longitude,latitude,depth,time,temperature,salinity&longitude%3E=-35.99947917&longitude%3C=49.33272899&latitude%3E=4.66733101&latitude%3C=89.99947917&time%3E=2015-05-23T12:00:00Z&time%3C=2015-05-31T12:00:00Z&depth=10";

var boundsPerZoomLevel = [[-35.99947917, 49.33272899, 89.99947917, 4.66733101]];

var LongRangeSizeInDeg = 85.33220816;
var LatRangeSizeInDeg = 85.33214816;

var LongTileStepMinZoomLevelInDegree = [17.066441632,8.533220816,4.266610408,2.133305204,1.066652602,0.533326301,0.2666631505];
var LatTileStepMinZoomLevelInDegree = [17.066429632,8.533214816,4.266607408,2.133303704,1.066651852,0.533325926,0.266662963];

var WestInitialGap = 0.00208334; // Don't ask me why, EMODNET first gap between the first two longitude values is twice wide than all the following ones...

var firstStep = 0.00104166;
var secondStep = 0.00104167;
var thirdStep = 0.00104167;
var fourthStep = 0.00104166;

var max_West_Long = -35.99947917;
//var max_East_Long = 42.99947917;
var max_East_Long = 42.99947917;
var max_North_Lat = 89.99947917;
var max_South_Lat = 15.00052083;

var Lat_Dist = 74.99895834;
var Long_Dist = 78.99895834;
                 //   0     1     2     3      4      5      6      7       8       9       10       11        12        13        14       15         16         17
var imgSlotsSize = [[1,4],[2,4],[4,4],[8,4],[16,4],[32,4],[64,4],[256,1],[512,2],[1024,4],[1280,5],[2048,8],[2560,10],[3840,15],[4096,16],[7680,30],[8192,32],[10240,20],[20480,80]];

var initialPosZoom =  [[0,0]];

var resImg = 256;

var gridResLevel = 11; //console.log(renderer);



var gridRes = imgSlotsSize[gridResLevel][0];
			
var zoomLevel = 5;
//var zoomLevel = 0;

var distBoundsLong = LongTileStepMinZoomLevelInDegree[zoomLevel]*imgSlotsSize[gridResLevel][1];
var distBoundsLat = LatTileStepMinZoomLevelInDegree[zoomLevel]*imgSlotsSize[gridResLevel][1];


/*
    //console.log("distBoundsLong : "+distBoundsLong);
    //console.log("distBoundsLat : "+distBoundsLat);

var LongCoord = ((index_X * distBoundsLong) / imgSlotsSize[gridResLevel][0]) + boundsPerZoomLevel[0][0] + (initialPosition[0] * LongTileStepMinZoomLevelInDegree[zoomLevel]);

var LatCoord = boundsPerZoomLevel[0][2] - ((index_Z * distBoundsLat) / imgSlotsSize[gridResLevel][0]) - (initialPosition[1] * LongTileStepMinZoomLevelInDegree[zoomLevel]);


*/

var latRange = [ max_North_Lat - (initialPosition[1] * LatTileStepMinZoomLevelInDegree[zoomLevel]), max_North_Lat - (initialPosition[1] * LatTileStepMinZoomLevelInDegree[zoomLevel]) - distBoundsLat];
var longRange = [ max_West_Long + (initialPosition[0] * LongTileStepMinZoomLevelInDegree[zoomLevel]), max_West_Long + (initialPosition[0] * LongTileStepMinZoomLevelInDegree[zoomLevel]) + distBoundsLong];

//var longRange = [ (initialPosition[0] * LongTileStepMinZoomLevelInDegree[zoomLevel]), LongTileStepMinZoomLevelInDegree[zoomLevel] * imgSlotsSize[zoomLevel][1]];

var nextZoomLevel = zoomLevel + 1;

var position = [0,0,zoomLevel];

var localPos = [0,0];

var nextZoomLevelImgArray = ['','','',''];

var prefetchBuffers = [];

var centerBuffers = [];

var EastBuffers = [];

var mainBuffers = [];

var mainBuffersInitialOffset = 263168;

//var zoneBuffer = new Uint16Array(gridRes*gridRes);

var zoneBuffer = new Uint32Array(imgSlotsSize[gridResLevel][0] ** 2);

var mainBuffer = new Uint32Array((resImg ** 2) * (imgSlotsSize[gridResLevel][1] ** 2));

var maxDepth = 0.0;

// Bathymetry elevation model viewer
// Kaveh Rassoulzadegan - CIESM 2015-2021
function memcpyUI16(dst, dstOffset, src, srcOffset, length) {
  var dstUI16 = new Uint16Array(dst, dstOffset, length);
  var srcUI16 = new Uint16Array(src, srcOffset, length);
  dstUI16.set(srcUI16);
};

function memcpyUI32(dst, dstOffset, src, srcOffset, length) {
  var dstUI32 = new Uint32Array(dst, dstOffset, length);
  var srcUI32 = new Uint32Array(src, srcOffset, length);
  dstUI32.set(srcUI32);
};

function memcpyF32(dst, dstOffset, src, srcOffset, length) {
  var dstF32 = new Float32Array(dst, dstOffset, length);
  var srcF32 = new Float32Array(src, srcOffset, length);
  dstF32.set(srcF32);
};

function byteString(n) {
  return ("00000000" + n.toString(2)).substr(-8);
}

function ImageExist(url) 
{
   var img = new Image();
   img.src = url;
   return img.height != 0;
}

function initMainBuffer2(xDir, yDir, zDir, callback)
{//return false;
	for( var i = 0; i < imgSlotsSize[gridResLevel][1]; i++)
	{
        for( var j = 0; j < imgSlotsSize[gridResLevel][1]; j++)
		{
            var imgPath = 'Tiles2020/'+zoomLevel+'/'+(i+yDir)+'/'+(j+xDir)+'.png?v='+(new Date().getTime());

            //console.log(imgPath);




            var img = new PngImage();

            

			
			
			img.x = j;
			img.y = i;
            

            img.onload = function()
            {	
                //console.log(img);
                //throw new Error("Something went badly wrong!");

                var pngtoy = this.pngtoy;
                
                var index = (this.y * imgSlotsSize[gridResLevel][1])+this.x;


                
                var dataObj = pngtoy.decode().then(function(results)
                {
                    

                    //console.log(results.bitmap);


                    var pixels = new Uint8Array(results.bitmap);

                    mainBuffers[index] = new Uint32Array(256*256);

                    
                    mainBuffers[index].forEach(function(value, ind, array) {

                        //console.log(value);
                        //throw new Error("Something went badly wrong!");

                        array[ind] = parseInt(""+byteString(pixels[(ind * 3)]) + byteString(pixels[(ind * 3)+1]) + byteString(pixels[(ind * 3)+2]),2);

                        /*if (array[ind] == 0)
                            console.log(""+byteString(pixels[(ind * 3)]) + byteString(pixels[(ind * 3)+1]) + byteString(pixels[(ind * 3)+2]),2);*/
                        
                    });
                    
                    
                    //console.log(mainBuffers[index]);
                    if(mainBuffers.length == imgSlotsSize[gridResLevel][1] ** 2)
                    {
                        feedMainBuffer(mainBuffer, mainBuffers, function (){

                            composeZoneBuffer(initScene);
                            //setTimeout(initScene,1000);
                            //initScene();

                        });

                        
                    }
                    
                });                  
                                
            }

            img.onerror = function() {
                var index = (this.y * imgSlotsSize[gridResLevel][1])+this.x;
                mainBuffers[index] = new Uint32Array(256*256);
                
            };



		
			
			
			img.src = imgPath;
            //console.log(mainBuffers);
            //throw new Error("Something went badly wrong!");
        }
    }
    	
}

function initMainBuffer(xDir, yDir, zDir, callback)
{
	for( var i = 0; i < imgSlotsSize[gridResLevel][1]; i++)
	{
		for( var j = 0; j < imgSlotsSize[gridResLevel][1]; j++)
		{
			var pow2 = Math.pow(2, zoomLevel + zDir);
			var imgPath = 'tiles/'+(parseInt(position[2]) + zDir)+'/';
			var nextYLevel = position[1] + yDir + (pow2/2) + i;
			imgPath += parseInt(nextYLevel)+'/';
			var nextXLevel = position[1] + xDir + (pow2/2) + j;
			imgPath += parseInt(nextXLevel)+'.png?v='+(new Date().getTime());
			console.log(imgPath);
			var img = new PngImage();
			
			img.x = j;
			img.y = i;
		
			img.onload = function()
			{				
				var pngtoy = this.pngtoy;
				
				var index = (this.y * imgSlotsSize[gridResLevel][1])+this.x;
				
				var dataObj = pngtoy.decode().then(function(results)
				{
					mainBuffers[index] = new Uint16Array(results.bitmap);
                    
                    mainBuffers[index].forEach(function(value, ind, array) {
                        array[ind] = ((value & 0xff) << 8) | ((value & 0xff00) >>> 8);
                    });
					//console.log(mainBuffers.length);
					if(mainBuffers.length == imgSlotsSize[gridResLevel][1] ** 2)
					{
                        feedMainBuffer(mainBuffer, mainBuffers, function (){

                            composeZoneBuffer(initScene(initsceneFinished));
                            //setTimeout(initScene,1000);
                            //initScene();

                        });

                        
					}
					
				});                  
								
			}
			
			img.src = imgPath;
		}
	}
    	
}

function changeGridSize() {

scene.remove( mesh );

geometry = new THREE.PlaneBufferGeometry( 2048, 2048, gridRes - 1, gridRes - 1 );
geometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

normalBatch = new THREE.PlaneBufferGeometry( 1024, TranslationStep * 2, gridRes - 1, TranslationStep * 2);
normalBatch.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

vertices = geometry.attributes.position.array;

//console.log(vertices);

generateHeight();
//generateBatchHeight(TranslationStep);

//geometry.computeFaceNormals();
geometry.computeVertexNormals();

normalBatch.computeVertexNormals();

mesh = new THREE.Mesh( geometry, material );

scene.add( mesh );

updateMesh();    
}
/*
function changeGridSize() {

scene.remove( mesh );

geometry = new THREE.PlaneBufferGeometry( 2048, 2048, gridRes - 1, gridRes - 1 );
geometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

normalBatch = new THREE.PlaneBufferGeometry( 1024, TranslationStep * 2, gridRes - 1, TranslationStep * 2);
normalBatch.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

vertices = geometry.attributes.position.array;

//console.log(vertices);

generateHeight();
//generateBatchHeight(TranslationStep);

//geometry.computeFaceNormals();
geometry.computeVertexNormals();

normalBatch.computeVertexNormals();

mesh = new THREE.Mesh( geometry, material );

scene.add( mesh );

updateMesh();    
}
*/



function feedMainBuffer(dst, srcBufferArray, callback){
/*
    var centerTiles = [];
    var startSlot = 0;
    var endSlot = 0;

    for (var i = 0; i < (imgSlotsSize[gridResLevel][1] / 2); i++){



        startSlot = (srcBufferArray.length / 2) - ((imgSlotsSize[gridResLevel][1]**2)/4) + (imgSlotsSize[gridResLevel][1] / 4) + (i * imgSlotsSize[gridResLevel][1]);

        endSlot = startSlot + (imgSlotsSize[gridResLevel][1] / 2);

        var stripe = srcBufferArray.slice(startSlot, endSlot);

        for ( var j = 0; j < stripe.length; j++){

            for(var y = 0; y < 256; y++)
            {
                //memcpyUI16(dst.buffer, (y * stripe.length * 512) + (j * 512) + ( stripe.length * i * (imgSlotsSize[gridResLevel][0]**2) * 2), stripe[j].buffer, y * 512, 256);
            }

        }

        console.log("startSlot : " + startSlot);
        console.log("endSlot : " + endSlot);

        console.log(centerTiles);
    
    }

    console.log("centerTiles length =" + centerTiles.length);
*/

var stripSize = imgSlotsSize[gridResLevel][1];
//console.log(srcBufferArray);

for (var i = 0; i < stripSize; i++)
    for (var j = 0; j < stripSize; j++)
        for(var y = 0; y < 256; y++)
            { 
                //console.log(j + (i * stripSize));
                        memcpyUI32(dst.buffer, ((j*resImg) + (y * resImg * stripSize) + (i * stripSize * (resImg ** 2))) * 4, srcBufferArray[j + (i * stripSize)].buffer, y * resImg * 4, resImg);
                            //memcpyUI16(dst.buffer, ((j) * 512) + (i * imgSlotsSize[gridResLevel][1] * 512 * 256) + (y * 512 * imgSlotsSize[gridResLevel][1]), srcBufferArray[cnt].buffer, y * 512, 256);
            }
/*
for(var y = 0; y < 256; y++)
{
            memcpyUI16(dst.buffer, y * resImg * stripSize * 2, srcBufferArray[0].buffer, y * resImg * 2, resImg);
            memcpyUI16(dst.buffer, ((y * resImg * stripSize) + resImg) * 2, srcBufferArray[1].buffer, y * resImg * 2, resImg);
            memcpyUI16(dst.buffer, ((y * resImg * stripSize) + resImg * 2) * 2, srcBufferArray[2].buffer, y * resImg * 2, resImg);
            memcpyUI16(dst.buffer, ((y * resImg * stripSize) + resImg * 3) * 2, srcBufferArray[3].buffer, y * resImg * 2, resImg);
            memcpyUI16(dst.buffer, ((y * resImg * stripSize) + (stripSize * resImg ** 2)) * 2, srcBufferArray[4].buffer, y * resImg * 2, resImg);

                //memcpyUI16(dst.buffer, ((j) * 512) + (i * imgSlotsSize[gridResLevel][1] * 512 * 256) + (y * 512 * imgSlotsSize[gridResLevel][1]), srcBufferArray[cnt].buffer, y * 512, 256);
}
*/
/*

for(var i = 0; i < stripSize; i++)
{       
    for(var j = 0; j < stripSize; j++)
    {
        for(var y = 0; y < 256; y++)
        {
            memcpyUI16(dst.buffer, ((y * resImg * stripSize) + (i * (resImg ** 2) * stripSize)) * 2, srcBufferArray[i].buffer, y * resImg * 2, resImg);

                //memcpyUI16(dst.buffer, ((j) * 512) + (i * imgSlotsSize[gridResLevel][1] * 512 * 256) + (y * 512 * imgSlotsSize[gridResLevel][1]), srcBufferArray[cnt].buffer, y * 512, 256);
        }
    }
}
*/
    /*
    for(var i = 0; i < stripSize ; i++){
        for(var j = 0; j < stripSize ; j++){

            for(var y = 0; y < 256; y++)
            {
                memcpyUI16(dst.buffer, (((resImg ** 2) * i * stripSize) + (y * resImg * stripSize)) * 2, srcBufferArray[(i * j) + j].buffer, y * 512, 256);

                //memcpyUI16(dst.buffer, ((j) * 512) + (i * imgSlotsSize[gridResLevel][1] * 512 * 256) + (y * 512 * imgSlotsSize[gridResLevel][1]), srcBufferArray[cnt].buffer, y * 512, 256);
            }
        }
        */

/*

    var stripSize = imgSlotsSize[gridResLevel][1];

    for(var i = 0; i < stripSize ; i++){
        for(var j = 0; j < stripSize ; j++){

            for(var y = 0; y < 256; y++)
            {
                memcpyUI16(dst.buffer, ((resImg ** 2) * i * stripSize) + (y * resImg * stripSize), srcBufferArray[(i * j) + j].buffer, y * 512, 256);

                //memcpyUI16(dst.buffer, ((j) * 512) + (i * imgSlotsSize[gridResLevel][1] * 512 * 256) + (y * 512 * imgSlotsSize[gridResLevel][1]), srcBufferArray[cnt].buffer, y * 512, 256);
            }
        }
    }
*/
    callback();

}

function concatTypedArrays(a, b) { // a, b TypedArray of same type
    var c = new (a.constructor)(a.length + b.length);
    c.set(a, 0);
    c.set(b, a.length);
    return c;
}

function composeZoneBuffer(callback)
{ 

    /*
    mainBufferLineSize = imgSlotsSize[gridResLevel][0];

    
    mainBufferLineOffset = (resImg * (imgSlotsSize[gridResLevel][1] - (mainBufferLineSize / resImg))) * 2;
    mainBufferStart = (((resImg ** 2) * imgSlotsSize[gridResLevel][1]) + (mainBufferLineSize*(imgSlotsSize[gridResLevel][1] - (mainBufferLineSize / resImg)))) * 2;

    //console.log(mainBuffer);
    
    for(var y = 0; y < mainBufferLineSize; y++)
    {
        memcpyUI16(zoneBuffer.buffer, y * mainBufferLineSize * 2, mainBuffer.buffer, (y * mainBufferLineOffset) + mainBufferStart, mainBufferLineSize);
    }*/

    var zoneBufferLine = imgSlotsSize[gridResLevel][0];
    var mainBufferLine = imgSlotsSize[gridResLevel][1] * resImg;

    var stripSize = imgSlotsSize[gridResLevel][1];

    if(mainBuffer.length == zoneBuffer.length)
        memcpyUI32(zoneBuffer.buffer, 0, mainBuffer.buffer, 0);
    
    else if(zoneBuffer.length < mainBuffer.length){

        for(var i = 0; i < zoneBufferLine; i++){

            memcpyUI32(zoneBuffer.buffer, i * zoneBufferLine * 4, mainBuffer.buffer, ((stripSize / 4) * stripSize * (resImg ** 2) + (i * mainBufferLine * (stripSize / 4))) * 4, zoneBufferLine);

        }
        
    }

    callback();

}

function browseZoneBuffer()
{
	for(var y = 0; y < gridRes; y++)
        memcpyUI16(zoneBuffer.buffer, y * gridRes * 2, mainBuffer.buffer, (y+position[1]) * gridRes * 2, gridRes);

        //memcpyUI16(zoneBuffer.buffer, y * 1024, mainBuffer.buffer, ((y+position[1] * (512/gridRes)) * 1024 *2) + (2048 * 256) + 512 + (position[0] * 2 * (512/gridRes)), gridRes);
        
        //memcpyUI16(zoneBuffer.buffer, y * 1024, mainBuffer.buffer, ((y+position[1]) * 1024 *2) + (2048 * 256) + 512 + (position[0] * 2), 512);	
}

function generateBatchHeight(direction, step) {

    for ( var y = 0; y < (step * 2); y++ )
        for ( var x = 0; x < gridRes; x++ )
            normalBatch.attributes.position.array[ (((y * gridRes) + x) * 3) + 1 ] = zoneBuffer[( (x + (512 * y)) * ((resImg * 2)/gridRes))] / ratio;
}

function updateHeight() {

/*
    var arrayTest = new Float32Array([0,1,2,3,4,5,6,7,8,9]);

    console.log(arrayTest);

    arrayTest.set(arrayTest.slice(0,7),3);

    console.log(arrayTest);
*/
   // 
   console.log(geometry.attributes.position.array);

    //vertices.set(new Float32Array(512*3*64));

    normalBatch.attributes.position.array.set(vertices.slice(0, normalBatch.attributes.position.array.length));
    normalBatch.computeVertexNormals();

    var newArray = concatTypedArrays(normalBatch.attributes.position.array, geometry.attributes.position.array.slice(0, geometry.attributes.position.array.length-normalBatch.attributes.position.array.length));
    

    console.log(newArray);

    geometry.attributes.position.array.set(newArray);

    
    geometry.attributes.position.needsUpdate = true;

   // console.log(geometry.attributes.position.array.toLocaleString());
/*
    for ( var y = 0; y < (TranslationStep * 2); y++ )
        for ( var x = 0; x < gridRes; x++ )
        geometry.attributes.position.array[ (((y * gridRes) + x) * 3) + 1 ] = zoneBuffer[( (x + (512 * y)) * ((resImg * 2)/gridRes))] / ratio;
     */   
}


function updateNormals(direction, step){ 

    if(direction == "u"){


//console.log(normalBatch.attributes.position.array.length);
//console.log(normalBatch.attributes.position.array.length - 1);

        normalBatch.attributes.position.array.set(vertices.slice(0, normalBatch.attributes.position.array.length - 1));
        normalBatch.computeVertexNormals();

        //geometry.attributes.position.array.set(geometry.attributes.position.array.slice(0, geometry.attributes.position.array.length - normalBatch.attributes.position.array.length - 1), 768 * (gridRes / resImg) * TranslationStep);
        geometry.attributes.normal.array.set(geometry.attributes.normal.array.slice(0, geometry.attributes.normal.array.length - normalBatch.attributes.normal.array.length - 1), 768 * (gridRes / resImg) * TranslationStep);
        //geometry.attributes.position.array.set(normalBatch.attributes.position.array);
        geometry.attributes.normal.array.set(normalBatch.attributes.normal.array);
        //geometry.getAttribute('normal').array.set(geometry.getAttribute('normal').array.slice(0, geometry.attributes.normal.array.length - normalBatch.attributes.normal.array.length - 1), 384);
        //geometry.getAttribute('normal').array.set(normalBatch.getAttribute('normal').array);

        

    }

    else if(direction == "d"){

        //console.log(vertices.slice((gridRes * gridRes * 3) - (gridRes * 3 * step * 2), (gridRes * gridRes * 3)));

        normalBatch.attributes.position.array.set(vertices.slice((gridRes * (gridRes-1) * 3) - (gridRes * 3 * step * 2), (gridRes * gridRes * 3)), 0);

        normalBatch.computeVertexNormals();

        geometry.getAttribute('normal').array.set(geometry.getAttribute('normal').array.slice(((gridRes) * step * 3), (gridRes * gridRes * 3)), 0);

        geometry.getAttribute('normal').array.set(normalBatch.getAttribute('normal').array, gridRes * (gridRes-1) * 3 - ((gridRes) * 3 * step * 2));

    }




}

function updateGrid(direction,step)
{ 
		browseZoneBuffer();
		generateHeight();
        //updateHeight();
        //generateBatchHeight(direction, step);
        updateNormals(direction, step);

        mesh.geometry.attributes.position.needsUpdate = true;
        mesh.geometry.attributes.normal.needsUpdate = true;

}


function getBaseLog(x, y) {
  return Math.log(y) / Math.log(x);
}

/*
var down = false;
document.addEventListener('keydown', function () {
    if(down) return;
    down = true;

    position[1] -= TranslationStep;
    updateGrid("u", TranslationStep);

    // your magic code here
}, false);

document.addEventListener('keyup', function () {
    down = false;
}, false);

*/
/*
var gui = new dat.GUI({ load: getPresetJSON(), preset: 'Preset1' });

var baseGUIObject = {

    

};
*/

function getController(folderName, name) {
  let controller = null;
  let folder = getFolder(folderName);
  let controllers = folder.__controllers;
  for (let i = 0; i < controllers.length; i++) {
    let c = controllers[i];
    if (c.property == name || c.name == name) {
      controller = c;
      console.log(c);
      break;
    }
  }
  return controller;
}

function getFolder(name) {
  let folder = null;
  let folders = gui.__folders;
  for (const item in folders) {
        //console.log(gui.__folders[item]);
        if (gui.__folders[item].name == name) {
            folder = gui.__folders[item];
            //console.log(gui.__folders[item]);
            break;
        }
    }
    
  return folder;
}

function insertRecycle(){

    var folder = getFolder("FolderNameC");

    var node = document.createElement("DIV");
    var textnode = document.createTextNode(" - Delete layer");         // Create a text node
    node.appendChild(textnode);                              // Append the text to <li>

    folder.__ul.firstChild.innerHTML = "<table style='position:relative;'><tr><td>FolderNameC</td><td> - </td><td><div style='position:absolute;z-index:10000000000000;top:1px;' onclick='alert(\"zob\");'>delete layer</div></td></tr></table>";
    //folder.__ul.firstChild.insertAdjacentElement('beforeend', node);
    

    //console.log(folder);

}

//var gui = new dat.GUI( { autoPlace: false, width: 300 } );





var gui = new dat.GUI({ load: getBasePresetJSON(), preset: 'Preset1', width: 480 });




var seafloorParameters = gui.addFolder('Seafloor parameters');

var baseColors = [255, 255, 255, 255, 0, 0, 255, 128, 51, 255, 204, 51, 0, 255, 77, 0, 0, 255, 0, 0, 130, 26, 0, 64];

var baseDepths = [-0.00, -0.01, -1000.00, -2000.00, -3000.00, -4000.00, -5000.00, -6000.00];

var depthUnit = "m";


var depth_gradient_values = [[[255, 255, 255], 0.0, 0.0], [[255, 0, 0], 0.01, 0.01], [[255, 128, 51], 0.28999, 1000.00], [[255, 204, 51], 0.43199, 2000.00], [[0, 255, 77], 0.57399, 3000.00], [[0, 0, 255], 0.71599, 4000.00], [[0, 0, 130], 0.85799, 5000.00], [[26, 0, 64], 1.0, 7000]]; // multidim array [][0] = stopColor value || [][1] = stopColor position || [][2] = stopColor ruler value

var baseRatios = [0.0001, 0.1428571, 0.1428571, 0.1428571, 0.1428571, 0.1428571, 0.1428571, 0.1428571];

var numColors = 8;

var mainElevation = 10;

var gridControls = {

    Elevation: mainElevation,
    type1_gradient: true,
	type1_boolean: false,
    type2_string: 'string',
    type3_number: 0,
    type4_function: function () {
  	    alert('This is a function.');
  },
  ERDDAPExample: false,
  Wireframe: false
  
  /*,
  depth_postion_1: 0.00,
  depth_color_1: [ 255, 255, 255 ],
  depth_postion_2: 0.01,
  depth_color_2: [ 255, 0, 0 ],
  depth_postion_3: 1000.00,
  depth_color_3: [ 255, 128, 51 ],
  depth_postion_4: 2000.00,
  depth_color_4: [ 255, 204, 51 ],
  depth_postion_5: 3000.00,
  depth_color_5: [ 0, 255, 77 ],
  depth_postion_6: 4000.00,
  depth_color_6: [ 0, 0, 255 ],
  depth_postion_7: 5000.00,
  depth_color_7: [ 0, 0, 130 ],
  depth_postion_8: 6000.01,
  depth_color_8: [ 26, 0, 64 ]*/
};

var object2 = {
	string1: 'string1',
  string2: 'string2'
};

var object3 = {
	color0: "#ffae23", // CSS string
  color1: [ 0, 128, 255 ], // RGB array
  color2: [ 0, 128, 255, 0.3 ], // RGB with alpha
  color3: { h: 350, s: 0.9, v: 0.3 } // Hue, saturation, value
};
// dat.GUI will modify colors in the format defined by their initial value.

// saveValues: gui.remember must be executed before gui.add
gui.remember(gridControls);
gui.remember(object2);

// setController: boolean, string, number, function
var Elevation = seafloorParameters.add(gridControls, 'Elevation', 1, 500).step(1).listen();


function updateGradientCanvas(key, size){

    var canvas = document.getElementById( key+'_gradient_canvas' );
    canvas.width = size;
    canvas.height = 50;
    var context = canvas.getContext( '2d' );
    context.rect( 0, 0, size, 50 );
    var canvasGradient = context.createLinearGradient( 0, 25, size, 25 );


    for(var i = 0; i < gp.handlers.length; i++)
    {
        canvasGradient.addColorStop(gp.handlers[i].position / 100, gp.handlers[i].color);
    }

    context.fillStyle = canvasGradient;
    context.fill();

    //$("#gradientDiv").append(canvas);

    return canvas;
}

/*
function updateGradientCanvas(key, size, values){

    var canvas = document.getElementById( key+'_gradient_canvas' );
    canvas.width = size;
    canvas.height = 50;
    var context = canvas.getContext( '2d' );
    context.rect( 0, 0, size, 50 );
    var canvasGradient = context.createLinearGradient( 0, 25, size, 25 );

    for(var i = 0; i < values.length; i++)
    {
        canvasGradient.addColorStop(values[i][1], 'rgb('+values[i][0][0]+', '+values[i][0][1]+', '+values[i][0][2]+')');
    }

    context.fillStyle = canvasGradient;
    context.fill();

    //$("#gradientDiv").append(canvas);

    return canvas;
}
*/

function createGradientCanvas(key, size, values){

    var canvas = document.createElement( 'canvas' );
    canvas.id = key+'_gradient_canvas';
    canvas.width = size;
    canvas.height = 50;
    var context = canvas.getContext( '2d' );
    context.rect( 0, 0, size, 50 );
    var canvasGradient = context.createLinearGradient( 0, 25, size, 25 );

    for(var i = 0; i < values.length; i++)
    {
        canvasGradient.addColorStop(values[i][1], 'rgba('+values[i][0][0]+', '+values[i][0][1]+', '+values[i][0][2]+',1.0)');
    }

    context.fillStyle = canvasGradient;
    context.fill();

    $("#gradientDiv").append(canvas);
    
    return canvas;
}

var All_controls = {};

function createGradientController(parentGUIElement, values, size, name, key){

    //var gradientController = parentGUIElement.addFolder(name);

    //All_controls = {};
    //gui.remember(All_controls);

    var range = getGradientRange(key, values);
    var rangeSize = 0;

    if((range[0] < 0 && range[1] < 0) || (range[0] >= 0 && range[1] >= 0))
        rangeSize = Math.abs(range[1]) - Math.abs(range[0]);
    else
        rangeSize = Math.abs(range[0]) + Math.abs(range[1]);

/*
    for(var i = 0; i < values.length; i++)
    {
        
        All_controls[key+'_position_'+i] = values[i][2];
        All_controls[key+'_color_'+i] = values[i][0];       
        
        var dapos = gradientController.add(All_controls, key+'_position_'+i, 0.00, rangeSize).step(1.00).listen();

        dapos.onChange(function(value) 
        {   
            updateGradientStopPositions(key, size);
        });


        var dacol = gradientController.addColor(All_controls, key+'_color_'+i);
        dacol.onChange(function(value) 
        {   
            updateGradientColors(key, values);
        });
        
    }
    */

    return createGradientCanvas(key, size, values);
}

function getGradientRange(key, values){

    var min = values[0][2];
    var max = values[values.length - 1][2];

    return [min, max];

}

function updateGradientStopPositions(key, size){

    var values = window[key+'_gradient_values'];
    var range = getGradientRange(key, values);
    var rangeSize = 0;

    if((range[0] < 0 && range[1] < 0) || (range[0] >= 0 && range[1] >= 0))
        rangeSize = Math.abs(range[1]) - Math.abs(range[0]);
    else
        rangeSize = Math.abs(range[0]) + Math.abs(range[1]);

    for(var i = 0; i < values.length; i++){

        values[i][2] = window['All_controls'][key+'_position_'+i];

        if(i > 0){

            if(values[i][2] < values[i-1][2]){

               /* values[i][2] = window['All_controls'][key+'_position_'+(i-1)]; + 10.0;*/
                window['All_controls'][key+'_position_'+(i-1)] = window['All_controls'][key+'_position_'+i];
                values[i][2] = window['All_controls'][key+'_position_'+i];
            }

            if( i < (values.length - 1)){

                if(values[i][2] > values[i+1][2]){

                    window['All_controls'][key+'_position_'+(i+1)] = window['All_controls'][key+'_position_'+i];
                    values[i][2] = window['All_controls'][key+'_position_'+i];
/*
                    values[i][2] = window['All_controls'][key+'_position_'+(i+1)]; - 10.0;
                    window['All_controls'][key+'_position_'+i] = values[i][2];
*/
                }


            }
                

            if(Math.sign(values[i][2]) != Math.sign(values[i-1][2]))
                values[i][1] =  Math.abs(Math.abs(values[i][2]) + Math.abs(values[i - 1][2])) / rangeSize;
            else
                values[i][1] =  Math.abs(Math.abs(values[i][2]) - Math.abs(values[i - 1][2])) / rangeSize;

            //values[i][1] = Math.abs(values[i][1] + values[i-1][1] - 0.03);
        }

        else
        {
            if(values[i][2] > values[i+1][2]){

                window['All_controls'][key+'_position_'+(i+1)] = window['All_controls'][key+'_position_'+i];
                values[i][2] = window['All_controls'][key+'_position_'+i];
                /*
                values[i][2] = window['All_controls'][key+'_position_'+(i+1)]; - 10.0;
                window['All_controls'][key+'_position_'+i] = values[i][2];
                */
            }

            //values[i][2] = 0.00;

        }

        console.log(values[i][1]);
            
        
    }  
    //console.log(baseColors);

    try{
        /*console.log('here');
        window[key+'_gradient_values'] = values;*/

        window[key + '_gradientTexture'] = new THREE.Texture(updateGradientCanvas(key, size));
 /*       window[key + '_gradientTexture'].needsUpdate = true;


        material.needsUpdate = true;*/

        window[key + '_material'].uniforms.gradientTexture.value.needsUpdate = true;

    }
    catch(e){console.log(e);}

    

}


function updateGradientColors(key, values){

    var colors = [];

    for(var i = 1; i <= numColors; i++){

        colors = colors.concat(window[key+'_color_'+i]);
    }  
    /*
    //console.log(baseColors);

*/
    targetTexture = new THREE.Texture( depthGradientTexture );
    targetTexture.needsUpdate = true;
}


var obj = { add:function(){ console.log("clicked") }};

//gui.add(obj,'add');


//gui.add(gridControls, 'type1_boolean');
//gui.add(gridControls, 'type2_string');

/*
var folder1 = gui.addFolder('FolderNameA');
folder1.add(gridControls, 'type3_number', -5, 5);
folder1.add(gridControls, 'type4_function');

// collapse folder1
folder1.close();

var folder2 = gui.addFolder('FolderNameB');
folder2.add(object2, 'string1', {
	'key1': 'string_1',
  'key2': 'string_2',
  'key3': 'string_3'
});
folder2.add(object2, 'string2', [
	'string_1', 'string_2', 'string_3'
]);

var folder3 = gui.addFolder('FolderNameC');
folder3.addColor(object3, 'color0');
folder3.addColor(object3, 'color1');
folder3.addColor(object3, 'color2');
folder3.addColor(object3, 'color3');

// expand folder3
folder3.open();

var depthGradientTest, folder4, node, gradElem, folderHandler, controllerHandler;

//depthGradientTest = { DepthGradient:'function(){ console.log("clicked") }'};

depthGradientTest = { Edit_depth_gradient:function(){ openGradientEditor('depth'); }};

folder4 = gui.addFolder('depth_gradient');

folder4.add(depthGradientTest, 'Edit_depth_gradient');

folder4.add(gridControls, 'type1_gradient');

//folder4.add(gridControls, 'ERDDAPExample');
*/
//var ERDDAPExample = seafloorParameters.add(gridControls, 'ERDDAPExample').listen();
var Wireframe = seafloorParameters.add(gridControls, 'Wireframe', false).listen();
/*
ERDDAPExample.onChange(function(value) 
	{   
        if(ERDDAPExample.object.ERDDAPExample)
            mapERDDAP();
        else unmapERDDAP();

       });
*/
//var ERDDAPExample = gui.add(text, 'ERDDAPExample', false).listen();

// expand folder3
//folder4.open();
/*

node = document.getElementById("gradX");


var gradientLI = document.createElement("LI");

var depth_sliders = [["rgb(255, 255, 255)", 0], ["rgb(255, 0, 0)", 1], ["rgb(255, 128, 51)", 28], ["rgb(255, 204, 51)", 43], ["rgb(0, 255, 77)", 57], ["rgb(0, 0, 255)", 72], ["rgb(0, 0, 130)", 86], ["rgb(26, 0, 64)", 100]];

var depth_slider_ids = ["gradx_slider_0", "gradx_slider_1", "gradx_slider_2", "gradx_slider_3", "gradx_slider_4", "gradx_slider_5", "gradx_slider_6", "gradx_slider_7"];

var depth_slider_options = {
        targets: [], //[element selector] -> array
        sliders: depth_sliders,
        direction: 'left',
        //if linear left | top | right | bottom
        //if radial left | center | right , top | center | bottom 
        type: 'linear', //linear | circle | ellipse
        code_shown: false, //false | true
        change: function(sliders, styles) {
            console.log(this);
        }
    };

console.log(depth_sliders);

gradElem = new gradX("#depth_gradient_editor");

//gradx.sliders = depth_sliders;


$(function() {
    console.log(gradx.sliders);

    for(var i = 0; i < depth_sliders.length; i++){

    
        gradx.add_slider([
                        {
                            color: depth_sliders[i][0],
                            position: depth_sliders[i][1] //no % symbol
                        }Preset1
                    ]);

    }

    gradx.update_style_array();
    gradx.apply_style(gradx.panel, gradx.get_style_value());
    //gradElem.sliders = [];
});
*/





// presetJSON: created from pressing the gear.
function getBasePresetJSON() {
	return {
    "preset": "Default",
    "closed": false,
    "remembered": {
      "Default": {
        "0": {
          "Elevation": mainElevation,
          "type1_boolean": false,
          "type2_string": "string",
          "type3_number": 0
        },
        "1": {
          "string1": "string1",
          "string2": "string2"
        }
      },
      "Preset1": {
        "0": {
          "Elevation": mainElevation,
          "type1_boolean": true,
          "type2_string": "string123",
          "type3_number": -2.2938689217758985
        },
        "1": {
          "string1": "string_2",
          "string2": "string_3"
        }
      }
    },
    "folders": {
    "Seafloor parameters": {
        "preset": "Default",
        "closed": false,
        "folders": {}
      }
    }
  };
}



function generateGUI(){

}

var TranslationStep = 1;

kd.UP.down(function () {
    position[1] -= TranslationStep;
    checkKey();
    updateGrid("u", TranslationStep);
});

kd.DOWN.down(function () {
    position[1] += TranslationStep;
    checkKey();
    updateGrid("d", TranslationStep);
});

kd.LEFT.down(function () {
    position[0] -= TranslationStep;
    checkKey();
    updateGrid("l", TranslationStep);
});

kd.RIGHT.down(function () {
    position[0] += TranslationStep;
    checkKey();
    updateGrid("r", TranslationStep);
});

kd.run(function () {
  kd.tick();
});

function checkKey() {
	
localPos[0] = position[0];
localPos[1] = position[1];

gui.__controllers[3].setValue(position[0]);
gui.__controllers[4].setValue(position[1]);
gui.__controllers[5].setValue(position[2]);
gui.__controllers[6].setValue(localPos[0]);
gui.__controllers[7].setValue(localPos[1]);
}
/*
var settings = {
  message: "dat.GUI",
  checkbox: true,
  colorA: '#FF00B4', 
  colorB: '#22CBFF', 
  step5: 10,
  range: 50,
  Protocol:"Select...",
  Dataset_provider:"Select...",
  speed:0,
  func: function() 
  { 
      console.log(this.range);
  },
  justgooddesign: function() 
  { 
    window.location = "https://www.justgooddesign.com";
  },
  field1: "Field 1",
  field2: "Field 2",
  color0: "#ffae23", // CSS string
  color1: [ 0, 128, 255 ], // RGB array
  color2: [ 0, 128, 255, 0.3 ], // RGB with alpha
  color3: { h: 350, s: 0.9, v: 0.3 } // Hue, saturation, value
};

var GUI = function() {
  this.GridResolution = getBaseLog(2, gridRes);
  this.Elevation = 20.0;
  this.Wireframe = false;
  this.X_Pos = position[0];
  this.Y_Pos = position[1];
  this.Z_Pos = position[2];
  this.localPos_X = localPos[0];
  this.localPos_Y = localPos[1];
  this.CatarinaExample = false;
  this.ERDDAPExample = false;
};

var gui;
var text = new GUI();
gui = new dat.GUI();
gui.closed = true;
var GridResolution = gui.add(text, 'GridResolution').min(1).max(13).step(1).listen();
var Elevation = gui.add(text, 'Elevation', 1, 100).step(1).listen();
var Wireframe = gui.add(text, 'Wireframe', false).listen();
var X_Pos = gui.add(text, 'X_Pos').listen();
var Y_Pos = gui.add(text, 'Y_Pos').listen();
var Z_Pos = gui.add(text, 'Z_Pos').listen();
var localPos_X = gui.add(text, 'localPos_X').listen();
var localPos_Y = gui.add(text, 'localPos_Y').listen();
var CatarinaExample = gui.add(text, 'CatarinaExample', false).listen();
*/

/*
var SPBox = gui.addFolder('Services / Protocols');

var OGCServicesBox = SPBox.addFolder('Open Geospatial Consortium (OGC) protocols');

OGCServicesBox.add(settings, "Protocol", ["Select...", "CSW", "WMS", "WFS", "WCS", "KML"]).setValue("Select...");

OGCServicesBox.add(settings, "Dataset_provider", ["Select...", "EMODNET", "NOAA", "OBIS", "WCS"]).setValue("Select...");

//var OtherServicesBox = SPBox.addFolder('Other protocols');

//var Other_DD = OtherServicesBox.add(text, "Protocol", ["Select...", "REST API", "ERDDAP", "OPeNDAP", "THREDDS", "SOAP"]).setValue("Select...");

OtherServicesBox.add(settings, "Dataset_provider", ["Select...", "EMODNET", "NOAA", "OBIS", "WCS"]).setValue("Select...");

GridResolution.onChange(function(value) 
	{   
        gridResLevel = GridResolution.object.GridResolution;
        
        gridRes =  2 ** GridResolution.object.GridResolution;
        changeGridSize();      
    });

*/
Elevation.onChange(function(value) 
	{   
        //updateMesh();   
    });

Wireframe.onChange(function(value) 
	{   setWireframe();   });
/*
localPos_Y.onChange(function(value) 
	{   updateMesh();   });

CatarinaExample.onChange(function(value) 
	{   
        if(CatarinaExample.object.CatarinaExample)
            showCatarinaObjects();
        else hideCatarinaObjects();

       });
*/





function mapERDDAP(){

    var ERDAPP_Request = "http://coastwatch.pfeg.noaa.gov/erddap/tabledap/erdGtsppBest.json?longitude,latitude,depth,time,temperature,salinity&longitude%3E=-35.99947917&longitude%3C=49.33272899&latitude%3E=4.66733101&latitude%3C=89.99947917&time%3E=2015-05-23T12:00:00Z&time%3C=2015-05-31T12:00:00Z&depth=10";

    for(var i = 0; i < 2000; i+=10){

        var iFrame = $('#target');
        iFrame.load('entity.php?depth='+i);


    }
    

/*
    $.getJSON(ERDAPP_Request, function(data) {

        console.log(data);
    // JSON result in `data` variable
    });
*/
}

function unmapERDDAP(){


}

function generateFeature(data){

    console.log(data);

    for(var i = 0; i < data.table.rows.length; i++){

        const boxGeo = new THREE.BoxBufferGeometry(10, 10, 100);
        boxGeo.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );
        const featuresMaterial =  new THREE.MeshBasicMaterial( { transparent: true, color: "hsl("+getHue(data.table.rows[i][3])+", 100%, 50%)", opacity: 0.5 } );
        const featuresMesh = new THREE.Mesh( boxGeo, featuresMaterial );

        var pos = geo2World([data.table.rows[i][1], data.table.rows[i][0]]);

        

        featuresMesh.position.y = -data.table.rows[i][2];
        featuresMesh.position.x = pos[1];
        featuresMesh.position.z = pos[0];

        featuresScene.add(featuresMesh);

    }

}

function getHue(nowTemp) {
  // following hsl wheel counterclockwise from 0
  // to go clockwise, make maxHsl and minHsl negative 
  // nowTemp = 70;
  var maxHsl = 380; // maxHsl maps to max temp (here: 20deg past 360)
  var minHsl = 170; //  minhsl maps to min temp counter clockwise
  var rngHsl = maxHsl - minHsl; // = 210

  var maxTemp = 40;
  var minTemp = 10;
  var rngTemp = maxTemp - minTemp; // 125
  var degCnt = maxTemp - nowTemp; // 0
  var hslsDeg = rngHsl / rngTemp;  //210 / 125 = 1.68 Hsl-degs to Temp-degs
  var returnHue = (360 - ((degCnt * hslsDeg) - (maxHsl - 360))); 
  return returnHue;  
}

function hslToRgb(h, s, l){
    var r, g, b;

    if(s == 0){
        r = g = b = l; // achromatic
    }else{
        var hue2rgb = function hue2rgb(p, q, t){
            if(t < 0) t += 1;
            if(t > 1) t -= 1;
            if(t < 1/6) return p + (q - p) * 6 * t;
            if(t < 1/2) return q;
            if(t < 2/3) return p + (q - p) * (2/3 - t) * 6;
            return p;
        }

        var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        var p = 2 * l - q;
        r = hue2rgb(p, q, h + 1/3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1/3);
    }

    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function convertRange( value, r1, r2 ) { 
    return ( value - r1[ 0 ] ) * ( r2[ 1 ] - r2[ 0 ] ) / ( r1[ 1 ] - r1[ 0 ] ) + r2[ 0 ];
}

function geo2World(latLong){

//console.log(latLong);

var result = []; // var boundsPerZoomLevel = [[-35.99947917, 49.33272899, 89.99947917, 4.66733101]];



//result[0] = convertRange( latLong[0], [ 89.99947917, 4.66733101 ], [ -1024, 1024 ] );imgSlotsSize
result[0] = convertRange( latLong[0], latRange, [ -1023, 1024 ]);
//result[1] = convertRange( latLong[1], [ -35.99947917, 49.33272899 ], [ -1024, 1024 ] );
result[1] = convertRange( latLong[1], longRange, [ -1023, 1024 ]);
return result;
}

</script>

<iframe id="target" width="0" height="0" style="display:none"></iframe>

<script>


var vs, fs;

function setWireframe()
{
	depth_material.wireframe = !depth_material.wireframe;
}

// This is a basic asyncronous shader loader for THREE.js.
function ShaderLoader(vertex_url, fragment_url, onLoad, onProgress, onError) {
    var vertex_loader = new THREE.FileLoader(THREE.DefaultLoadingManager);
    vertex_loader.setResponseType('text');
    vertex_loader.load(vertex_url, function (vertex_text) {
        var fragment_loader = new THREE.FileLoader(THREE.DefaultLoadingManager);
        fragment_loader.setResponseType('text');
        fragment_loader.load(fragment_url, function (fragment_text) {
            onLoad(vertex_text, fragment_text);
        });
    }, onProgress, onError);
}

ShaderLoader('shaders/vertexV2.vert', 'shaders/fragmentV2.frag', function (vertex, fragment) {

    vs = vertex;
    fs = fragment;
    //init();

});

ShaderLoader('shaders/depth.vert', 'shaders/depth.frag', function (vertex, fragment) {

dvs = vertex;
dfs = fragment;
//init();

});


/*
			if ( ! Detector.webgl ) {

				Detector.addGetWebGLMessage();
				document.getElementById( 'container' ).innerHTML = "";

			}
*/


var reader = new FileReader();
			
var container, stats;

var camera, controls, scene, renderer;

var mesh, previewMesh, infoMesh, vertices, tex, geometry, previewGeometry, infoGeometry, depth_material, previewMaterial, infoMaterial, uniforms, previewTexture, normalBatch, depthBufferMaterial, renderTarget, pixel, featuresScene, depth_gradientTexture;

var depth_gradient_canvas;
var ratio = -100000;

var rotVal = 0.001;


var helper;

var raycaster, mouse;

raycaster = new THREE.Raycaster();

mouse = new THREE.Vector2();

var worldWidth = gridRes, worldDepth = gridRes, worldHalfWidth = worldWidth / 2, worldHalfDepth = worldDepth / 2;

var clock = new THREE.Clock();

var initSceneFinishedFlag = false;

function initsceneFinished()
{
    initSceneFinishedFlag = true;
}
			

function initScene(callback) {

    pixel = new Uint8Array(4);
    
    container = document.getElementById( 'container' );

    camera = new THREE.PerspectiveCamera( 60, window.innerWidth / window.innerHeight, 1, 20000 );


    scene = new THREE.Scene();
    featuresScene = new THREE.Scene();




    

    featuresScene.scale.set(1, 0.1, 1);

    pointLightFeatures = new THREE.PointLight( 0xffffff, 1, 0,2 );
    pointLightFeatures.color.setHSL( 0.05, 1, 0.95 );
    pointLightFeatures.position.set( 0, 20000, 0);

    //featuresScene.add(pointLightFeatures);
    
    previewGeometry = new THREE.PlaneBufferGeometry( 2048, 2048, 1, 1);
    previewGeometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

    infoGeometry = new THREE.PlaneBufferGeometry( 2048, 2048, 1, 1);
    infoGeometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

    geometry = new THREE.PlaneBufferGeometry( 2048, 2048, worldWidth - 1, worldDepth - 1 );
    geometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );
/*
    geometry = new THREE.SphereBufferGeometry(1024, worldWidth - 1, worldDepth - 1, 0, 1.7, 0, 1.5);
    geometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );
*/
    // constructor: radius, widthSegments, heightSegments, phiStart, phiLength, thetaStart, thetaLength
    //var sphereGeo = new THREE.SphereBufferGeometry( 4, 3, 2 ); //r72

    normalBatch = new THREE.PlaneBufferGeometry( 1024, TranslationStep*2, worldWidth - 1, TranslationStep*2);
    normalBatch.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

    vertices = geometry.attributes.position.array;

    generateHeight();
    generateBatchHeight(TranslationStep);

    //geometry.computeFaceNormals();
    geometry.computeVertexNormals();

    //console.log(geometry.attributes.normal.array);

    //generateNormals(geometry);
    //normalBatch.computeVertexNormals();
  
    camera.position.y = 512;
    camera.position.x = 0;
    camera.position.z = 512;
    //camera.useQuaternion = true;

    pointLight = new THREE.PointLight( 0xffffff, 50.5, 0,2 );
    pointLight.color.setHSL( 0.05, 1, 0.95 );
    pointLight.position.set( 0, 20000, 0);


    var canvas = document.getElementById('myCanvas');
    var gl = canvas.getContext('webgl');
    var floatTextures = gl.getParameter( gl.MAX_VERTEX_UNIFORM_VECTORS );

    depth_gradient_canvas = createGradientController(seafloorParameters, depth_gradient_values, 512, 'Depth gradient', 'depth');

    depth_gradient_canvas.id = "depth_gradient_canvas";

    depth_gradientTexture = new THREE.Texture( depth_gradient_canvas );
    depth_gradientTexture.needsUpdate = true;


   // if (!floatTextures) {
        //alert(floatTextures);
    //    return;
  //  }

    //console.log(geometry);
/*
    var indicesData = geometry.index.array;

    var verticesData = geometry.attributes.position.array;

    //console.log(geometry.attributes.position);

    

    positionsTexture = new THREE.DataTexture(verticesData, verticesData.length / 3, 1, THREE.RGBFormat, THREE.FloatType);
    indicesTexture = new THREE.DataTexture(indicesData, indicesData.length / 3, 1, THREE.RGBFormat, THREE.FloatType);
*/
    //console.log(indicesTexture);




    var data = new Float32Array(imgSlotsSize[gridResLevel][0]*imgSlotsSize[gridResLevel][0]*4);

var cnt = 0;
for (var i = 0; i < data.length; i+=4) {
    data[i] = zoneBuffer[cnt]/ 1000000; 
    data[(i+1)] = zoneBuffer[cnt] / 1000000;
    data[(i+2)] = zoneBuffer[cnt] / 1000000;
    data[(i+3)] = 0.9;
    cnt++;

}

previewTexture = new THREE.DataTexture(data, imgSlotsSize[gridResLevel][0], imgSlotsSize[gridResLevel][0], THREE.RGBAFormat, THREE.FloatType);

previewTexture.flipX = true;
previewTexture.flipY = true;
previewTexture.needsUpdate = true;

previewMaterial = new THREE.MeshBasicMaterial({
transparent: true,
map: previewTexture
});
previewMaterial.needsUpdate = true;


//console.log(mapHeight);
  //  console.log(previewTexture);
   
    uniforms = {
/*
        fIndices: {value : indicesTexture},
        fPositions: {value : positionsTexture},*/
        alphaMap: { type : "t",  value : depth_gradientTexture, needsUpdate : true},
        ambientLightColor: { type : "fv",  value : [0, 0, 0],  needsUpdate : false},
        bumpMap: { type : "t",  value : null},
        bumpScale: { type : "f",  value : 200},
        diffuse: { type : "c",  value : new THREE.Color( 1.0, 1.0, 1.0 )},
        directionalLightColor: { type : "fv",  value : [],  needsUpdate : false},
        directionalLightDirection: { type : "fv",  value : [],  needsUpdate : false},
        displacementMap: { type : "t",  value : tex},
        emissive: { type : "c",  value : new THREE.Color( 0.0, 0.0, 0.0 )},
        envMap: { type : "t",  value : null},
        flipEnvMap: { type : "f",  value : -1},
        fogColor: { type : "c",  value : new THREE.Color( 1.0, 1.0, 1.0 )},
        fogDensity: { type : "f",  value : 0.00025},
        fogFar: { type : "f",  value : 2000},
        fogNear: { type : "f",  value : 1},
        hemisphereLightDirection: { type : "fv",  value : [],  needsUpdate : false},
        hemisphereLightGroundColor: { type : "fv",  value : [],  needsUpdate : false},
        hemisphereLightSkyColor: { type : "fv",  value : [],  needsUpdate : false},
        lightMap: { type : "t",  value : null},
        map: { type : "t",  value : null},
        morphTargetInfluences: { type : "f",  value : 0},
        normalMap: { type : "t",  value : null},
        normalScale: { type : "v2",  value : new THREE.Vector2( 1.0, 1.0)},
        offsetRepeat: { type : "v4",  value : new THREE.Vector4( 0.0, 0.0, 1.0, 1.0 )},
        opacity: { type : "f",  value : 0.1},
        pointLightColor: { type : "fv",  value : [2.5, 2.3249999999999997, 2.25],  needsUpdate : true},
        pointLightDecay: { type : "fv1",  value : [2],  needsUpdate : true},
        pointLightDistance: { type : "fv1",  value : [20000],  needsUpdate : true},
        pointLightPosition: { type : "fv",  value : [0,10000,0],  needsUpdate : true},
        reflectivity: { type : "f",  value : 1},
        refractionRatio: { type : "f",  value : 0.98},
        shadowBias: { type : "fv1",  value : []},
        shadowDarkness: { type : "fv1",  value : []},
        shadowMap: { type : "tv",  value : []},
        shadowMapSize: { type : "v2v",  value : []},
        shadowMatrix: { type : "m4v",  value : []},
        shininess: { type : "f",  value : 3},
        specular: { type : "c",  value : new THREE.Color( 1.0, 1.0, 1.0 )},
        specularMap: { type : "t",  value : null},
        spotLightAngleCos: { type : "fv1",  value : [],  needsUpdate : false},
        spotLightColor: { type : "fv",  value : [],  needsUpdate : false},
        spotLightDecay: { type : "fv1",  value : [],  needsUpdate : false},
        spotLightDirection: { type : "fv",  value : [],  needsUpdate : false},
        spotLightDistance: { type : "fv1",  value : [],  needsUpdate : false},
        spotLightExponent: { type : "fv1",  value : [],  needsUpdate : false},
        spotLightPosition: { type : "fv",  value : [],  needsUpdate : false},
        wrapRGB: { type : "v3",  value : new THREE.Vector3( 1.0, 1.0, 1.0 )},
        gradientValues: { type : "fv",  value : baseColors,  needsUpdate : true},
        gradientNumColors: { type : "i",  value : numColors,  needsUpdate : true},
        gradientBaseRatios: { type : "fv",  value : baseRatios,  needsUpdate : true},
        gradientTexture: { type : "t",  value : depth_gradientTexture,  needsUpdate : true},
        clippingPlanes: { type: "v4v", value: []}

        
    }; //uniforms

    renderer = new THREE.WebGLRenderer();
    renderer.setClearColor( 0x000055 );
    renderer.setPixelRatio( window.devicePixelRatio );
    renderer.setSize( window.innerWidth, window.innerHeight );

    renderer.localClippingEnabled = true;



    depthBufferMaterial = new THREE.ShaderMaterial({
        vertexShader: dvs,
        fragmentShader: dfs,
        uniforms: {
            far: {
                value: camera.far
            }
        }
    });


    depth_material = new THREE.ShaderMaterial( {

        uniforms: uniforms,
        vertexShader: vs,
        fragmentShader: fs

    } );


    //depthMaterial = new THREE.MeshDepthMaterial();

    var clippingPlanes = [
    new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0.5), // X-Min
    new THREE.Plane(new THREE.Vector3(1, 0, 0), 0.5),  // X-Max
    new THREE.Plane(new THREE.Vector3(0, -1, 0), 0.5), // Y-Min
    new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.5),  // Y-Max
    new THREE.Plane(new THREE.Vector3(0, 0, -1), 0.5), // Z-Min
    new THREE.Plane(new THREE.Vector3(0, 0, 1), 0.5)  // Z-Max
];

// Set the clipping planes in the material
depth_material.uniforms.clippingPlanes.value = clippingPlanes;

    depth_material.needsUpdate = true;


    infoMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    color: 0xFF0000,
    opacity: 0.0
    });

    infoMesh = new THREE.Mesh( infoGeometry, infoMaterial );

    previewMesh = new THREE.Mesh( previewGeometry, previewMaterial );
    mesh = new THREE.Mesh( geometry, depth_material );

    infoMesh.position.y = Elevation.object.Elevation*2;//-Elevation.object.Elevation*20;
    //scene.add( infoMesh );

    previewMesh.position.y = 500;//-Elevation.object.Elevation*20;
    //scene.add( previewMesh );

    mesh.position.y = 0;//-Elevation.object.Elevation*20;


    scene.background = new THREE.Color(0x000000);



    //scene.add( mesh );
/*
    const mesh_line_points = [];
    for (let j = 0; j < Math.PI; j += (2 * Math.PI) / 100) {
        mesh_line_points.push(Math.cos(j), Math.sin(j), 0);
    }

    const mesh_line_geometry = new THREE.BufferGeometry().setFromPoints(mesh_line_points);
    const mesh_line_line = new MeshLine();
    mesh_line_line.setGeometry(mesh_line_geometry);

    // p is a decimal percentage of the number of points
    // ie. point 200 of 250 points, p = 0.8
    mesh_line_line.setPoints(geometry, p => 2); // makes width 2 * lineWidth
    mesh_line_line.setPoints(geometry, p => 1 - p); // makes width taper
    mesh_line_line.setPoints(geometry, p => 2 + Math.sin(50 * p)); // makes width sinusoidal

    const mesh_line_material = new MeshLineMaterial({color:"#ff0000"});

    const mesh_line = new THREE.Mesh(mesh_line_line, mesh_line_material);
    scene.add(mesh_line);
*/
    //scene.add( mesh );

    //console.log("mesh from scene :");
    //console.log(mesh);

    //mesh.visible = false;

    
    


    container.innerHTML = "";

    container.appendChild( renderer.domElement );
    
    controls = new THREE.OrbitControls( camera, renderer.domElement );
    
    controls.noPan = true;
    
    //console.log('here');
                    
    controls.movementSpeed = 200;
    controls.lookSpeed = 0.03;
    controls.target = new THREE.Vector3(0.0,0.0,0.0);

    container.addEventListener( 'mousemove', onMouseMove, false);

    stats = new Stats();
    stats.domElement.style.position = 'absolute';
    stats.domElement.style.top = '50px';
    stats.domElement.style.left = '50px';
    container.appendChild( stats.domElement );


    window.addEventListener( 'resize', onWindowResize, false );

    renderTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight);

    updateMesh();
    //showGrid();

    

    animate();

    //generateCatarinaObjects();


     loadDefaultWorkspace();

     //const canvasContainer = document.getElementById('canvas-container');
//canvasContainer.appendChild(renderer.domElement);

//const canvasContainer2 = document.getElementById('canvas-container2');
//canvasContainer2.appendChild(renderer.domElement);


}


// You can add event listeners to elements within the overlay
function doSomething() {
    alert('Button clicked!');
}


function generateNormals(geo){

    //console.log(geo.attributes.normal.array);

    var indices = geo.index.array;
    var normals = geo.attributes.normal.array;
    var positions = geo.attributes.position.array;

    for( var i=0; i < normals.length; i++ ) normals[i] = 0;

    //console.log(normals);
    
    for(var i = 0; i < indices.length; i+=3){

        var ia = indices[i];
        var ib = indices[i+1];
        var ic = indices[i+2];

        var iaPosX = positions[ia*3];
        var iaPosY = positions[(ia*3)+1];
        var iaPosZ = positions[(ia*3)+2];

        var ibPosX = positions[ib*3];
        var ibPosY = positions[(ib*3)+1];
        var ibPosZ = positions[(ib*3)+2];

        var icPosX = positions[ic*3];
        var icPosY = positions[(ic*3)+1];
        var icPosZ = positions[(ic*3)+2];

        var e1X = iaPosX - ibPosX;
        var e1Y = iaPosY - ibPosY;
        var e1Z = iaPosZ - ibPosZ;

        var e2X = icPosX - ibPosX;
        var e2Y = icPosY - ibPosY;
        var e2Z = icPosZ - ibPosZ;

        var nx = e1Y * e2Z - e1Z * e2Y; 
        var ny = e1Z * e2X - e1X * e2Z; 
        var nz = e1X * e2Y - e1Y * e2X;

        var len = Math.sqrt((nx**2)+(ny**2)+(nz**2));

        normals[ia*3] = Math.abs(nx / len);
        normals[(ia*3)+1] = Math.abs(ny / len);
        normals[(ia*3)+2] = Math.abs(nz / len);

        normals[ib*3] = Math.abs(nx / len);
        normals[(ib*3)+1] = Math.abs(ny / len);
        normals[(ib*3)+2] = Math.abs(nz / len);

        normals[ic*3] = Math.abs(nx / len);
        normals[(ic*3)+1] = Math.abs(ny / len);
        normals[(ic*3)+2] = Math.abs(nz / len);

    }

    geometry.attributes.normal.array = normals;

    //geometry.getAttribute('normal').array.set(normals, 0);

    geometry.attributes.normal.needsUpdate = true;

    //console.log(normals);
    //console.log(geometry.attributes.normal.array);

}

function onWindowResize() {

    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();

    renderer.setSize( window.innerWidth, window.innerHeight );

    //controls.handleResize();

}


function generateHeight() {

    var cnt = 0
    for ( var y = 0; y < gridRes; y++ )
        for ( var x = 0; x < gridRes; x++ ){

            var dpth = zoneBuffer[cnt] / ratio;
            vertices[ (((y * gridRes) + x) * 3) + 1 ] = dpth;
            //if(cnt==1025)vertices[ (((y * gridRes) + x) * 3) + 1 ] = vertices[ (((y * gridRes) + x) * 3) + 1 ] * 100;
            cnt++;

            if(dpth < maxDepth)
            {
                maxDepth = dpth;
            }

            
        }

}


/*
function generateHeight() {

    var cnt = 0
    for ( var y = 0; y < gridRes; y++ )
        for ( var x = 0; x < gridRes; x++ ){

            
            var value = (zoneBuffer[cnt] + zoneBuffer[cnt+1] + zoneBuffer[cnt+gridRes] + zoneBuffer[cnt+gridRes+1]) / 4;

            value = value / ratio;


            vertices[ (((y * gridRes) + x) * 3) + 1 ] = value;
            //if(cnt==1025)vertices[ (((y * gridRes) + x) * 3) + 1 ] = vertices[ (((y * gridRes) + x) * 3) + 1 ] * 100;
            cnt++;

            //console.log(zoneBuffer[cnt] / ratio);
        }


    //generateNormals(geometry);

    //console.log(geometry.attributes.position.array);

    //console.log(vertices);

}
*/


function animate() {

    //kd.tick();
    //setTimeout("requestAnimationFrame( animate )",8);
    
    requestAnimationFrame( animate );
    render();
    stats.update();
}


			
var intersects = [];

var mouseDown = false;
document.body.onmousedown = function() { 
    mouseDown = true;
}
document.body.onmouseup = function() {
    mouseDown = false;
}

var mouseScroll = false;
document.body.onmousewheel = function() { 
    mouseScroll = true;
	
	setTimeout("mouseScroll = false;",1000);
}

			
document.body.addEventListener('mousedown', fn, true);

function fn()
{
	rotVal = 0;
	setTimeout("rotVal = 0.001;",120000);
}

function updateMesh()
{
    


    featuresScene.scale.y = Elevation.object.Elevation/1000;
    featuresScene.position.y = -Elevation.object.Elevation/1000;


    scene.traverse(function (object) {
    if (object instanceof THREE.Mesh) {
    // This 'object' is a mesh in the scene
    // You can perform operations on the mesh here
    object.scale.y = Elevation.object.Elevation;
	object.position.y = -Elevation.object.Elevation/1000;
  }
});


/*

function updateMesh()
{
    featuresScene.scale.y = Elevation.object.Elevation/1000;
    featuresScene.position.y = -Elevation.object.Elevation/1000;

	mesh.scale.y = Elevation.object.Elevation;
	mesh.position.y = -Elevation.object.Elevation/1000;
    
    infoMesh.position.y = Elevation.object.Elevation * 2;

   
	
	//console.log(mesh.geometry.attributes.position.array);
}

*/

	

    infoMesh.position.y = Elevation.object.Elevation * 2;

   
	
	//console.log(mesh.geometry.attributes.position.array);
}


var depth = "";		
var follower = document.getElementById("follower");


function render() {
    
    //mesh.rotation.y += rotVal;

    
    /*mesh.geometry.computeFaceNormals();
    mesh.geometry.computeVertexNormals();*/

    
 /*   let pixel = new Uint8Array(4);

    scene.overrideMaterial = depthMaterial;
                
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(renderTarget, mouse.x, window.innerHeight - mouse.y, 1, 1, pixel);
*/

    //renderTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight);

    scene.overrideMaterial = depthBufferMaterial;
    renderer.setRenderTarget(renderTarget);
    renderer.render( scene, camera );
    renderer.readRenderTargetPixels(renderTarget, mouse.x, mouse.y, 1, 1, pixel);
    //console.log(pixel);
    
    renderer.clear();
    renderer.setRenderTarget( null );

    scene.overrideMaterial = depth_material;

    controls.update( clock.getDelta() );
    renderer.render( scene, camera );

    renderer.autoClear = false;

    renderer.render( featuresScene, camera );






}

var worldInter;			
			function onMouseMove(event) {

                
                var cameraDepth;

                if (pixel[2] !== 0 || pixel[1] !== 0 || pixel[0] !== 0) {
                    let hex = (pixel[0] * 65535 + pixel[1] * 255 + pixel[2]) / 0xffffff;

                    if (pixel[3] === 0) {
                        hex = -hex;
                    }

                    cameraDepth = -hex * camera.far; // The camera coordinate system point mouse cursor depth (note: the depth camera coordinate system is a negative value)
                }

                let nearPosition = new THREE.Vector3(); //  Mouse screen position coordinates in the camera coordinate system near at the
                let farPosition = new THREE.Vector3(); //  Mouse screen position coordinates in the camera coordinate system at the far
                worldInter = new THREE.Vector3(); //  By interpolation world coordinates

                //  Device coordinates
                const deviceX = event.clientX / window.innerWidth * 2 - 1;
                const deviceY = - event.clientY / window.innerHeight * 2 + 1;

                //  near-point
                nearPosition.set(deviceX, deviceY, 1); //  Screen coordinates: (0, 0, 1)
                nearPosition.applyMatrix4(camera.projectionMatrixInverse); //  The camera coordinates: (0, 0, -far)

                //  Further
                farPosition.set(deviceX, deviceY, -1); //  Screen coordinates: (0, 0, -1)
                farPosition.applyMatrix4(camera.projectionMatrixInverse); //  The camera coordinates: (0, 0, -near)

                //  Space in the camera, depending on the depth, in proportion to the calculated camera space x and y values.
                const t = (cameraDepth - nearPosition.z) / (farPosition.z - nearPosition.z);

                //  The intersection of the coordinates from the camera space, converted into the world coordinate system coordinates.
                worldInter.set(
                    nearPosition.x + (farPosition.x - nearPosition.x) * t,
                    nearPosition.y + (farPosition.y - nearPosition.y) * t,
                    cameraDepth
                );
                worldInter.applyMatrix4(camera.matrixWorld);
                

                //console.log(worldInter);

                
                

				rotVal = 0;


				event.preventDefault();


				 if(!mouseDown && !mouseScroll){
					 
					 	follower.style.display = "block";
						follower.style.left = event.clientX+ 15 + "px";
						follower.style.top = event.clientY - 15 + "px";

                        
						
						/*mouse.x = event.clientX / window.innerWidth * 2 - 1;
						mouse.y = - event.clientY / window.innerHeight * 2 + 1;*/

                        mouse.x = event.clientX;
						mouse.y = window.innerHeight - event.clientY;
	
                        
                        updateFollower();
								
						
					}
					
					else
						follower.style.display = "none";
	


			}






var bngprojection = "+proj=ortho +lat_0=40 +lon_0=13.5 +x_0=0 +y_0=0 +no_defs";

function world2Geo(latLong){

/*
    
   var currentAbsLong = LongLat[0] + 1024;
   var currentAbsLat = LongLat[1] + 1024;



   var lat = 65.3 - ((currentAbsLat * 58.02) / (2048)) - ((currentAbsLat**5)/2048**5) * 12;
   var long = ((currentAbsLong * 58.02) / 2048) - 16.25;


*/

//latLong[0] = -latLong[0] * 2048;

//latLong[1] = (latLong[1] - 1566.5) * 2048;

//console.log(latLong);
//console.log(latLong);
    //var result = proj4(bngprojection).inverse(latLong);

    var result = [];

    result[0] = convertRange( latLong[0], [ -1024, 1024 ], [ 65.9, 7.18 - (((latLong[0]+1024)/2048)*3) ] );
    result[1] = convertRange( latLong[1], [ -1024, 1024 ], [ -16.25, 41.77 ] );
    

    /*
    result[0] = result[0];
    result[1] = result[1];
    */

    //console.log(result);

    return result;
}





 Number.prototype.round = function(places) {
  return +(Math.round(this + "e+" + places)  + "e-" + places);
}

function getDepthFromWorld(latlong)
{
    var index_XZ = geo2world(latlong);

    var depthIndex = Math.trunc(index_XZ[1] + (index_XZ[0] * imgSlotsSize[gridResLevel][0]));

    return zoneBuffer[depthIndex] / 100;

}

function updateFollower()
{
    // See if the ray from the camera into the world hits one of our meshes
    raycaster.setFromCamera( mouse, camera );
    intersects = raycaster.intersectObject( infoMesh );

    // Toggle rotation bool for meshes that we clicked

    var info = ""; 

    //depthIndex = Math.trunc(((Math.trunc(worldInter.x) + 1024) * (Math.trunc(worldInter.z) + 1024)) / 2);

    var index_X = Math.trunc(((worldInter.x + 1024) / 2) * (imgSlotsSize[gridResLevel][0] / 1024));
    var index_Z = Math.trunc(((worldInter.z + 1024) / 2) * (imgSlotsSize[gridResLevel][0] / 1024));

    var depthIndex = Math.trunc(index_X + (index_Z * imgSlotsSize[gridResLevel][0]));

    //var boundsPerZoomLevel = [[-35.99947917, 49.33272899, 89.99947917, 4.66733101]];

    //var distBoundsLong = Math.abs(boundsPerZoomLevel[0][0]) + Math.abs(boundsPerZoomLevel[0][1]);
    //var distBoundsLat = Math.abs(boundsPerZoomLevel[0][2]) - Math.abs(boundsPerZoomLevel[0][3]);

    //var distBoundsLong = Math.abs(boundsPerZoomLevel[0][0]) + Math.abs(initialPosition[0] * LongTileStepMinZoomLevelInDegree[zoomLevel]);
    //var distBoundsLat = Math.abs(boundsPerZoomLevel[0][2]) - Math.abs(initialPosition[1] * LatTileStepMinZoomLevelInDegree[zoomLevel]);

    var distBoundsLong = LongTileStepMinZoomLevelInDegree[zoomLevel]*imgSlotsSize[gridResLevel][1];
    var distBoundsLat = LatTileStepMinZoomLevelInDegree[zoomLevel]*imgSlotsSize[gridResLevel][1];

    //console.log("distBoundsLong : "+distBoundsLong);
    //console.log("distBoundsLat : "+distBoundsLat);

    var LongCoord = ((index_X * distBoundsLong) / imgSlotsSize[gridResLevel][0]) + boundsPerZoomLevel[0][0] + (initialPosition[0] * LongTileStepMinZoomLevelInDegree[zoomLevel]);

    var LatCoord = boundsPerZoomLevel[0][2] - ((index_Z * distBoundsLat) / imgSlotsSize[gridResLevel][0]) - (initialPosition[1] * LatTileStepMinZoomLevelInDegree[zoomLevel]);

    //var LongCoord = ((index_X * distBoundsLong) / imgSlotsSize[gridResLevel][0]) - Math.abs(initialPosition[0] * LongTileStepMinZoomLevelInDegree[zoomLevel]);

    //var LatCoord = distBoundsLat - ((index_Z * distBoundsLat) / imgSlotsSize[gridResLevel][0]) + Math.abs(initialPosition[1] * LatTileStepMinZoomLevelInDegree[zoomLevel]);

    //var LongCoord = ((index_X * distBoundsLong) / imgSlotsSize[gridResLevel][0]) - Math.abs(boundsPerZoomLevel[0][0]);

    //var LatCoord = distBoundsLat - ((index_Z * distBoundsLat) / imgSlotsSize[gridResLevel][0]) + Math.abs(boundsPerZoomLevel[0][3]);


    info +="Long = "+LongCoord.round(10);
    info +="<br />Lat = "+LatCoord.round(10);
    info +="<br />Depth = -"+(zoneBuffer[depthIndex] / 100)+"m";
    //info +="<br />Index = "+depthIndex;
    follower.innerHTML = info;
    //console.log(info);
            //do some stuff
}    

var queryResponse = [];

<?php

/*
$mysqli = new mysqli("localhost","root","","catarina_db");

// Check connection
if ($mysqli -> connect_errno) {
  echo "Failed to connect to MySQL: " . $mysqli -> connect_error;
  exit();
}

$query = rawurldecode("SELECT * FROM `compounds`");


if ($result = $mysqli->query($query)) {

    while ($row = $result->fetch_assoc()) {

        echo "queryResponse.push(['".$row['ID']."', '".$row['COMPOUND']."', '".$row['SOURCE']."', '".$row['SOURCE TYPE']."', '".$row['ZONE']."', '".$row['MED_SUBREGION']."', '".$row['SUBREGION_ID']."', '".$row['LAT_START']."', '".$row['LON_START']."', '".$row['LAT_END']."', '".$row['LON_END']."', '".$row['DEPTH_START']."', '".$row['DEPTH_END']."', '".$row['CRUISE']."', '".$row['STATION_ID']."', '".$row['SAMPLING_GEAR']."', '".$row['SAMPLING_METHOD']."', '".$row['NUMBER_OF_SAMPLES']."', '".$row['REFERENCE']."', '".$row['COMMENT']."']);";    

    }
    $result->free();
}
*/
?>

//console.log(queryResponse);

$(function() {

    //setTimeout("generateCatarinaObjects();",3000);
});


function createParameterGrid(gridID, gridResolution, gridType){

    scene.remove( mesh );

    geometry = new THREE.PlaneBufferGeometry( 2048, 2048, gridRes - 1, gridRes - 1 );
    geometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

    normalBatch = new THREE.PlaneBufferGeometry( 1024, TranslationStep * 2, gridRes - 1, TranslationStep * 2);
    normalBatch.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

    vertices = geometry.attributes.position.array;

    //console.log(vertices);

    generateHeight();
    //generateBatchHeight(TranslationStep);

    //geometry.computeFaceNormals();
    geometry.computeVertexNormals();

    normalBatch.computeVertexNormals();

    mesh = new THREE.Mesh( geometry, material );

    scene.add( mesh );

    updateMesh();  

}

var CatarinaObjects = [];

function generateCatarinaObjects(){

    for(var i = 0; i < queryResponse.length; i++){

        if(queryResponse[i][7] != "" && queryResponse[i][8] != ""){

            // draw sprite

            if(queryResponse[i][9] != "" && queryResponse[i][10] != ""){

                //line

                if(queryResponse[i][11] != "" && queryResponse[i][12] != ""){

                //volume

                }

            }

            else{
                const map = new THREE.TextureLoader().load( 'img/pdf.png' );
                const spriteMaterial = new THREE.SpriteMaterial( { map: map } );

                const sprite = new THREE.Sprite( spriteMaterial );

                var coords = geo2World([queryResponse[i][7],queryResponse[i][8]]);

                //console.log(coords);

                sprite.position.x = coords[1];

                sprite.position.y = 60;

                sprite.position.z = coords[0];

                sprite.scale.set(70,70, 1);

                CatarinaObjects.push(sprite);

                //scene.add( sprite );
            }

            

            //alert(queryResponse[i][7]+" : "+queryResponse[i][8]);

        }
    }

}

function showCatarinaObjects(){

    for(var i = 0; i < CatarinaObjects.length; i++){

        scene.add( CatarinaObjects[i] );

    }

}

function hideCatarinaObjects(){

    for(var i = 0; i < CatarinaObjects.length; i++){

    scene.remove( CatarinaObjects[i] );

    }

}



		</script>

	</body>
</html>
