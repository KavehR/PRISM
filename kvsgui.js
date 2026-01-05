// Kvsgui
var currentObject, currentParameter;
var allSceneObjects = [];
//  JQUERY UI Theme : https://jqueryui.com/themeroller/#!zThemeParams=5d00008000ec05000000000000003d8888d844329a8dfe02723de3e5701fa198449035fc0613ff729a37dd818cf92b1f6938fefa90282d04ae2cd83e06bf0c861262b13da710abfe407026032aa890032f2d8f9180b38879d8ad2c3565ecd80359d2c489cba57116b75e5469127404bf5a324ea9b9d9d5141649fcf7f5f3ee0c995da016de1932269aaaf2e0521017536a5720c0a05087005e5ca7e26f79ada75586a01aa6f8509ec3940a81f18a6abe3081d2746f9eabd277f25aa0bd7cc75b69d161b6395377810b6f49a2906db9bb22b48e4d02362a27440de9652221249de4b1d043576c3f8888cb3f22c0f67a0c11cfbc103f66e25346bcb01f9c4442bb7d79da91976eda36486a28965ad12c4cf2f20932e75ac4eeba36f5b9bb3aa1640e4b493d842343de917c2129c8c60da1ba4b9121bb41475646a88101bb5da5dc9e1e0765c7aebb83b442042a13c7e47bcd33232ae784d85f7b331ab9c4bd1a5e5cfa32bd53add2ab4ccb2e5d030538f61372a4a5c92e6ca6cd1ed132bea2f22133e4b5766896298ac2e18e44dceff460a9604d9fc4ec5b31514512eec633dc8285f7e896efaa2ad61dbef2ca57a3d4a029eb52ec674ba8762a8c372387f4376d743a93bf03ffeccadf67
THREE.BufferGeometryUtils = {

  /**
     * @param  {Array<THREE.BufferGeometry>} geometries
     * @return {THREE.BufferGeometry}
     */
    mergeBufferGeometries: function ( geometries, useGroups ) {
  
      var isIndexed = geometries[ 0 ].index !== null;
  
      var attributesUsed = new Set( Object.keys( geometries[ 0 ].attributes ) );
      var morphAttributesUsed = new Set( Object.keys( geometries[ 0 ].morphAttributes ) );
  
      var attributes = {};
      var morphAttributes = {};
  
      var mergedGeometry = new THREE.BufferGeometry();
  
      var offset = 0;
  
      for ( var i = 0; i < geometries.length; ++ i ) {
  
        var geometry = geometries[ i ];
  
        // ensure that all geometries are indexed, or none
  
        if ( isIndexed !== ( geometry.index !== null ) ) return null;
  
        // gather attributes, exit early if they're different
  
        for ( var name in geometry.attributes ) {
  
          if ( !attributesUsed.has( name ) ) return null;
  
          if ( attributes[ name ] === undefined ) attributes[ name ] = [];
  
          attributes[ name ].push( geometry.attributes[ name ] );
  
        }
  
        // gather morph attributes, exit early if they're different
  
        for ( var name in geometry.morphAttributes ) {
  
          if ( !morphAttributesUsed.has( name ) ) return null;
  
          if ( morphAttributes[ name ] === undefined ) morphAttributes[ name ] = [];
  
          morphAttributes[ name ].push( geometry.morphAttributes[ name ] );
  
        }
  
        // gather .userData
  
        mergedGeometry.userData.mergedUserData = mergedGeometry.userData.mergedUserData || [];
        mergedGeometry.userData.mergedUserData.push( geometry.userData );
  
        if ( useGroups ) {
  
          var count;
  
          if ( isIndexed ) {
  
            count = geometry.index.count;
  
          } else if ( geometry.attributes.position !== undefined ) {
  
            count = geometry.attributes.position.count;
  
          } else {
  
            return null;
  
          }
  
          mergedGeometry.addGroup( offset, count, i );
  
          offset += count;
  
        }
  
      }
  
      // merge indices
  
      if ( isIndexed ) {
  
        var indexOffset = 0;
        var mergedIndex = [];
  
        for ( var i = 0; i < geometries.length; ++ i ) {
  
          var index = geometries[ i ].index;
  
          if ( indexOffset > 0 ) {
  
            for ( var j = 0; j < index.count; ++ j ) {
  
              mergedIndex.push( index.getX( j ) + indexOffset );
  
            }
  
          }
  
          indexOffset += geometries[ i ].attributes.position.count;
  
        }
  
        mergedGeometry.setIndex( mergedIndex );
  
      }
  
      // merge attributes
  
      for ( var name in attributes ) {
  
        var mergedAttribute = this.mergeBufferAttributes( attributes[ name ] );
  
        if ( ! mergedAttribute ) return null;
  
        mergedGeometry.setAttribute( name, mergedAttribute );
  
      }
  
      // merge morph attributes
  
      for ( var name in morphAttributes ) {
  
        var numMorphTargets = morphAttributes[ name ][ 0 ].length;
  
        if ( numMorphTargets === 0 ) break;
  
        mergedGeometry.morphAttributes = mergedGeometry.morphAttributes || {};
        mergedGeometry.morphAttributes[ name ] = [];
  
        for ( var i = 0; i < numMorphTargets; ++ i ) {
  
          var morphAttributesToMerge = [];
  
          for ( var j = 0; j < morphAttributes[ name ].length; ++ j ) {
  
            morphAttributesToMerge.push( morphAttributes[ name ][ j ][ i ] );
  
          }
  
          var mergedMorphAttribute = this.mergeBufferAttributes( morphAttributesToMerge );
  
          if ( !mergedMorphAttribute ) return null;
  
          mergedGeometry.morphAttributes[ name ].push( mergedMorphAttribute );
  
        }
  
      }
  
      return mergedGeometry;
  
    },
  
    /**
     * @param {Array<THREE.BufferAttribute>} attributes
     * @return {THREE.BufferAttribute}
     */
    mergeBufferAttributes: function ( attributes ) {
  
      var TypedArray;
      var itemSize;
      var normalized;
      var arrayLength = 0;
  
      for ( var i = 0; i < attributes.length; ++ i ) {
  
        var attribute = attributes[ i ];
  
        if ( attribute.isInterleavedBufferAttribute ) return null;
  
        if ( TypedArray === undefined ) TypedArray = attribute.array.constructor;
        if ( TypedArray !== attribute.array.constructor ) return null;
  
        if ( itemSize === undefined ) itemSize = attribute.itemSize;
        if ( itemSize !== attribute.itemSize ) return null;
  
        if ( normalized === undefined ) normalized = attribute.normalized;
        if ( normalized !== attribute.normalized ) return null;
  
        arrayLength += attribute.array.length;
  
      }
  
      var array = new TypedArray( arrayLength );
      var offset = 0;
  
      for ( var j = 0; j < attributes.length; ++ j ) {
  
        array.set( attributes[ j ].array, offset );
  
        offset += attributes[ j ].array.length;
  
      }
  
      return new THREE.BufferAttribute( array, itemSize, normalized );
  
    }
  
  };

class kvsgui {

    constructor(id, key, name, width, height) {

        this.id = id;
        this.key = key;
        this.name = name;
        this.width = width;
        this.height = height;     
    }


    createGUI() {

        this.GUI_toggled = true;

        this.GUI_container = this.newDIV(this.id + '_container');

        //alert(this.id + '_container');

        document.body.appendChild(this.GUI_container);

        this.GUI_container.className = "mainGUI_container";

        this.GUI_container_handler = this.newDIV(this.id + '_container_handler');

        this.GUI_container_handler.innerHTML = "&dtri;" + this.name + "&dtri;";

        this.GUI_container_handler.className = "mainGUI_container_handler ui-widget-header";

        this.GUI_container.appendChild(this.GUI_container_handler);

        const delta = 6;
        let startX;
        let startY;

        const kvsgui_main = this;

        this.GUI_container_handler.addEventListener('mousedown', function (event) {
          startX = event.pageX;
          startY = event.pageY;
        });

        this.GUI_container_handler.addEventListener('mouseup', function (event) {
          const diffX = Math.abs(event.pageX - startX);
          const diffY = Math.abs(event.pageY - startY);

          if (diffX < delta && diffY < delta) {
            kvsgui_main.toggleGUI();
          }
        });

        this.GUI_folders_container = this.newDIV(this.id + '_folders_container');

        this.GUI_folders_container.className = "mainGUI_folders_container";

        this.GUI_container.appendChild(this.GUI_folders_container);


        this.GUI_new_group_button = this.newDIV(this.id + '_new_group_button');

        this.GUI_new_group_button.className = "mainGUI_new_group_button";

        this.GUI_new_group_button.innerHTML = "+ Add parameter group";

        this.GUI_new_group_button.onclick = function(){
          
          kvsgui_main.createFolder("parameter_group_" + new Date().getTime(), "New parameter group");
        
        };

        this.GUI_container.appendChild(this.GUI_new_group_button);




        this.GUI_container_close_handler = this.newDIV(this.id + '_container_close_handler');

        this.GUI_container_close_handler.innerHTML = "&utrif; close &utrif;";

        this.GUI_container_close_handler.className = "mainGUI_container_close_handler";

        this.GUI_container.appendChild(this.GUI_container_close_handler);

        this.GUI_container_close_handler.addEventListener('mousedown', function (event) {
          startX = event.pageX;
          startY = event.pageY;
        });

        this.GUI_container_close_handler.addEventListener('mouseup', function (event) {
          const diffX = Math.abs(event.pageX - startX);
          const diffY = Math.abs(event.pageY - startY);

          if (diffX < delta && diffY < delta) {
            kvsgui_main.toggleGUI();
          }
        });

    }

    destroyGUI() {
        //console.log('"Polygon" is derived from the Greek polus (many) ' + 'and gonia (angle).');
    }

    newDIV(id){
        const newDIV = document.createElement("div");
        newDIV.id = id;
        return newDIV;
    }

    newTable(id, numRows, numColumns){

      const newTable = document.createElement("table");
      newTable.id = id;
      $(newTable).css("border", "1px solid #BBF");

      for(var i = 0; i < numRows; i++){

        newTable.insertRow(-1);

      }

      $(newTable).find('tr').each(function(){
        $(this).find('td').eq(numColumns).after('<td>new cell added</td>');
      });

      return newTable;
    }


    toggleGUI(){

        if(this.GUI_toggled)
        {
            var children = this.GUI_container.children;
            for (var i = 1; i < children.length; i++) {
              children[i].style.display = 'none';
            }
            this.GUI_container.style.height = this.GUI_container_handler.offsetHeight * 2 + 'px';
            this.GUI_container_close_handler.style.display = 'none';
            this.GUI_container_handler.innerHTML = "&rtrif;" + this.name + "&rtrif;";
            this.GUI_toggled = false;

            this.GUI_container.className = "mainGUI_container";
        }

        else{

            
            this.GUI_container_close_handler.style.display = 'block';
            this.GUI_container_handler.innerHTML = "&dtri;" + this.name + "&dtri;";

            var children = this.GUI_container.children;
            var newHeight = 0;

            for (var i = 1; i < children.length; i++) {
              children[i].style.display = 'block';

              newHeight += children[i].offsetHeight;
            }


            this.GUI_toggled = true;
            this.GUI_container.className = "mainGUI_container";


            this.GUI_container.style.height = newHeight - 6 + 'px';
        }



    }

    toggleFolder(id, folder_handler){


      if(folder_handler.isToggled){

        $('#' + id + '_toggle_button').html("&rtrif;");
        $('#' + id + '_toggle_button').tooltip( "option", "content", "expand group" );

        $('#' + id + '_parameters_container').css("display", "none");
        $(folder_handler).resizable( "disable" );
        folder_handler.isToggled = false;
        $(folder_handler).css("height", "auto");
        $(folder_handler).css("max-height", "28px");
        $(folder_handler).css("min-height", "28px");

      }
      else{

        $('#' + id + '_toggle_button').html("&dtrif;");
        $('#' + id + '_toggle_button').tooltip( "option", "content", "collapse group" );

        $('#' + id + '_parameters_container').css("display", "block");
        $(folder_handler).resizable( "enable" );
        folder_handler.isToggled = true;
        $(folder_handler).css("max-height", "100%");
        $(folder_handler).css("height", "auto");
        $(folder_handler).css("min-height", "158px");

      }


    }

    toggleParameter(id, parameter_handler){

      //console.log(parameter_handler.id);

      if(parameter_handler.isToggled){

        //console.log('#' + id + '_gradient_container');

        $('#' + id + '_toggle_button').html("&rtrif;");
        $('#' + id + '_toggle_button').tooltip( "option", "content", "expand parameter" );

        $('#' + parameter_handler.settingsContainer).css("display", "none");
        //$('#' + id + '_gradient_container').css("display","none");
        $('#' + parameter_handler.id).css("height", "24px");
        $('#' + parameter_handler.id).css("max-height", "24px");
        $('#' + parameter_handler.id).css("min-height", "24px");
        $(parameter_handler).resizable( "disable" );
        parameter_handler.isToggled = false;
        $('#' + parameter_handler.settingsContainer).css("height", "auto");

      }
      else{

        //console.log('#' + id + '_gradient_container');
        //$('#' + id + '_gradient_container').css("display","block");
        $('#' + id + '_toggle_button').html("&dtrif;");
        $('#' + id + '_toggle_button').tooltip( "option", "content", "collapse parameter" );

        $('#' + parameter_handler.settingsContainer).css("display", "block");
        $('#' + parameter_handler.id).css("height", "auto");
        $('#' + parameter_handler.id).css("max-height", "100%");
        $('#' + parameter_handler.id).css("min-height", "158px");
        $(parameter_handler).resizable( "enable" );
        parameter_handler.isToggled = true;

      }
      //console.log('#' + id + '_parameter_settings_container');

    }

    updateQueryString(id){


        //console.log(id);

        var variableObj = {};
        
        variableObj.dateStart = $("#" + id + '_dateRange_start').val();
        variableObj.dateStride = $("#" + id + '_dateRange_stride').val();
        variableObj.dateEnd = $("#" + id + '_dateRange_end').val();

        variableObj.depthStart = $("#" + id + '_Y_bounds_start_input').val();
        variableObj.depthStride = $("#" + id + '_Y_bounds_stride_input').val();
        variableObj.depthEnd = $("#" + id + '_Y_bounds_end_input').val();

        variableObj.latStart = $("#" + id + '_Z_bounds_start_input').val();
        variableObj.latStride = $("#" + id + '_Z_bounds_stride_input').val();
        variableObj.latEnd = $("#" + id + '_Z_bounds_end_input').val();

        variableObj.longStart = $("#" + id + '_X_bounds_start_input').val();
        variableObj.longStride = $("#" + id + '_X_bounds_stride_input').val();
        variableObj.longEnd = $("#" + id + '_X_bounds_end_input').val();

        //console.log("#" + id + '_datasets_menu');

        //console.log($("#" + id + '_datasets_menu').find("option:selected")[0].val());

        if($("#" + id + '_datasets_menu').find("option:selected")[0].value != "")
          variableObj.baseURL = $("#" + id + '_datasets_menu').find("option:selected").data('value')[18]+".json?";

        if($("#" + id + '_variables_menu').find("option:selected")[0].value != "")
        variableObj.name = $("#" + id + '_variables_menu').find("option:selected").data('value')[1];


        variableObj.queryString = variableObj.name + "[(" + variableObj.dateStart + "):" + variableObj.dateStride + ":(" + variableObj.dateEnd + ")][(" + variableObj.depthStart + "):" + variableObj.depthStride + ":(" + variableObj.depthEnd + ")][(" + variableObj.latStart + "):" + variableObj.latStride + ":(" + variableObj.latEnd + ")][(" + variableObj.longStart + "):" + variableObj.longStride + ":(" + variableObj.longEnd + ")]";

        //console.log(variableObj.baseURL+variableObj.queryString);

        $("#" + id + '_URL_field').html(variableObj.baseURL+variableObj.queryString);


    }

    createRangeSlider(GUI_parameter_bounds, id, parameter_bounds, gradientBound, parameter_gradient){

      //console.log(parameter_bounds);
      var currentComponent = this;

      var GUI_parameter_bounds_table = document.createElement("table");
        GUI_parameter_bounds_table.className = "mainGUI_parameter_bounds_table";

        var GUI_parameter_bounds_table_row = GUI_parameter_bounds_table.insertRow(-1);
            
  
        var GUI_parameter_bounds_table_cell = GUI_parameter_bounds_table_row.insertCell(-1);
  
  
        GUI_parameter_bounds_table_cell.innerHTML = "start&nbsp;:&nbsp;";
  
        GUI_parameter_bounds_table_cell.style.width = "40px";
  
        GUI_parameter_bounds_table_cell = GUI_parameter_bounds_table_row.insertCell(-1);
  
        var GUI_parameter_bounds_start_input = document.createElement("input");
  
        GUI_parameter_bounds_start_input.className = "parameter_bounds_input";
        GUI_parameter_bounds_start_input.type = "number";
        GUI_parameter_bounds_start_input.size = 15;
        GUI_parameter_bounds_start_input.id = id + '_start_input';
        GUI_parameter_bounds_start_input.value = parseFloat(parameter_bounds[0]);

        
  
        GUI_parameter_bounds_table_cell.append(GUI_parameter_bounds_start_input);
  
  
        GUI_parameter_bounds_table_cell = GUI_parameter_bounds_table_row.insertCell(-1);
        GUI_parameter_bounds_table_cell.style.width = "100%";
  
        var GUI_parameter_bounds_sliders = this.newDIV(id + '_sliders');
        GUI_parameter_bounds_table_cell.append(GUI_parameter_bounds_sliders);
  
        GUI_parameter_bounds_table_cell.className = "parameter_bounds_slider_label_cell";
  
        GUI_parameter_bounds_table_cell = GUI_parameter_bounds_table_row.insertCell(-1);
  
        GUI_parameter_bounds_table_cell.innerHTML = "end&nbsp;:&nbsp;";
  
        GUI_parameter_bounds_table_cell.style.width = "40px";
  
  
        GUI_parameter_bounds_table_cell = GUI_parameter_bounds_table_row.insertCell(-1);
  
        var GUI_parameter_bounds_end_input = document.createElement("input");
  
        GUI_parameter_bounds_end_input.className = "parameter_bounds_input";
        GUI_parameter_bounds_end_input.type = "number";
        GUI_parameter_bounds_end_input.size = 15;
        GUI_parameter_bounds_end_input.id = id + '_end_input';
        GUI_parameter_bounds_end_input.value = parseFloat(parameter_bounds[1]);
  
        GUI_parameter_bounds_table_cell.append(GUI_parameter_bounds_end_input);






        GUI_parameter_bounds_table_cell = GUI_parameter_bounds_table_row.insertCell(-1);
  
        GUI_parameter_bounds_table_cell.innerHTML = "stride&nbsp;/&nbsp;step&nbsp;:&nbsp;";
  
        GUI_parameter_bounds_table_cell.style.width = "40px";
  
  
        GUI_parameter_bounds_table_cell = GUI_parameter_bounds_table_row.insertCell(-1);
  
        var GUI_parameter_bounds_stride_input = document.createElement("input");
  
        GUI_parameter_bounds_stride_input.className = "parameter_bounds_input";
        GUI_parameter_bounds_stride_input.type = "number";
        GUI_parameter_bounds_stride_input.size = 15;
        GUI_parameter_bounds_stride_input.id = id + '_stride_input';
        GUI_parameter_bounds_stride_input.value = parseFloat(parameter_bounds[2]);
  
        GUI_parameter_bounds_table_cell.append(GUI_parameter_bounds_stride_input);










        GUI_parameter_bounds_start_input.onfocus = "this.oldvalue = this.value;";
        GUI_parameter_bounds_stride_input.onfocus = "this.oldvalue = this.value;";
        GUI_parameter_bounds_end_input.onfocus = "this.oldvalue = this.value;";

        var oldStart, oldEnd, range_size;

        GUI_parameter_bounds_start_input.onfocus = function(){

          oldStart = GUI_parameter_bounds_start_input.value;

        };

        GUI_parameter_bounds_stride_input.onfocus = function(){

          oldStart = GUI_parameter_bounds_stride_input.value;

        };

        GUI_parameter_bounds_end_input.onfocus = function(){

          oldEnd = GUI_parameter_bounds_end_input.value;

        };

  
        $( GUI_parameter_bounds_sliders ).slider({
          range: true,
          step: 0.0000000001,
          min: parseFloat(parameter_bounds[0]),
          max: parseFloat(parameter_bounds[1]),
          values: [ parseFloat(parameter_bounds[0]), parseFloat(parameter_bounds[1]) ],
          slide: function( event, ui ) {
            $( GUI_parameter_bounds_start_input ).val( ui.values[ 0 ] );
            $( GUI_parameter_bounds_end_input ).val( ui.values[ 1 ] );
            range_size = diff (parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value));


            if(gradientBound)
              parameter_gradient.setRange( [ parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value), range_size ] );

            var masterID = id.split("_");

            //currentComponent.updateQueryString(masterID[0] + "_" + masterID[1] + "_" + masterID[2]);

            //console.log(currentComponent);

            //newParameterObj.localPlaneXMin.constant


          }
        });
        $( GUI_parameter_bounds_start_input ).val( $( GUI_parameter_bounds_sliders ).slider( "values", 0 ));
        $( GUI_parameter_bounds_end_input ).val( $( GUI_parameter_bounds_sliders ).slider( "values", 1 ));
  
        GUI_parameter_bounds_start_input.addEventListener('keydown', function(e) {
          if (e.keyCode == 13) {    // if Enter has been pressed
            e.preventDefault();
            GUI_parameter_bounds_start_input.blur();
            GUI_parameter_bounds_start_input.removeEventListener('keydown', null);
            GUI_parameter_bounds_start_input.onselectstart = "return false";
            $( GUI_parameter_bounds_sliders ).slider( "values", 0, GUI_parameter_bounds_start_input.value );

            $(GUI_parameter_bounds_sliders).slider("option", "min", parseFloat(GUI_parameter_bounds_start_input.value));
            $(GUI_parameter_bounds_sliders).slider("option", "max", parseFloat(GUI_parameter_bounds_end_input.value));
            //$(GUI_parameter_bounds_sliders).slider( "option", "values", [ parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value) ] );
            $(GUI_parameter_bounds_sliders).slider( "option", "values", $(GUI_parameter_bounds_sliders).slider("values"));

            range_size = diff (parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value));
            

            $( GUI_parameter_bounds_sliders ).slider( "values", 0, $( GUI_parameter_bounds_sliders ).slider( "option", "min" ) );
            if(gradientBound)
              parameter_gradient.setRange( [ parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value), range_size ] );

          }
        });
  
        GUI_parameter_bounds_end_input.addEventListener('keydown', function(e) {

          //console.log(e);
          if (e.keyCode == 13) {    // if Enter has been pressed

            
            e.preventDefault();
            GUI_parameter_bounds_end_input.blur();
            GUI_parameter_bounds_end_input.removeEventListener('keydown', null);
            GUI_parameter_bounds_end_input.onselectstart = "return false";
            $( GUI_parameter_bounds_sliders ).slider( "values", 1, GUI_parameter_bounds_end_input.value );

            $(GUI_parameter_bounds_sliders).slider("option", "min", parseFloat(GUI_parameter_bounds_start_input.value));
            $(GUI_parameter_bounds_sliders).slider("option", "max", parseFloat(GUI_parameter_bounds_end_input.value));
            
            //$(GUI_parameter_bounds_sliders).slider( "option", "values", [ parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value) ] );
            $(GUI_parameter_bounds_sliders).slider( "option", "values", $(GUI_parameter_bounds_sliders).slider("values"));

            range_size = diff (parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value));
           

            $( GUI_parameter_bounds_sliders ).slider( "values", 1, $( GUI_parameter_bounds_sliders ).slider( "option", "max" ) );

            if(gradientBound)
              parameter_gradient.setRange( [ parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value), range_size ] );
/*
            console.log("oldEnd = "+oldEnd+" currentEnd = "+GUI_parameter_bounds_end_input.value);
            console.log(GUI_parameter_bounds_end_input.value > oldEnd);

            if(GUI_parameter_bounds_end_input.value > oldEnd){

              

              $(GUI_parameter_bounds_sliders).slider("option", "max", parseFloat(GUI_parameter_bounds_end_input.value));
              $( GUI_parameter_bounds_sliders ).slider( "values", 1, $( GUI_parameter_bounds_sliders ).slider( "option", "max" ) );

              

              oldEnd = GUI_parameter_bounds_end_input.value;

            }*/

            //console.log(parameter_gradient);
            
            
/*
            parameter_gradient = currentComponent.updateParameterGradient(GUI_parameter_gradient.id, parameter_gradient_dir, [ parseFloat(GUI_parameter_bounds_start_input.value), parseFloat(GUI_parameter_bounds_end_input.value) ], unit, range_size, parameter_gradient.handlers);
*/

            

            //parameter_gradient.setValue('-webkit-radial-gradient(left, red 10%, blue 85%)',{min: parseFloat(GUI_parameter_bounds_start_input.value), max: parseFloat(GUI_parameter_bounds_end_input.value)});




            //console.log(color_preset);

            //console.log(parameter_gradient.handlers);
          }


        });
  
        GUI_parameter_bounds.append(GUI_parameter_bounds_table);

        if(gradientBound){

          //GUI_parameter_bounds.append(parameter_gradient);

        }
          

        //parameter_gradient.parent.removeChild(parameter_gradient);
  //td.insertBefore(parameter_gradient, before);
  
  //console.log(parameter_gradient);
        return GUI_parameter_bounds;





    }
    
    createParameter(newParameterObj){
      //console.log(newParameterObj);

      //console.log(workspace);

      //this = newParameterObj;
/*
      for(var i = 0; i < workspace.groups.length; i++)
      {
        //console.log(workspace.groups[i]);
        if (workspace.groups[i].group_id === newParameterObj.group_id)
        {
          let found = false;

          for (let j = 0; j < workspace.groups[i].parameters.length; j++ ){

            if (workspace.groups[i].parameters[j].name === newParameterObj.name){
              workspace.groups[i].parameters[j] = newParameterObj;
              found = true;
              break;

            }
            

          }
          //console.log("newParameterObj");
          if(!found)workspace.groups[i].parameters.push(newParameterObj);
          break;
        }
      }
        */


      let currentComponent = this;


      if(newParameterObj.timestamp == null)
      {
        newParameterObj.timestamp = new Date().getTime();
      }



      //if (newParameterObj.hasMesh) {

        //console.log("newParameterObj.meshObject : ");

        //var newMesh = new THREE.Mesh().copy(newParameterObj.meshObject);


        //console.log(newParameterObj.meshObject);

        //const newMesh = newParameterObj.meshObject;

        //scene.add( newMesh);
        // The object is not empty
      //} else {
      //  newParameterObj.meshObject = {};
      //}

      //const timestamp = new Date().getTime();
/*
      const timestamp = newParameterObj.timestamp;

      var parameterObj = {};

      parameterObj.id = id;
      parameterObj.name = name;
      parameterObj.timestamp = timestamp;
      parameterObj.group_id = group_id;
      parameterObj.bounding_box = bounding_box;
      parameterObj.dateRange = dateRange;
      parameterObj.parameter_gradient_dir = parameter_gradient_dir;
      parameterObj.parameter_bounds = parameter_bounds;
      parameterObj.unit = unit;
      parameterObj.range_size = range_size;
      parameterObj.color_preset = color_preset;
      parameterObj.isToggled = isToggled;
  */    

      ///console.log("newParameterObj.id");
//console.log(newParameterObj.id);

      const parameter_handler = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_handler');
      parameter_handler.className = "mainGUI_parameter_handler context-menu-one btn btn-neutral";

      parameter_handler.settingsContainer = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_settings_container';

      const newTable = document.createElement("table");
      newTable.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_header';

      newTable.className = "parameterHeaderTable";

      parameter_handler.append(newTable);

     
      var headerRow = newTable.insertRow(-1);

      var parameterHeaderToggleButton = headerRow.insertCell(0);
      parameterHeaderToggleButton.innerHTML = "&rtrif;";
      
      this.addTooltip(parameterHeaderToggleButton, "expand parameter");
      parameterHeaderToggleButton.className = "parameterHeaderToggleButton";
      parameterHeaderToggleButton.id = newParameterObj.id + "_parameter_"+ newParameterObj.timestamp +"_toggle_button";

      parameter_handler.isToggled = newParameterObj.isToggled;

      parameter_handler.onclick = event =>{//alert('clicked');
    
    for(var i = 0; i < allSceneObjects.length; i++ )
    {
      if(allSceneObjects[i][0] === newParameterObj.group_id && allSceneObjects[i][2] === newParameterObj.id)
      {
        currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
        //newParameterObj.objectGroup = currentObject;
        break;
      }
    }
    
    };

      parameterHeaderToggleButton.onclick = event =>{

          
        this.toggleParameter(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp, parameter_handler);

      };

      if(parameter_handler.isToggled == true)
        parameterHeaderToggleButton.click();

      var headerParameterName = headerRow.insertCell(-1);
      headerParameterName.innerHTML = newParameterObj.name;
      headerParameterName.contentEditable = true;
      headerParameterName.className = "headerParameterName";


      var renameParameterButton = headerRow.insertCell(-1);      
      renameParameterButton.innerHTML = "✎";
      this.addTooltip(renameParameterButton, "rename parameter");
      renameParameterButton.className = "renameParameterButton";
      headerParameterName.onselectstart = "return false";
      headerParameterName.spellcheck = false;

      headerParameterName.addEventListener('keydown', function(e) {
        if (e.keyCode == 13) {    // if Enter has been pressed
          e.preventDefault();
          headerParameterName.blur();
          headerParameterName.removeEventListener('keydown', null);
          headerParameterName.onselectstart = "return false";
        }

      });

      headerParameterName.addEventListener('keyup', function(e) {
        
          $("#"+ newParameterObj.id + "_parameter_" + newParameterObj.timestamp + "_gradient_header").html($(headerParameterName).html());
        
      });

      renameParameterButton.onclick = function(){

        headerParameterName.focus();
        document.execCommand('selectAll',false,null);
        

        headerParameterName.onselectstart = "return true";

        

      };

      var deleteParameterButton = headerRow.insertCell(-1);
      deleteParameterButton.innerHTML = "🗑";
      this.addTooltip(deleteParameterButton, "delete parameter");
      deleteParameterButton.className = "deleteParameterButton";

      deleteParameterButton.onclick = event => {

          var deleteParameterConfirmDialog = this.newDIV(newParameterObj.id + '_delete_parameter_'+ newParameterObj.timestamp +'_confirm_dialog');

          deleteParameterConfirmDialog.title = "Confirm parameter removal";

          deleteParameterConfirmDialog.innerHTML = '<strong>Warning</strong> : The parameter "<strong>'+headerParameterName.innerHTML+'</strong>" and all underlying settings will be lost.';

          var currentComponent = this;

          $( deleteParameterConfirmDialog ).dialog({
            resizable: false,
            height: "auto",
            width: 500,
            modal: true,
            buttons: {
              "Delete parameter": function() {
                $( this ).dialog( "close" );
                currentComponent.deleteParameter(newParameterObj.id,newParameterObj.group_id, parameter_handler.id);
                //deleteParameterButton
              },
              Cancel: function() {
                $( this ).dialog( "close" );
              }
            }
          });
      };

      var showHideParameterButton = headerRow.insertCell(-1);
      if (!newParameterObj.isVisible)
        showHideParameterButton.innerHTML = "―";
      else
        showHideParameterButton.innerHTML = "👁";
      this.addTooltip(showHideParameterButton, "hide parameter");
      showHideParameterButton.className = "showHideParameterButton";

      showHideParameterButton.status = true;



      var GUI_parameter_settings_container = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_settings_container');
      GUI_parameter_settings_container.className = "mainGUI_parameter_settings_container";

      const GUI_parameter_settings_header = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_gradient_header');
      GUI_parameter_settings_header.className = "mainGUI_parameter_gradient_header";

      GUI_parameter_settings_header.innerHTML = newParameterObj.name;

      parameter_handler.append(GUI_parameter_settings_container);

      

      GUI_parameter_settings_container.append(GUI_parameter_settings_header);

      showHideParameterButton.onclick = event => {

        console.log(allSceneObjects);
        console.log(newParameterObj.id);
        for(var i = 0; i < allSceneObjects.length;i++){

          

          if(allSceneObjects[i][0] === newParameterObj.group_id && newParameterObj.id === allSceneObjects[i][2])
          {

            if(newParameterObj.meshType === "meshGrid")
            { 
              currentObject = scene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
            }



            else
              currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
            



            break;
          }
        }

        currentObject.visible = !currentObject.visible;
        //showHideParameterButton.status = !showHideParameterButton.status;

        if(currentObject.visible)
          showHideParameterButton.innerHTML = "👁";
        else
            showHideParameterButton.innerHTML = "―";
      }

/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///// Geometry menu
/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

      var GUI_parameter_geometry_table = document.createElement("table");
      GUI_parameter_geometry_table.className = "mainGUI_parameter_geometry_table";

      var GUI_parameter_geometry_table_row = GUI_parameter_geometry_table.insertRow(-1);

      var GUI_parameter_geometry_table_cell = GUI_parameter_geometry_table_row.insertCell(-1);

      GUI_parameter_geometry_table_cell.innerHTML = "geometry&nbsp;/ primitives&nbsp;:&nbsp;";

      $(GUI_parameter_geometry_table_cell).css("text-align", "right");
      $(GUI_parameter_geometry_table_cell).css("padding-left", "20px");

      GUI_parameter_geometry_table_cell.style.width = "200px";

      GUI_parameter_geometry_table_cell = GUI_parameter_geometry_table_row.insertCell(-1);



      


      var GUI_parameter_geometry_menu = document.createElement("select");



      GUI_parameter_geometry_menu.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_geometry_menu';

      GUI_parameter_geometry_menu.name = 'Geometry';


      var GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "Not set";
      //GUI_parameter_data_source_provider_menu_option.disabled = true;
      GUI_parameter_geometry_menu_option.value = "";
      GUI_parameter_geometry_menu_option.selected = true;
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);


      GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "mesh grid";
      GUI_parameter_geometry_menu_option.value = "meshGrid";
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

      GUI_parameter_geometry_table_cell.append(GUI_parameter_geometry_menu);

      GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "voxels";
      GUI_parameter_geometry_menu_option.value = "voxels";
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

      GUI_parameter_geometry_table_cell.append(GUI_parameter_geometry_menu);

      GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "cones";
      GUI_parameter_geometry_menu_option.value = "cones";
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

      GUI_parameter_geometry_table_cell.append(GUI_parameter_geometry_menu);

      GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "spheres";
      GUI_parameter_geometry_menu_option.value = "spheres";
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

      GUI_parameter_geometry_table_cell.append(GUI_parameter_geometry_menu);

      GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "GeoJSON MultiLineString";
      GUI_parameter_geometry_menu_option.value = "MultiLineString";
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

      GUI_parameter_geometry_table_cell.append(GUI_parameter_geometry_menu);

      GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "load custom sprites...";
      GUI_parameter_geometry_menu_option.value = "sprites";
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

      GUI_parameter_geometry_table_cell.append(GUI_parameter_geometry_menu);

      GUI_parameter_geometry_menu_option = document.createElement("option");
      GUI_parameter_geometry_menu_option.text = "load custom mesh...";
      GUI_parameter_geometry_menu_option.value = "customMesh";
      GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

      GUI_parameter_geometry_table_cell.append(GUI_parameter_geometry_menu);

      GUI_parameter_settings_container.append(GUI_parameter_geometry_table);

      $( GUI_parameter_geometry_menu ).selectmenu();

      $(GUI_parameter_geometry_menu).on('selectmenuchange', function() {

      newParameterObj.meshType = $(GUI_parameter_geometry_menu).val();

      });

      if(newParameterObj.meshType != null){
    
        //console.log($(GUI_parameter_data_source_provider_menu));

        var typeFound = false;

        
        for(var i = 0; i < $(GUI_parameter_geometry_menu)[0].length; i++ ){

          //console.log("$(GUI_parameter_geometry_menu)[0][i].value");

          //console.log($(GUI_parameter_geometry_menu)[0][i].value);

          //console.log("newParameterObj.meshType");

          //console.log(newParameterObj.meshType);

          if(newParameterObj.meshType == $(GUI_parameter_geometry_menu)[0][i].value){

            $(GUI_parameter_geometry_menu)[0][0].selected = false;
            $(GUI_parameter_geometry_menu)[0][i].selected = true;

            //console.log("typeFound");
            typeFound = true;
            break;

          }
          
        }

        if(!typeFound){

          $(GUI_parameter_geometry_menu)[0][0].selected = false;

          GUI_parameter_geometry_menu = document.createElement("option");
          GUI_parameter_geometry_menu.text = newParameterObj.meshType;
          GUI_parameter_geometry_menu.value = newParameterObj.meshType;
          GUI_parameter_geometry_menu.selected = true;
          GUI_parameter_geometry_menu.add(GUI_parameter_geometry_menu_option);

        }

        $( GUI_parameter_geometry_menu ).selectmenu("refresh");

      }


      //$( GUI_parameter_data_source_provider_menu ).selectmenu();

/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///// End Geometry menu
/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////




          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// Data source
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////




          var GUI_parameter_data_source_table = document.createElement("table");
          GUI_parameter_data_source_table.className = "mainGUI_parameter_data_source_table";
    
          var GUI_parameter_data_source_table_row = GUI_parameter_data_source_table.insertRow(-1);
    
          var GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.innerHTML = "datasets&nbsp;host&nbsp;:&nbsp;";
    
          $(GUI_parameter_data_source_table_cell).css("text-align", "right");
          $(GUI_parameter_data_source_table_cell).css("padding-left", "20px");
    
          GUI_parameter_data_source_table_cell.style.width = "100px";
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.style.width = "100px";
    
          var GUI_parameter_data_source_provider_menu = document.createElement("select");
    
    
    
          GUI_parameter_data_source_provider_menu.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_data_source_provider_menu';
    
          GUI_parameter_data_source_provider_menu.name = 'Datasets host'; //GUI_parameter_URL_field
    
    
          var GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "Not set";
          //GUI_parameter_data_source_provider_menu_option.disabled = true;
          GUI_parameter_data_source_provider_menu_option.value = "";
          GUI_parameter_data_source_provider_menu_option.selected = true;
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "CIESM";
          GUI_parameter_data_source_provider_menu_option.value = "http://localhost/CIESM3DLab/allDatasets.json";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
          
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "EMODNET Bathymetry";
          GUI_parameter_data_source_provider_menu_option.value = "https://ows.emodnet-bathymetry.eu/[protocol]";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "EMODNET Biology";
          GUI_parameter_data_source_provider_menu_option.value = "https://geo.vliz.be/geoserver/Emodnetbio/[protocol]";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "EMODNET Chemistry";
          GUI_parameter_data_source_provider_menu_option.value = "https://geo-service.maris.nl/emodnet_chemistry/[protocol]";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "EMODNET Geology";
          GUI_parameter_data_source_provider_menu_option.value = "	https://drive.emodnet-geology.eu/geoserver/";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "EMODNET Physics";
          GUI_parameter_data_source_provider_menu_option.value = "https://erddap.emodnet-physics.eu/erddap/tabledap/allDatasets.json";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "NOAA CoastWatch";
          GUI_parameter_data_source_provider_menu_option.value = "https://coastwatch.pfeg.noaa.gov/erddap/tabledap/allDatasets.json?datasetID%2Caccessible%2Cinstitution%2CdataStructure%2Ccdm_data_type%2Cclass%2Ctitle%2CminLongitude%2CmaxLongitude%2ClongitudeSpacing%2CminLatitude%2CmaxLatitude%2ClatitudeSpacing%2CminAltitude%2CmaxAltitude%2CminTime%2CmaxTime%2CtimeSpacing%2Cgriddap%2Csubset%2Ctabledap%2CMakeAGraph%2Csos%2Cwcs%2Cwms%2Cfiles%2Cfgdc%2Ciso19115%2Cmetadata%2CsourceUrl%2CinfoUrl%2Crss%2Cemail%2CtestOutOfDate%2CoutOfDate%2Csummary";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "NOAA NCEI";
          GUI_parameter_data_source_provider_menu_option.value = "https://www.ncei.noaa.gov/erddap/tabledap/allDatasets.json?datasetID%2Caccessible%2Cinstitution%2CdataStructure%2Ccdm_data_type%2Cclass%2Ctitle%2CminLongitude%2CmaxLongitude%2ClongitudeSpacing%2CminLatitude%2CmaxLatitude%2ClatitudeSpacing%2CminAltitude%2CmaxAltitude%2CminTime%2CmaxTime%2CtimeSpacing%2Cgriddap%2Csubset%2Ctabledap%2CMakeAGraph%2Csos%2Cwcs%2Cwms%2Cfiles%2Cfgdc%2Ciso19115%2Cmetadata%2CsourceUrl%2CinfoUrl%2Crss%2Cemail%2Csummary";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);

    
          GUI_parameter_data_source_provider_menu_option = document.createElement("option");
          GUI_parameter_data_source_provider_menu_option.text = "Ifremer";
          GUI_parameter_data_source_provider_menu_option.value = "https://erddap.ifremer.fr/erddap/tabledap/allDatasets.json?datasetID%2Caccessible%2Cinstitution%2CdataStructure%2Ccdm_data_type%2Cclass%2Ctitle%2CminLongitude%2CmaxLongitude%2ClongitudeSpacing%2CminLatitude%2CmaxLatitude%2ClatitudeSpacing%2CminAltitude%2CmaxAltitude%2CminTime%2CmaxTime%2CtimeSpacing%2Cgriddap%2Csubset%2Ctabledap%2CMakeAGraph%2Csos%2Cwcs%2Cwms%2Cfiles%2Cfgdc%2Ciso19115%2Cmetadata%2CsourceUrl%2CinfoUrl%2Crss%2Cemail%2Csummary";
          GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
    
          GUI_parameter_data_source_table_cell.append(GUI_parameter_data_source_provider_menu);
    
          if(newParameterObj.datasetsProvider != null){
    
            //console.log($(GUI_parameter_data_source_provider_menu));
    
            var providerFound = false;
    
            
            for(var i = 0; i < $(GUI_parameter_data_source_provider_menu)[0].length; i++ ){
    
              if(newParameterObj.datasetsProvider[0] == $(GUI_parameter_data_source_provider_menu)[0][i].value){
    
                $(GUI_parameter_data_source_provider_menu)[0][0].selected = false;
                $(GUI_parameter_data_source_provider_menu)[0][i].selected = true;
                providerFound = true;
                break;
    
              }
              
            }
    
            if(!providerFound){
    
              $(GUI_parameter_data_source_provider_menu)[0][0].selected = false;
    
              GUI_parameter_data_source_provider_menu_option = document.createElement("option");
              GUI_parameter_data_source_provider_menu_option.text = newParameterObj.datasetsProvider[1];
              GUI_parameter_data_source_provider_menu_option.value = newParameterObj.datasetsProvider[0];
              GUI_parameter_data_source_provider_menu_option.selected = true;
              GUI_parameter_data_source_provider_menu.add(GUI_parameter_data_source_provider_menu_option);
    
            }
    
          }
    
    
          $( GUI_parameter_data_source_provider_menu ).selectmenu();
    
    
    
          const waitDialog = currentComponent.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_load_datasets_wait_dialog');
    
    
          $(GUI_parameter_settings_container).append(waitDialog);
    
          $(waitDialog).dialog({
            hide: 'fade',
            show: 'fade',
            autoOpen: false,
            modal: true,
            width: 512,
            height: 'auto',
            minHeight: '60'
          });
          waitDialog.style.textAlign = "left";
          //console.log(waitDialog);
    
          
    
    
          $(GUI_parameter_data_source_provider_menu).on('selectmenuchange', function() {
    
            const JSONAddress = $(GUI_parameter_data_source_provider_menu).val();       // TODO : find a more dynamic way to get infoURL
    
            
    
            GUI_parameter_URL_field.innerHTML = JSONAddress;
    
            const selectedOptionText = $("#"+GUI_parameter_data_source_provider_menu.id+" option:selected").text();
    
            
    
            $.ajax({
              dataType: "json",
              type: "POST",
              url: "get_ERDDAP_JSON.php",
              data:{ address: JSONAddress },
              beforeSend: function(){
    
                $( waitDialog ).dialog( "option", "title", "Connecting to " + selectedOptionText );
    
                $(waitDialog).dialog('open').html("<span class='pleaseWaitMessage'>Retrieving datasets list from <strong>" + selectedOptionText + "</strong> ...</span>");
             }, 
              success: function(data){
                  //console.log($("#" + id + '_parameter_'+ timestamp +'_datasets_menu'));
    
                // flush menu
    
                $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu').find('option').not(':first').remove();
    
    
                //console.log(data);
                
    
                for(var i = 0; i < data.table.rows.length; i++){
    
                  const datasetObject = {};
    
                  var titleString ="";
    
                  datasetObject.columnNames = data.table.columnNames;
    
                  datasetObject.columnTypes = data.table.columnTypes;
    
                  datasetObject.columnUnits = data.table.columnUnits;
    
                  for(var j = 0; j < data.table.rows[i].length; j++){
    
                    datasetObject[data.table.columnNames[j]] = data.table.rows[i][j];
                    titleString += data.table.columnNames[j] + " : " + data.table.rows[i][j] + "\n";
                    
                    
    
                  }
                  
                  
                    
    
                  $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu').append($('<option>', { 
                    value: "",
                    text : datasetObject.title // + " - " + datasetsRows[i][33]
                  }));
    
                  $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu option:last').prop('title', titleString);
    
                  $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu option:last').data('value', datasetObject);
    
                  //console.log(datasetsRows[i]);
    
                  //console.log($("#" + id + '_parameter_'+ timestamp +'_datasets_menu option:last').data('value'));
    
                }
    
                $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu').selectmenu( "refresh" );
    
    
                $(waitDialog).html("<span class='successMessage'><strong>"+selectedOptionText+"</strong> datasets list successfully retrieved.</span>");
    
                setTimeout("$( '#"+ newParameterObj.id +"_parameter_"+ newParameterObj.timestamp +"_load_datasets_wait_dialog').dialog('close');", 2000);
    
              },
              error:function(xhr, ajaxOptions, thrownError){
    
                $(waitDialog).html("<span class='errorMessage'><strong>error</strong> - <strong>"+selectedOptionText+"</strong> datasets list retrieval failed.<br /><strong>reason</strong> - "+thrownError+"</span>");
    
              }
          })
    
        });
    
    
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.innerHTML = "access&nbsp;protocol&nbsp;:&nbsp;";
    
          $(GUI_parameter_data_source_table_cell).css("text-align", "left");
          $(GUI_parameter_data_source_table_cell).css("padding-left", "20px");
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.style.width = "100px";
    
          var GUI_parameter_data_source_protocol_menu = document.createElement("select");
    
          GUI_parameter_data_source_protocol_menu.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_data_source_protocol_menu';
    
          GUI_parameter_data_source_protocol_menu.name = 'Data access protocol';
    
          var GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "Not set (All protocols)";
          //GUI_parameter_data_source_provider_menu_option.disabled = true;
          GUI_parameter_data_source_protocol_menu_option.value = "";
          GUI_parameter_data_source_protocol_menu_option.selected = true;
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
    
          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "CIESM tiles";
          GUI_parameter_data_source_protocol_menu_option.value = "MSCTiles";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);

          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "THREDDS";
          GUI_parameter_data_source_protocol_menu_option.value = "thredds";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "ERDDAP / tabledap (OPeNDAP constraint/selection)";
          GUI_parameter_data_source_protocol_menu_option.value = "tabledap";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "ERDDAP / griddap (OPeNDAP hyperslab)";
          GUI_parameter_data_source_protocol_menu_option.value = "griddap";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "GeoServer";
          GUI_parameter_data_source_protocol_menu_option.value = "geoserver";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "API REST SOAP";
          GUI_parameter_data_source_protocol_menu_option.value = "api_rest_soap";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "WMS";
          GUI_parameter_data_source_protocol_menu_option.value = "wms";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
          GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
          GUI_parameter_data_source_protocol_menu_option.text = "WFS";
          GUI_parameter_data_source_protocol_menu_option.value = "wfs";
          GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
    
          GUI_parameter_data_source_table_cell.append(GUI_parameter_data_source_protocol_menu);
    
    
          if(newParameterObj.accessProtocol != null){
    
            //console.log($(GUI_parameter_data_source_provider_menu));
    
            var protocolFound = false;
    
            
            for(var i = 0; i < $(GUI_parameter_data_source_protocol_menu)[0].length; i++ ){
    
              if(newParameterObj.accessProtocol == $(GUI_parameter_data_source_protocol_menu)[0][i].value){
    
                $(GUI_parameter_data_source_protocol_menu)[0][0].selected = false;
                $(GUI_parameter_data_source_protocol_menu)[0][i].selected = true;
                protocolFound = true;
                break;
    
              }
              
            }
    
            if(!protocolFound){
    
              $(GUI_parameter_data_source_protocol_menu)[0][0].selected = false;
    
              GUI_parameter_data_source_protocol_menu_option = document.createElement("option");
              GUI_parameter_data_source_protocol_menu_option.text = newParameterObj.datasetsProvider[1];
              GUI_parameter_data_source_protocol_menu_option.value = newParameterObj.datasetsProvider[0];
              GUI_parameter_data_source_protocol_menu_option.selected = true;
              GUI_parameter_data_source_protocol_menu.add(GUI_parameter_data_source_protocol_menu_option);
    
            }
    
          }
    
    
          $( GUI_parameter_data_source_protocol_menu ).selectmenu();
    
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.innerHTML = "current&nbsp;dataset&nbsp;:&nbsp;";
    
          $(GUI_parameter_data_source_table_cell).css("text-align", "left");
          $(GUI_parameter_data_source_table_cell).css("padding-left", "20px");
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.style.width = "100px";
    
          var GUI_parameter_datasets_menu = document.createElement("select");
    
          GUI_parameter_datasets_menu.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu';
    
          GUI_parameter_datasets_menu.name = 'Current dataset';
    
          GUI_parameter_datasets_menu.className = "parameter_datasets_menu";
    
         
    
          var GUI_parameter_datasets_menu_option = document.createElement("option");
          GUI_parameter_datasets_menu_option.text = "Not set";
          //GUI_parameter_data_source_provider_menu_option.disabled = true;
          GUI_parameter_datasets_menu_option.value = "";
          GUI_parameter_datasets_menu_option.selected = true;
          
          GUI_parameter_datasets_menu.add(GUI_parameter_datasets_menu_option);
    
          GUI_parameter_data_source_table_cell.append(GUI_parameter_datasets_menu);
    
    
    /*
          $( GUI_parameter_datasets_menu ).selectmenu({
            change: function(event, ui) {
              console.log(ui.item.value);
            }
          });
    */
          //var options = $( GUI_parameter_datasets_menu ).selectmenu( "option" );
    
          //console.log($( GUI_parameter_datasets_menu ));
    //console.log(newParameterObj);
    
          if(newParameterObj.dataset != null){
    
            //console.log(newParameterObj.dataset);
    
            //console.log($(GUI_parameter_data_source_provider_menu));
    
            var datasetFound = false;
    
    
    
            
            for(var i = 0; i < $(GUI_parameter_datasets_menu)[0].length; i++ ){
    
              if(newParameterObj.dataset == $(GUI_parameter_datasets_menu)[0][i].value){
    
                $(GUI_parameter_datasets_menu)[0][0].selected = false;
                $(GUI_parameter_datasets_menu)[0][i].selected = true;
                datasetFound = true;
                break;
    
              }
              
            }
    
            if(!datasetFound){
    
              $(GUI_parameter_datasets_menu)[0][0].selected = false;
    
              GUI_parameter_datasets_menu_option = document.createElement("option");
              GUI_parameter_datasets_menu_option.text = newParameterObj.dataset.title;
    
              GUI_parameter_datasets_menu_option.title = newParameterObj.datasetDescription;
    
              
              GUI_parameter_datasets_menu_option.value = newParameterObj.dataset;
              GUI_parameter_datasets_menu_option.selected = true;
              GUI_parameter_datasets_menu.add(GUI_parameter_datasets_menu_option);
    
              
    
            }
    
          }
    
    
          $( GUI_parameter_datasets_menu ).selectmenu().ready(function() {
    
    
            $("#"+newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu option:selected').data('value', newParameterObj.dataset);
    
            
            
            // Handler for .ready() called.
          });
    
          $(GUI_parameter_datasets_menu).selectmenu().selectmenu("menuWidget").css("height","420px");
    
          $(GUI_parameter_datasets_menu).selectmenu("refresh");
          
    
          //$("#"+GUI_parameter_datasets_menu.id+" option:selected").data('value',$("#"+GUI_parameter_datasets_menu.id+" option:selected").value());
    
          //newParameterObj.dataset
    
          //$( GUI_parameter_datasets_menu ).data('value', newParameterObj.dataset);
    
          //$("#"+GUI_parameter_datasets_menu.id+" option:selected").data('value', newParameterObj.dataset);
    
          //console.log($( GUI_parameter_datasets_menu ).data('value'));
    
          //console.log($("#"+newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu option:selected'));
    
          const waitParametersDialog = currentComponent.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_load_parameters_wait_dialog');
    
    
          $(GUI_parameter_settings_container).append(waitParametersDialog);
    
          $(waitParametersDialog).dialog({
            hide: 'fade',
            show: 'fade',
            autoOpen: false,
            modal: true,
            width: 512,
            height: 'auto',
            minHeight: '60'
          });
          waitParametersDialog.style.textAlign = "left";
          //console.log(waitDialog);
    
          
    
    
          $(GUI_parameter_datasets_menu).on('selectmenuchange', function() {
    
            //console.log($( GUI_parameter_datasets_menu ).data('value'));
    
            var dataset = $("#"+GUI_parameter_datasets_menu.id+" option:selected").data('value');
    
            //console.log($("#"+GUI_parameter_datasets_menu.id+" option:selected").data('value')); // TODO : find more dynamic infoURL retrieval
    
            const JSONAddress = dataset.metadata + '.json';
    
            console.log("dataset");
            console.log(dataset);
    
            GUI_parameter_URL_field.innerHTML = JSONAddress;
    
            const selectedOptionText = $("#"+GUI_parameter_datasets_menu.id+" option:selected").text();
    
            if(dataset.griddap != ""){
    
              newParameterObj.accessProtocol = "griddap";
    
            }
            else if (dataset.tabledap != ""){
    
              newParameterObj.accessProtocol = "tabledap";
            }

            console.log("JSONAddress");
            console.log(JSONAddress);
    
            $.ajax({
              dataType: "json",
              type: "POST",
              url: "get_ERDDAP_JSON.php",
              data:{ address: JSONAddress },
              beforeSend: function(){
    
                $( waitParametersDialog ).dialog( "option", "title", "Connecting to " + selectedOptionText );
    
                $(waitParametersDialog).dialog('open').html("<span class='pleaseWaitMessage'>Retrieving parameters list from <strong>" + selectedOptionText + "</strong> ...</span>");
             }, 
              success: function(data){
                  //console.log($("#" + id + '_parameter_'+ timestamp +'_datasets_menu'));
    
                // flush menu
    
                $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu').find('option').not(':first').remove();
    

    
    
                //$("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:last').data('value', data);
    
                
                var oldParamName = "";
    
    
                newParameterObj.variables = data;
    
                //console.log(newParameterObj);
    
                var variableTitle = "";
    
                for(var i = 0; i < newParameterObj.variables.table.rows.length; i++){
    
    
                  
    
                  if(newParameterObj.variables.table.rows[i][0] == "variable")
                  {
    
                    //console.log(newParameterObj.variables.table.rows[i]);
                    $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu').append($('<option>', { 
                      value: newParameterObj.variables.table.rows[i],
                      text : newParameterObj.variables.table.rows[i][1] + " ("+newParameterObj.variables.table.rows[i][3]+")",
                      title : newParameterObj.variables.table.rows[i][1]
                    }));
    
                    //console.log(datasetsRows[i]);
    
                    $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:last').data('value', newParameterObj.variables.table.rows[i]);
    
                    variableTitle = "variable name : " + newParameterObj.variables.table.rows[i][1];
    
                  }
    
    
                  else if (newParameterObj.variables.table.rows[i][0] == "attribute"){
    
                    variableTitle += "\nattribute : "+ newParameterObj.variables.table.rows[i][2]+" | type : " + newParameterObj.variables.table.rows[i][3] + " | value : " + newParameterObj.variables.table.rows[i][4];
    
                  }
    
                  if(newParameterObj.variables.table.rows[(i+1)] == null || newParameterObj.variables.table.rows[(i+1)][0] == "variable")
                    $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:last').prop('title', variableTitle);
    
                    var unit = "";
    
                    for(var j = 0; j < newParameterObj.variables.table.rows.length; j++){
    
                      if(newParameterObj.variables.table.rows[j][1] == newParameterObj.variables.table.rows[i][1] && newParameterObj.variables.table.rows[j][0] == "attribute" && newParameterObj.variables.table.rows[j][2] == "units"){
    
                        unit = newParameterObj.variables.table.rows[j][4];
                        break;
                      }
    
                    }
    
                    $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:last').prop('text', newParameterObj.variables.table.rows[i][1] + "(" + unit + ")");
    
                }
    
                $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu').selectmenu( "refresh" );
    
    
                $(waitParametersDialog).html("<span class='successMessage'><strong>"+selectedOptionText+"</strong> parameters list successfully retrieved.</span>");
    
                setTimeout("$( '#"+ newParameterObj.id +"_parameter_"+ newParameterObj.timestamp +"_load_parameters_wait_dialog').dialog('close');", 2000);
    
              },
              error:function(xhr, ajaxOptions, thrownError){
    
                $(waitParametersDialog).html("<span class='errorMessage'><strong>error</strong> - <strong>"+selectedOptionText+"</strong> datasets list retrieval failed.<br /><strong>reason</strong> - "+thrownError+"</span>");
    
              }
          });
    
        });
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.innerHTML = "current&nbsp;parameter&nbsp;:&nbsp;";
    
          $(GUI_parameter_data_source_table_cell).css("text-align", "left");
          $(GUI_parameter_data_source_table_cell).css("padding-left", "20px");
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.style.width = "100px";
    
          var GUI_parameter_variables_menu = document.createElement("select");
    
          GUI_parameter_variables_menu.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu';
    
          GUI_parameter_variables_menu.name = 'Current parameter';
    
          GUI_parameter_variables_menu.className = "parameter_variables_menu";
    
         
    
          var GUI_parameter_variables_menu_option = document.createElement("option");
          GUI_parameter_variables_menu_option.text = "Not set";
          GUI_parameter_data_source_provider_menu_option.disabled = false;
          GUI_parameter_variables_menu_option.value = "";
          GUI_parameter_variables_menu_option.selected = true;
          GUI_parameter_variables_menu_option.size = 10;
          GUI_parameter_variables_menu.add(GUI_parameter_variables_menu_option);
    
          GUI_parameter_data_source_table_cell.append(GUI_parameter_variables_menu);
    
    
    
          
    
    
    
          var variableTitle = "";
    
                for(var i = 0; i < newParameterObj.variables.table.rows.length; i++){
    
    
                  
    
                  if(newParameterObj.variables.table.rows[i][0] == "variable")
                  {
    
                    $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu').append($('<option>', { 
                      value: newParameterObj.variables.table.rows[i],
                      text : newParameterObj.variables.table.rows[i][1] + " ("+newParameterObj.variables.table.rows[i][3]+")",
                      title : newParameterObj.variables.table.rows[i][1]
                    }));
    
                    //console.log(datasetsRows[i]);
    
                    $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:last').data('value', newParameterObj.variables.table.rows[i]);
    
                    variableTitle = "variable name : " + newParameterObj.variables.table.rows[i][1];
    
                  }
    
    
                  else if (newParameterObj.variables.table.rows[i][0] == "attribute"){
    
                    variableTitle += "\nattribute : "+ newParameterObj.variables.table.rows[i][2]+" | type : " + newParameterObj.variables.table.rows[i][3] + " | value : " + newParameterObj.variables.table.rows[i][4];
    
                  }
    
                  if(newParameterObj.variables.table.rows[(i+1)] == null || newParameterObj.variables.table.rows[(i+1)][0] == "variable")
                    $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:last').prop('title', variableTitle);
    
                }
    
    
    
    
    
    
    
    
          //console.log(newParameterObj);
    
          if(newParameterObj.variable != null){
    
            var variableFound = false;
    
            $(GUI_parameter_variables_menu)[0][0].selected = false;
    
            var variableTitle = "";
    
            for(var i = 0; i < newParameterObj.variables.table.rows.length; i++){
    
              //console.log(newParameterObj.variables.table.rows[i]);
    
              
              if(newParameterObj.variables.table.rows[i][0] == "variable"){
    
                GUI_parameter_variables_menu_option = document.createElement("option");
    
                GUI_parameter_variables_menu_option.value = newParameterObj.variables.table.rows[i];
    
                $(GUI_parameter_variables_menu_option).data('value',newParameterObj.variables.table.rows[i])
    
    
    
                //console.log(newParameterObj.variables.rows[i]);
                //console.log(arraysEqual(newParameterObj.variables.rows[i], newParameterObj.variable));
    
    
                if(arraysEqual(newParameterObj.variables.table.rows[i], newParameterObj.variable)){
    
                  //console.log("true");
                  GUI_parameter_variables_menu_option.selected = true;
                  variableFound = true;
    
                }
    
                //console.log(newParameterObj.variables.table.rows[i]);
    
                //GUI_parameter_variables_menu_option.value = newParameterObj.variables.table.rows[i];
    
                //$("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:last').val(newParameterObj.variables.table.rows[i]);
    
                //console.log($(GUI_parameter_variables_menu_option).data('value'));
    
    
                 
                
                variableTitle = "variable name : " + newParameterObj.variables.table.rows[i][1];
              }
    
              else if (newParameterObj.variables.table.rows[i][0] == "attribute"){
    
                variableTitle += "\nattribute : "+ newParameterObj.variables.table.rows[i][2]+" | type : " + newParameterObj.variables.table.rows[i][3] + " | value : " + newParameterObj.variables.table.rows[i][4];
    
              }
    
              if(newParameterObj.variables.table.rows[(i+1)] == null || newParameterObj.variables.table.rows[(i+1)][0] == "variable"){
    
                GUI_parameter_variables_menu_option.title = variableTitle;
    
                var unit = "";
    
                for(var j = 0; j < newParameterObj.variables.table.rows.length; j++){
    
                  if(newParameterObj.variables.table.rows[j][1] == newParameterObj.variables.table.rows[i][1] && newParameterObj.variables.table.rows[j][0] == "attribute" && newParameterObj.variables.table.rows[j][2] == "units"){
    
                    unit = newParameterObj.variables.table.rows[j][4];
                    break;
                  }
    
                }
    
    
                GUI_parameter_variables_menu_option.text = newParameterObj.variables.table.rows[i][1] + " (" + unit + ")";
    
                GUI_parameter_variables_menu.add(GUI_parameter_variables_menu_option); 
    
              }
    
    
            }
    
    
          }
    
    
          
    
    
          $( GUI_parameter_variables_menu ).selectmenu();
    
          $(GUI_parameter_variables_menu).selectmenu().selectmenu("menuWidget").css("height","420px");
    
    
          $(GUI_parameter_variables_menu).on('selectmenuchange', function(ui) {
    
    
    
            newParameterObj.baseURL = $(GUI_parameter_datasets_menu).find("option:selected").data('value')[18]+".json?";
    
            //parameterObj.name = $(this).find("option:selected").data('value')[1];
    
            //console.log($(this).find("option:selected"));
    
            newParameterObj.variable = $(this).find("option:selected").data('value');
    
            //console.log($("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_variables_menu option:selected').data('value'));
    
            //console.log(newParameterObj);
            //console.log($(this).find("option:selected"));
    
            newParameterObj.parameter_bounds = [
            $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_bounds_start_input').val(),
            $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_bounds_stride_input').val(),
            $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_bounds_end_input').val()
          ];
    
          newParameterObj.bounding_box = [ 
            [ $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Z_bounds_start_input').val() , $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Z_bounds_end_input').val(), $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Z_bounds_stride_input').val() ] , 
            [ $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_X_bounds_start_input').val() , $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_X_bounds_end_input').val(), $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_X_bounds_stride_input').val() ] , 
            [ $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Y_bounds_start_input').val() , $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Y_bounds_end_input').val(), $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Y_bounds_stride_input').val() ] ];
    
            newParameterObj.dateRange = [
            $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_start').val(),
            $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_end').val(),
            $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_stride').val()
          ];
    
            //console.log($(GUI_parameter_datasets_menu).find("option:selected").data('value'));
    
            newParameterObj.dataset = $(GUI_parameter_datasets_menu).find("option:selected").data('value');
    
    
            newParameterObj.queryString = newParameterObj.variable[1] + "[(" + newParameterObj.dateRange[0] + "):" + newParameterObj.dateRange[2] + ":(" + newParameterObj.dateRange[1] + 
                                                            ")][(" + newParameterObj.bounding_box[2][0] + "):" + newParameterObj.bounding_box[2][2] + ":(" + newParameterObj.bounding_box[2][1] + 
                                                            ")][(" + newParameterObj.bounding_box[0][0] + "):" + newParameterObj.bounding_box[0][2] + ":(" + newParameterObj.bounding_box[0][1] + 
                                                            ")][(" + newParameterObj.bounding_box[1][0] + "):" + newParameterObj.bounding_box[1][2] + ":(" + newParameterObj.bounding_box[1][1] + ")]";
    
            //queryString = variableName + "[(2013-03-22):100:(2013-03-22)][(depth_start):1:(depth_end)][(lat_start):10:(lat_end)][(long_start):10:(long_end)]";
    
            //var parameter = $(this).find("option:selected").data('value');
            //console.log(newParameterObj.baseURL+newParameterObj.queryString);
    
            $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_URL_field').html(newParameterObj.baseURL+newParameterObj.queryString);
    
            //console.log(parameterObj);
    
            /*
            newParameterObj.color_preset = [];
    
            for(var i = 0; i < GUI_parameter_gradient.handlers.length; i++)
            {
              newParameterObj.color_preset.push([GUI_parameter_gradient.handlers[i].position, GUI_parameter_gradient.handlers[i].color]);
              //console.log(GUI_parameter_gradient.handlers[i]);
    
            }
            */
    
    
            //saveParameter(JSON.stringify(newParameterObj, null, 2), newParameterObj.name+'.c3gp', 'text/plain');
            //saveParameter(JSON.stringify(parameterObj), parameterObj.name+'.c3gp', 'text/plain');
    
    
          });
         
    
    
    
    
    
    
    
          GUI_parameter_data_source_table_cell = GUI_parameter_data_source_table_row.insertCell(-1);
    
          GUI_parameter_data_source_table_cell.style.width = "500px";
    
    
          $(GUI_parameter_settings_container).append(GUI_parameter_data_source_table);
    
    
    
          $(GUI_parameter_variables_menu).on('selectmenuchange', function() {
    
            //console.log($("#"+GUI_parameter_variables_menu.id+" option:selected").data('value'));
    /*
            const JSONAddress = $(GUI_parameter_datasets_menu).val()+'.json';
    
            //console.log(JSONAddress);
    
            GUI_parameter_URL_field.innerHTML = JSONAddress;
    
            const selectedOptionText = $("#"+GUI_parameter_datasets_menu.id+" option:selected").text();
    
            
    
            $.ajax({
              dataType: "json",
              type: "POST",
              url: "get_ERDDAP_JSON.php",
              data:{ address: JSONAddress },
              beforeSend: function(){
    
                $( waitParametersDialog ).dialog( "option", "title", "Connecting to " + selectedOptionText );
    
                $(waitParametersDialog).dialog('open').html("<span class='pleaseWaitMessage'>Retrieving parameters list from <strong>" + selectedOptionText + "</strong> ...</span>");
             }, 
              success: function(data){
                  //console.log($("#" + id + '_parameter_'+ timestamp +'_datasets_menu'));
    
                // flush menu
    
                $("#" + id + '_parameter_'+ timestamp +'_parameters_menu').find('option').not(':first').remove();
    
                const datasetsRows = data.table.rows;
    
                console.log(datasetsRows);
    
                
                var oldParamName = "";
    
                for(var i = 0; i < datasetsRows.length; i++){
    
                  var paramName = datasetsRows[i][1];
    
    
                  if(paramName == oldParamName)
                  {
    
                    $("#" + id + '_parameter_'+ timestamp +'_parameters_menu option:last').prop('title', $("#" + id + '_parameter_'+ timestamp +'_parameters_menu option:last').prop('title') + "\nattribute : "+ datasetsRows[i][2]+" | type : " + datasetsRows[i][3] + " | value : " + datasetsRows[i][4]);
                    //$("#" + id + '_parameter_'+ timestamp +'_parameters_menu option:last').html($("#" + id + '_parameter_'+ timestamp +'_parameters_menu option:last').html()+ "<br />attribute : "+ datasetsRows[i][2]+" | type : " + datasetsRows[i][3] + " | value : " + datasetsRows[i][4])
    
                    
    
                  }
    
                  else{
    
                    $("#" + id + '_parameter_'+ timestamp +'_parameters_menu').append($('<option>', { 
                      value: datasetsRows[i][4],
                      text : datasetsRows[i][1] + " ("+datasetsRows[i][3]+")",
                      title : datasetsRows[i][1]
                    }));
    
    
                    oldParamName = paramName;
    
                  }
    
    
                }
    
                $("#" + id + '_parameter_'+ timestamp +'_parameters_menu').selectmenu( "refresh" );
    
    
                $(waitParametersDialog).html("<span class='successMessage'><strong>"+selectedOptionText+"</strong> parameters list successfully retrieved.</span>");
    
                setTimeout("$( '#"+ id +"_parameter_"+ timestamp +"_load_parameters_wait_dialog').dialog('close');", 2000);
    
              },
              error:function(xhr, ajaxOptions, thrownError){
    
                $(waitParametersDialog).html("<span class='errorMessage'><strong>error</strong> - <strong>"+selectedOptionText+"</strong> datasets list retrieval failed.<br /><strong>reason</strong> - "+thrownError+"</span>");
    
              }
          });
    */
        });
    
              //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
              ///////// End data source
              //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
    
    



      var GUI_parameter_gradient = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_gradient');

      GUI_parameter_gradient.className = "parameter_gradient";



      
/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
///////////////// Search filters
/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////





          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// Bounding box ranges
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////

          const GUI_parameter_boundingBox = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_boundingBox');

          const GUI_parameter_boundingBox_label = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_boundingBox_label');
  
          GUI_parameter_boundingBox_label.innerHTML = "Bounding box : ";

          GUI_parameter_boundingBox.className = "parameter_boundingBox";
  
          GUI_parameter_boundingBox_label.className = "parameter_boundingBox_label";
  
          
  
          GUI_parameter_boundingBox.append(GUI_parameter_boundingBox_label);
  
          
  
          const GUI_parameter_boundingBox_table = document.createElement("table");
  
          GUI_parameter_boundingBox_table.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_boundingBox_table';
          //GUI_parameter_boundingBox_table.border = 2;
  
          GUI_parameter_boundingBox_table.className = "parameter_boundingBox_table";
  
  
  
  
          var boundingBoxTableRow = GUI_parameter_boundingBox_table.insertRow(-1); 
          var boundingBoxTableCell = boundingBoxTableRow.insertCell(-1);
          boundingBoxTableCell.colSpan = 5;

          var boundingBoxTableCell_label = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Z_bounds_label');
          boundingBoxTableCell_label.innerHTML = "Latitude : ";  
          boundingBoxTableCell_label.className = "parameter_bounds_label";
 
          boundingBoxTableCell.append(boundingBoxTableCell_label);

          boundingBoxTableCell = this.createRangeSlider(boundingBoxTableCell, newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds', 
          [
            parseFloat(newParameterObj.bounding_box[0][0]),
            parseFloat(newParameterObj.bounding_box[0][1]),
            parseFloat(newParameterObj.bounding_box[0][2])
          ], false, null);


          $(function() {
            //$("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_sliders').slider({slide: function( event, ui ) {console.log("test");}});
            Elevation.onChange(function(value) 
            {
              
              //$("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input').value = $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input').val() +1;
              //$("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input').value = $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input').val() -1;

              for(var i = 0; i < workspace.groups.length; i++)
              {
                for(var j = 0; j < workspace.groups[i].parameters.length; j++)
                {
                  //var posDepth = [workspace.groups[i].parameters[j].localPlaneYMin.constant, workspace.groups[i].parameters[j].localPlaneYMax.constant];
                  
                  //workspace.groups[i].parameters[j].localPlaneYMin.constant = (posDepth[0] / -100)*(Elevation.object.Elevation/10);
                  //workspace.groups[i].parameters[j].localPlaneYMax.constant = (posDepth[1] / -100)*(Elevation.object.Elevation/10);

                  var posDepth = [$("#"+workspace.groups[i].parameters[j].id+'_parameter_' + workspace.groups[i].parameters[j].timestamp + '_Y_bounds_start_input').val(), $("#"+workspace.groups[i].parameters[j].id+'_parameter_' + workspace.groups[i].parameters[j].timestamp + '_Y_bounds_end_input').val()];
                  workspace.groups[i].parameters[j].localPlaneYMin.constant = (posDepth[0] / -100)*(Elevation.object.Elevation/10);
                  workspace.groups[i].parameters[j].localPlaneYMax.constant = (posDepth[1] / -100)*(Elevation.object.Elevation/10);

                }

              }
              
              //var posDepth = [$("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input').val(), $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input').val()];

                
                  //newParameterObj.localPlaneYMin.constant = (posDepth[0] / -100)*(Elevation.object.Elevation/10);



                  //newParameterObj.localPlaneYMax.constant = (posDepth[1] / -100)*(Elevation.object.Elevation/10);
                  updateMesh();

            });
            

            $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_sliders').slider({
              range: true,
              step: 0.0000000001,
              min: parseFloat(newParameterObj.bounding_box[0][0]),
              max: parseFloat(newParameterObj.bounding_box[0][1]),
              values: [ parseFloat(newParameterObj.bounding_box[0][0]), parseFloat(newParameterObj.bounding_box[0][1]) ],
              slide: function( event, ui ) {
                $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_start_input' ).val( ui.values[ 0 ] );
                $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_end_input' ).val( ui.values[ 1 ] );
                newParameterObj.range_size = diff (parseFloat($( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_start_input' ).val()), parseFloat($( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_end_input' ).val()));
    
                var minLat = geo2World([ui.values[ 0 ], 0.0]);
                var maxLat = geo2World([ui.values[ 1 ], 0.0]);

                if(ui.handleIndex == 0)
                {

                  //console.log(minLat[0]);
                  //console.log(maxLat[0]);

                  newParameterObj.localPlaneZMin.constant = minLat[0];


                  const clippingPlanes = [
                    newParameterObj.localPlaneXMin,
                    newParameterObj.localPlaneXMax,
                    newParameterObj.localPlaneYMin,
                    newParameterObj.localPlaneYMax,
                    newParameterObj.localPlaneZMin,
                    newParameterObj.localPlaneZMax
                  ];

                  //currentObject.material.clippingPlanes = clippingPlanes;
                  //currentObject.material.needsUpdate = true;

                }

                else if(ui.handleIndex == 1)
                {

                  //console.log(minLat[0]);
                  //console.log((-maxLat[0]));
                  newParameterObj.localPlaneZMax.constant = -maxLat[0];


                  const clippingPlanes = [
                    newParameterObj.localPlaneXMin,
                    newParameterObj.localPlaneXMax,
                    newParameterObj.localPlaneYMin,
                    newParameterObj.localPlaneYMax,
                    newParameterObj.localPlaneZMin,
                    newParameterObj.localPlaneZMax
                  ];

                  if(newParameterObj.meshType === "meshGrid" )
                  {
                    window['depth_material'].uniforms.clippingPlanes.value = clippingPlanes;
                    window['depth_material'].uniforms.clippingPlanes.value.needsUpdate = true; 
                  }

                  
                


                  //currentObject.material.clippingPlanes = clippingPlanes;
                  //currentObject.material.needsUpdate = true;

                  //console.log("currentObject");
                  //console.log(currentObject);

                }
    
                //currentComponent.updateQueryString(masterID[0] + "_" + masterID[1] + "_" + masterID[2]);
    
                //console.log(currentComponent);
    
                //newParameterObj.localPlaneXMin.constant
    
                //console.log("test");
    
              }
            });
            $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_start_input' ).val( $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_sliders').slider( "values", 0 ));
            $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_end_input' ).val( $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Z_bounds_sliders').slider( "values", 1 ));

          });

 
  
          boundingBoxTableRow = GUI_parameter_boundingBox_table.insertRow(-1); 
          boundingBoxTableCell = boundingBoxTableRow.insertCell(-1); 
          boundingBoxTableCell.colSpan = 5;        
          boundingBoxTableCell.style.height = 6 + "px";




          boundingBoxTableRow = GUI_parameter_boundingBox_table.insertRow(-1); 
          var boundingBoxTableCell = boundingBoxTableRow.insertCell(-1);
          boundingBoxTableCell.colSpan = 5;

          boundingBoxTableCell_label = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_X_bounds_label');
          boundingBoxTableCell_label.innerHTML = "Longitude : ";  
          boundingBoxTableCell_label.className = "parameter_bounds_label";
 
          boundingBoxTableCell.append(boundingBoxTableCell_label);

          boundingBoxTableCell = this.createRangeSlider(boundingBoxTableCell, newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds', 
          [
            parseFloat(newParameterObj.bounding_box[1][0]),
            parseFloat(newParameterObj.bounding_box[1][1]),
            parseFloat(newParameterObj.bounding_box[1][2])
          ], false, null);

          //$(newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_sliders').slider({slide: function( event, ui ) {console.log("test");}});

          $(function() {
            //$("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_sliders').slider({slide: function( event, ui ) {console.log("test");}});


            $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_sliders').slider({
              range: true,
              step: 0.0000000001,
              min: parseFloat(newParameterObj.bounding_box[1][0]),
              max: parseFloat(newParameterObj.bounding_box[1][1]),
              values: [ parseFloat(newParameterObj.bounding_box[1][0]), parseFloat(newParameterObj.bounding_box[1][1]) ],
              slide: function( event, ui ) {
                $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_start_input' ).val( ui.values[ 0 ] );
                $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_end_input' ).val( ui.values[ 1 ] );
                newParameterObj.range_size = diff (parseFloat($( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_start_input' ).val()), parseFloat($( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_end_input' ).val()));

    
                var minLong = geo2World([0.0, ui.values[ 0 ]]);
                var maxLong = geo2World([0.0, ui.values[ 1 ]]);

                /*console.log("minLong");
                console.log(minLong);
                console.log("maxLong");
                console.log(maxLong);*/

                if(ui.handleIndex == 0)
                {

                  //console.log(minLong[1]);
                  //console.log(maxLat[0]);

                  newParameterObj.localPlaneXMin.constant = -minLong[1];

                  const clippingPlanes = [
                    newParameterObj.localPlaneXMin,
                    newParameterObj.localPlaneXMax,
                    newParameterObj.localPlaneYMin,
                    newParameterObj.localPlaneYMax,
                    newParameterObj.localPlaneZMin,
                    newParameterObj.localPlaneZMax
                  ];

                  //currentObject.material.clippingPlanes = clippingPlanes;
                  //currentObject.material.needsUpdate = true;

                }

                else if(ui.handleIndex == 1)
                {

                  //console.log(minLat[0]);
                  //console.log((-maxLong[1]));
                  newParameterObj.localPlaneXMax.constant = maxLong[1];

                  const clippingPlanes = [
                    newParameterObj.localPlaneXMin,
                    newParameterObj.localPlaneXMax,
                    newParameterObj.localPlaneYMin,
                    newParameterObj.localPlaneYMax,
                    newParameterObj.localPlaneZMin,
                    newParameterObj.localPlaneZMax
                  ];

                  //currentObject.material.clippingPlanes = clippingPlanes;
                  //currentObject.material.needsUpdate = true;

                }

                if(newParameterObj.meshType === "meshGrid" )
                {
                  window['depth_material'].uniforms.clippingPlanes.value = clippingPlanes;
                  window['depth_material'].uniforms.clippingPlanes.value.needsUpdate = true; 
                }
    
                //currentComponent.updateQueryString(masterID[0] + "_" + masterID[1] + "_" + masterID[2]);
    
                //console.log(currentComponent);
    
                //newParameterObj.localPlaneXMin.constant
    
                //console.log("test");
    
              }
            });
            $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_start_input' ).val( $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_sliders').slider( "values", 0 ));
            $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_end_input' ).val( $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_sliders').slider( "values", 1 ));

          });
  
          //newParameterObj.localPlaneXMin.constant
          
  
          boundingBoxTableRow = GUI_parameter_boundingBox_table.insertRow(-1);
          boundingBoxTableCell = boundingBoxTableRow.insertCell(-1);
          boundingBoxTableCell.colSpan = 5;        
          boundingBoxTableCell.style.height = 6 + "px";


          boundingBoxTableRow = GUI_parameter_boundingBox_table.insertRow(-1); 
          boundingBoxTableCell = boundingBoxTableRow.insertCell(-1);
          boundingBoxTableCell.colSpan = 5;

          boundingBoxTableCell_label = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Y_bounds_label');
          boundingBoxTableCell_label.innerHTML = "Depth : ";  
          boundingBoxTableCell_label.className = "parameter_bounds_label";
 
          boundingBoxTableCell.append(boundingBoxTableCell_label);

          boundingBoxTableCell = this.createRangeSlider(boundingBoxTableCell, newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds', 
          [
            parseFloat(newParameterObj.bounding_box[2][0]),
            parseFloat(newParameterObj.bounding_box[2][1]),
            parseFloat(newParameterObj.bounding_box[2][2])
          ], false, null);


          $(function() {
            //$("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_X_bounds_sliders').slider({slide: function( event, ui ) {console.log("test");}});


            $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_sliders').slider({
              range: true,
              step: 0.0000000001,
              min: parseFloat(newParameterObj.bounding_box[2][0]),
              max: parseFloat(newParameterObj.bounding_box[2][1]),
              values: [ parseFloat(newParameterObj.bounding_box[2][0]), parseFloat(newParameterObj.bounding_box[2][1]) ],
              slide: function( event, ui ) {
                $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input' ).val( ui.values[ 0 ] );
                $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input' ).val( ui.values[ 1 ] );
                newParameterObj.range_size = diff (parseFloat($( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input' ).val()), parseFloat($( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input' ).val()));
    
                var posDepth = [ui.values[ 0 ], ui.values[ 1 ]];

                if(ui.handleIndex == 0)
                {


                  newParameterObj.localPlaneYMin.constant = (posDepth[0] / -100)*(Elevation.object.Elevation/10);

                  const clippingPlanes = [
                    newParameterObj.localPlaneXMin,
                    newParameterObj.localPlaneXMax,
                    newParameterObj.localPlaneYMin,
                    newParameterObj.localPlaneYMax,
                    newParameterObj.localPlaneZMin,
                    newParameterObj.localPlaneZMax
                  ];

                  //currentObject.material.clippingPlanes = clippingPlanes;
                  //currentObject.material.needsUpdate = true;

                  //newParameterObj.localPlaneYMin.translate(new THREE.Vector3(0 ,posDepth[0] / -100, 0));

                  //console.log(posDepth[0]);

                }

                else if(ui.handleIndex == 1)
                {


                  newParameterObj.localPlaneYMax.constant = (posDepth[1] / 100)*(Elevation.object.Elevation/10);

                  const clippingPlanes = [
                    newParameterObj.localPlaneXMin,
                    newParameterObj.localPlaneXMax,
                    newParameterObj.localPlaneYMin,
                    newParameterObj.localPlaneYMax,
                    newParameterObj.localPlaneZMin,
                    newParameterObj.localPlaneZMax
                  ];

                  //currentObject.material.clippingPlanes = clippingPlanes;
                  //currentObject.material.needsUpdate = true;

                

                }

                if(newParameterObj.meshType === "meshGrid" )
                {
                  window['depth_material'].uniforms.clippingPlanes.value = clippingPlanes;
                  window['depth_material'].uniforms.clippingPlanes.value.needsUpdate = true; 
                }
    
                //currentComponent.updateQueryString(masterID[0] + "_" + masterID[1] + "_" + masterID[2]);
    
                //console.log(currentComponent);
    
                //newParameterObj.localPlaneXMin.constant
    
                //console.log("test");
    
              }
            });
            $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input' ).val( $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_sliders').slider( "values", 0 ));
            $( "#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input' ).val( $("#"+newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_Y_bounds_sliders').slider( "values", 1 ));

          });



          $(function() {
            var input = $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Z_bounds_start_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Z_bounds_stride_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Z_bounds_end_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_X_bounds_start_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_X_bounds_stride_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_X_bounds_end_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Y_bounds_start_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Y_bounds_stride_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_Y_bounds_end_input'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_start'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_stride'
             + ", #" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_end');

            //console.log(Y_start_input.val());
  
            input.change(event=> {
  

              //console.log(id + '_parameter_'+ timestamp);
              currentComponent.updateQueryString(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp);
  
            });
          });


  

          GUI_parameter_boundingBox.append(GUI_parameter_boundingBox_table);  
          GUI_parameter_settings_container.append(GUI_parameter_boundingBox);

          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// End bounding box ranges
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////


          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// Date range
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////


          const GUI_parameter_dateRange = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange');
          const dateTable = document.createElement("table");
          dateTable.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_table';
  
          GUI_parameter_dateRange.className = "parameter_dateRange";
          dateTable.className = "parameter_dateRange_table";
  
          var dateTableRow = dateTable.insertRow(-1);
  
          var dateRangeLabelStart = dateTableRow.insertCell(-1);
  
          dateRangeLabelStart.className = "parameter_dateRange_cell";
  
          dateRangeLabelStart.innerHTML = "Start date : ";
  
          var datePickerCellStart = dateTableRow.insertCell(-1);
  
          datePickerCellStart.className = "parameter_datePicker_cell";
  
          const datePickerInputStart = document.createElement("input");
  
          datePickerInputStart.type = "text";
          datePickerInputStart.size = 15;
          datePickerInputStart.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_start';
          datePickerInputStart.value = newParameterObj.dateRange[0];
          datePickerInputStart.className = "parameter_dateRange_input";
  
          datePickerCellStart.append(datePickerInputStart);
  
          $( datePickerInputStart ).datepicker({dateFormat: 'yy-mm-dd'});
  
          var separatorCell = dateTableRow.insertCell(-1);
  
          separatorCell.className = "parameter_dateRange_cell_separator";
  
          var dateRangeLabelEnd = dateTableRow.insertCell(-1);
  
          dateRangeLabelEnd.className = "parameter_dateRange_cell";
  
          dateRangeLabelEnd.innerHTML = "End date : ";
  
  
          var datePickerCellEnd = dateTableRow.insertCell(-1);
  
          datePickerCellEnd.className = "parameter_datePicker_cell";
  
          const datePickerInputEnd = document.createElement("input");
  
          datePickerInputEnd.type = "text";
          datePickerInputEnd.size = 15;
          datePickerInputEnd.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_end';
          datePickerInputEnd.value = newParameterObj.dateRange[1];
          datePickerInputEnd.className = "parameter_dateRange_input";
  
          datePickerCellEnd.append(datePickerInputEnd);

  
          $( datePickerInputEnd ).datepicker({dateFormat: 'yy-mm-dd'});





          separatorCell = dateTableRow.insertCell(-1);
  
          separatorCell.className = "parameter_dateRange_cell_separator";
  
          var dateRangeLabelStride = dateTableRow.insertCell(-1);
  
          dateRangeLabelStride.className = "parameter_dateRange_cell";
  
          dateRangeLabelStride.innerHTML = "stride / step : ";
  
  
          var datePickerCellStride = dateTableRow.insertCell(-1);
  
          datePickerCellStride.className = "parameter_datePicker_cell";
  
          const datePickerInputStride = document.createElement("input");
  
          datePickerInputStride.type = "text";
          datePickerInputStride.size = 15;
          datePickerInputStride.id = newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_dateRange_stride';
          datePickerInputStride.value = newParameterObj.dateRange[2];
          datePickerInputStride.className = "parameter_dateRange_input";
  
          datePickerCellStride.append(datePickerInputStride);



  
          GUI_parameter_dateRange.append(dateTable);
  
          GUI_parameter_settings_container.append(GUI_parameter_dateRange);


          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// End date range
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////


          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// Variable bounds
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////


          var GUI_parameter_bounds = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_bounds');

          const GUI_parameter_bounds_label = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_bounds_label');
    
          GUI_parameter_bounds_label.innerHTML = "Variable bounds : ";

          GUI_parameter_bounds.className = "parameter_bounds";
    
          GUI_parameter_bounds_label.className = "parameter_bounds_label";
    
          GUI_parameter_bounds.append(GUI_parameter_bounds_label);
    
          




      //$(function() {});
      
        $(GUI_parameter_settings_container).append(GUI_parameter_gradient).ready(event => {
          //parameter_gradient = this.createParameterGradient(GUI_parameter_gradient.id, parameter_gradient_dir, parameter_bounds, unit, range_size, color_preset);
          //console.log("GUI_parameter_gradient");
         //console.log(GUI_parameter_gradient);

         //console.log("newParameterObj.color_preset");
  
         //console.log(newParameterObj.color_preset);
         GUI_parameter_gradient = this.createParameterGradient(GUI_parameter_gradient.id, newParameterObj.parameter_gradient_dir, newParameterObj.parameter_bounds, newParameterObj.unit, newParameterObj.range_size, newParameterObj.color_preset);


        currentParameter.gradientObj = GUI_parameter_gradient;
        newParameterObj.gradientObj = GUI_parameter_gradient;


         var gradient_canvas = document.createElement( 'canvas' );
         gradient_canvas.id = newParameterObj.id +'_gradient_canvas';
         gradient_canvas.width = 512;
         gradient_canvas.height = 50;


       var context = gradient_canvas.getContext( '2d' );
       context.rect( 0, 0, 512, 50 );
       var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );
 
       for(var i = 0; i < GUI_parameter_gradient.handlers.length; i++)

       {

        
           canvasGradient.addColorStop(GUI_parameter_gradient.handlers[i].position / 100, GUI_parameter_gradient.handlers[i].color);
       }

         context.fillStyle = canvasGradient;
         context.fill();

         if(newParameterObj.hasData){
          $("#gradientDiv").append(gradient_canvas);
         }



         if(newParameterObj.hasData)
         {
          newParameterObj = this.renderData(newParameterObj);
           
         }
         else
         {
          newParameterObj.dataObject = [];
        }

    /*
         GUI_parameter_gradient.on('change', (event) => {


          //console.log(GUI_parameter_gradient);

          currentObject = newParameterObj.objectGroup;


          // Check the event object for properties that indicate the changed parameter
        //const changedControl = event.control; // Replace with the appropriate property name

        // Access the associated parameter
       // const associatedParameter = changedControl.parameter; // Replace with the appropriate property or method

        // Perform actions based on the associated parameter
        //console.log('Changed parameter:', associatedParameter);

          //console.log('Event object:', event);

          currentParameter.gradientObj = GUI_parameter_gradient;


          
          
          //console.log(updatedValue);
        
          if(newParameterObj.hasData){

            if(newParameterObj.meshType === "gridMesh"){

              var canvas = document.getElementById( 'depth_gradient_canvas' );
              canvas.width = 512;
              canvas.height = 50;
              var context = canvas.getContext( '2d' );
              context.rect( 0, 0, 512, 50 );
              var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );


              for(var i = 0; i < GUI_parameter_gradient.handlers.length; i++)
              {
      
                  canvasGradient.addColorStop(GUI_parameter_gradient.handlers[i].position / 100, GUI_parameter_gradient.handlers[i].color);
              }

              context.fillStyle = canvasGradient;
              context.fill();


              window['depth_gradientTexture'] = new THREE.Texture(canvas);
              window['depth_material'].uniforms.gradientTexture.value.needsUpdate = true;

              // Create a new texture
              var newTexture = window['depth_gradientTexture'];
              newTexture.needsUpdate = true; // Ensure the texture is updated

            }

            else if(newParameterObj.meshType === "voxels"){

              var canvas = gradient_canvas;
              canvas.width = 512;
              canvas.height = 50;
              var context = canvas.getContext( '2d' );
              context.rect( 0, 0, 512, 50 );
              var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );

              newParameterObj.color_preset = [];

              //currentParameter.gradientObj = GUI_parameter_gradient;


              for(var i = 0; i < currentParameter.gradientObj.handlers.length; i++)
              {
      
                  canvasGradient.addColorStop(currentParameter.gradientObj.handlers[i].position / 100, currentParameter.gradientObj.handlers[i].color);
                  newParameterObj.color_preset.push([currentParameter.gradientObj.handlers[i].position, currentParameter.gradientObj.handlers[i].color]);
              }

              context.fillStyle = canvasGradient;
              context.fill();


              var newTexture = new THREE.Texture(canvas);
              newTexture.needsUpdate = true; // Ensure the texture is updated

              // Assuming currentObject has a material with a texture


              for(var i = 0; i < allSceneObjects.length;i++){

                if(allSceneObjects[i][0] === newParameterObj.group_id && newParameterObj.objectGroup.uuid === allSceneObjects[i][1])
                {
                  currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
                  newParameterObj.objectGroup = currentObject;
  
                  break;
                }
              }

            for(var i = 0; i < newParameterObj.objectGroup.children.length; i++ )
            {
              

              newParameterObj.objectGroup.children[i].material.map = newTexture;

              newParameterObj.objectGroup.children[i].material.needsUpdate = true;
            }

            newParameterObj.gradientMaterial.map = newParameterObj.gradientTexture;
            newParameterObj.gradientTexture.needsUpdate = true;
            newParameterObj.gradientMaterial.needsUpdate = true;



//console.log("GUI_parameter_gradient");
//console.log(GUI_parameter_gradient);

              newParameterObj.gradientObj = GUI_parameter_gradient;
              //window[newParameterObj.id +'_gradient_canvas'].uniforms.gradientTexture.value.needsUpdate = true;

              // Create a new texture
              //var newTexture = window[newParameterObj.id +'_gradient_canvas'];
              //newTexture.needsUpdate = true; // Ensure the texture is updated

            }

            // Access the ShaderMaterial
            //var shaderMaterial = currentObject.material;

            // Access the uniforms object
            //var uniforms = shaderMaterial.uniforms;

            // Update the "gradientTexture" uniform with the new texture
            //uniforms.gradientTexture.value = newTexture;
            //newParameterObj.meshObject.materials[0].uniforms.gradientTexture.value.needsUpdate = true;

          }
        
        
        
        
        
        
        });
        */

         //newParameterObj.gradientObj = GUI_parameter_gradient;

          //console.log("newParameterObj from load");
          //console.log(newParameterObj);
            //parameterObj.gradientObj = GUI_parameter_gradient;
            
    
            GUI_parameter_bounds = this.createRangeSlider(GUI_parameter_bounds, newParameterObj.id+'_parameter_' + newParameterObj.timestamp + '_bounds', newParameterObj.parameter_bounds, true, GUI_parameter_gradient);
    
            //console.log(GUI_parameter_gradient);
    
            $( GUI_parameter_data_source_table ).after( GUI_parameter_bounds );
            //$(GUI_parameter_gradient_container).append(GUI_parameter_bounds);
          

          
        });
      


      

        var GUI_parameter_opacity_label = document.createElement("div");

        GUI_parameter_opacity_label.className = 'parameter_opacity_label';
      
        GUI_parameter_opacity_label.innerHTML = "Opacity";

        GUI_parameter_settings_container.append(GUI_parameter_opacity_label);

        var GUI_opacity_slider = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_opacity');

        var GUI_opacity_slider_handle = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_opacity_handle');

        GUI_opacity_slider_handle.className ='ui-slider-handle';

        GUI_opacity_slider.append(GUI_opacity_slider_handle);

        $(GUI_parameter_settings_container).append(GUI_opacity_slider).ready(event => {

          var handle = $( '#'+newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_opacity_handle' );

          handle.css('width', '3em');
          handle.css('height', '1.6em');
          handle.css('top', '50%');
          handle.css('margin-top', '-.8em');
          handle.css('text-align', 'center');
          handle.css('line-height', '1.6em');


          $( GUI_opacity_slider ).slider({create: function() {
            handle.text( $( this ).slider( "value" ) +' %');
          },
          slide: function( event, ui ) {
            handle.text( ui.value +' %' );

            //newParameterObj.group_id

            //var foundObject = featuresScene.getObjectByProperty( 'uuid' , newParameterObj.objectGroup.uuid);


            //currentObject = foundObject;

            //console.log(allSceneObjects);
            //console.log(featuresScene);

            for(var i = 0; i < allSceneObjects.length;i++){

              if(allSceneObjects[i][0] === newParameterObj.group_id && newParameterObj.objectGroup.uuid === allSceneObjects[i][1])
              {
                currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);

                break;
              }
            }


            for(var i = 0; i < currentObject.children.length; i++ )
            {
              currentObject.children[i].material.opacity = ui.value / 100;

              currentObject.children[i].material.needsUpdate = true;
            }



            
            //console.log(newParameterObj);
          },value: 100});

          

        });



          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// End variable bounds
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////



        var GUI_parameter_URL_field_label = document.createElement("div");

        GUI_parameter_URL_field_label.className = 'parameter_URL_field_label';

        GUI_parameter_URL_field_label.innerHTML = "URL value";

        GUI_parameter_settings_container.append(GUI_parameter_URL_field_label);

        var GUI_parameter_URL_field = this.newDIV(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_URL_field');

        GUI_parameter_URL_field.className = 'parameter_URL_field';

        GUI_parameter_URL_field.innerHTML = 'http://ciesm.org/';



        GUI_parameter_settings_container.append(GUI_parameter_URL_field);



              //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// Load parameter
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////


          var GUI_parameter_load_button = document.createElement("div");

          GUI_parameter_load_button.className = "parameter_load_button";

          //GUI_parameter_render_button.setAttribute('content', 'Render button');
          //GUI_parameter_render_button.setAttribute('class', 'parameter_render_button ui-button ui-widget ui-corner-all');  
          GUI_parameter_load_button.innerHTML = 'Load parameter';

          var GUI_parameter_load_file_input = document.createElement("input");

          GUI_parameter_load_file_input.type = "file";

          GUI_parameter_load_file_input.style.display = "none";

          GUI_parameter_load_file_input.accept = ".c3gp";

          GUI_parameter_load_button.append(GUI_parameter_load_file_input);

        GUI_parameter_settings_container.append(GUI_parameter_load_button);

        var loadParameterObj = {};

        GUI_parameter_load_button.onclick = event => {

          GUI_parameter_load_file_input.click();

        };
          
          GUI_parameter_load_file_input.addEventListener("change", function(event) {

            //console.log(event.target.tagName);
            event.stopPropagation();
            event.preventDefault();

            const selectedFile = event.target.files[0];
      
            if (selectedFile) {

              //console.log(selectedFile);
              const allowedFileExtension = ".c3gp";

              // Check if the selected file is a C3GP JSON file.
              if (selectedFile.name.endsWith(allowedFileExtension)) {
                const reader = new FileReader();
                
                // Add an event listener to handle when the file is loaded.
                reader.onload = function(e) {

                  event.stopPropagation();
                  event.preventDefault();

                  //console.log(event.target.tagName);

                  try {
                    // Parse the JSON content and store it in a JavaScript variable.
                    loadParameterObj = JSON.parse(e.target.result);

                    //console.log("parameter_handler.id : " + parameter_handler.id);

                    $('#' + parameter_handler.id).remove();

                    

                    //var newMesh = new THREE.Mesh(newParameterObj.meshObject.geometries,newParameterObj.meshObject.materials);

                    

                    

                    if(loadParameterObj.meshType === "voxels")
                    {
                      //const loader = new THREE.ObjectLoader();

                      //console.log("=========================================================loadParameterObj.objectGroup");
                      //console.log(loadParameterObj.objectGroup);


                      //const loader = new THREE.ObjectLoader();

                      //currentObject = loader.parse( loadParameterObj.meshObject );

                      /*

                      const parameterRenderObj = loadParameterObj;

                      parameterRenderObj.gradientObj = GUI_parameter_gradient;

                      parameterRenderObj.color_preset = [];
            
                      for(var i = 0; i < GUI_parameter_gradient.handlers.length; i++)
                      {
                        parameterRenderObj.color_preset.push([GUI_parameter_gradient.handlers[i].position, GUI_parameter_gradient.handlers[i].color]);
                        //console.log(GUI_parameter_gradient.handlers[i]);
            
                      }
*/


                      /*currentObject = loader.parse( loadParameterObj.objectGroup, (parsedObject) => {
                        // This callback is executed when parsing is complete

                        currentObject = parsedObject;
                    
                        // Now, you can manipulate the materials and other properties of currentObject
                        //parsedObject.material.needsUpdate = true; // Update the material
                    
                        // Perform other operations on currentObject as needed
                      });
                      */

                      //console.log("-----------------------------------------GUI_parameter_gradient");

                      //console.log(GUI_parameter_gradient);

                      //featuresScene.add(currentObject);

                      //currentObject.material.needsUpdate = true;

                      //console.log("....................................currentObject");

                      //console.log(currentObject);

                      //currentObject.geometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

                      //currentObject.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(loadParameterObj.geometry.position), 3));


                      //geometry.computeFaceNormals();
                      //currentObject.geometry.computeVertexNormals();

                      

                    }
                    else{
/*
                      var loader = new THREE.ObjectLoader();

                      currentObject = loader.parse( loadParameterObj.meshObject );

                      currentObject.geometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

                      currentObject.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(loadParameterObj.geometry.position), 3));

                      //const parameterRenderObj = loadParameterObj;

                      //parameterRenderObj.gradientObj = GUI_parameter_gradient;

                      loadParameterObj.color_preset = [];
            
                      for(var i = 0; i < loadParameterObj.gradientObj.handlers.length; i++)
                      {
                        loadParameterObj.color_preset.push([loadParameterObj.gradientObj.handlers[i].position, loadParameterObj.gradientObj.handlers[i].color]);
                        //console.log(GUI_parameter_gradient.handlers[i]);
            
                      }

                      //loadParameterObj = currentComponent.renderObjMaterialSetup(parameterRenderObj);
                      

                      //generateHeight();
                      //generateBatchHeight(TranslationStep);

                      //geometry.computeFaceNormals();
                      currentObject.geometry.computeVertexNormals();

                      scene.add(currentObject);*/

                    }

                    //console.log("--------------------------------------------The loadParameterObj");
                    //console.log(loadParameterObj);
          
                    mainGUI.createParameter(loadParameterObj);
          
                              
                    

                    
/*
          try{

            parameterRenderObj = Object.create(newParameterObj);

          }
          catch(e){
            console.log(e);
          }
*/
          

          //console.log($(GUI_parameter_datasets_menu).find("option:selected").data('value').dataset.griddap);

          //console.log(parameterRenderObj);



          



                    //console.log(newParameterObj.meshObject);

                    //var loader = new THREE.ObjectLoader();

                    //var meshData = JSON.parse(newParameterObj.meshObject);

                    //var newMesh = loader.parse(meshData);



                    //var loader = new THREE.ObjectLoader();
                    //loader.parse(JSON.parse(newParameterObj.meshObject), function (object) {
                        //scene.add(object);
                    //});


                    // Add the new mesh to your scene
                    //featuresScene.add(newMesh);

                    //const newMesh = new THREE.ObjectLoader().parse( JSON.parse( newParameterObj.meshObject));

                    //featuresScene.add( newMesh);

                    
                    /*function() {
                      // This callback function will run after the element is removed
                      console.log('Element removed.');

                      //loadParameterObj.isToggled = true;
                    //mainGUI.createParameter(loadParameterObj);
                      
                      // You can perform additional actions here
                  }*/
                    
                    // Now, you can work with the JSON data in the 'jsonData' variable.
                    //console.log("Loaded C3GP data:", loadParameterObj);
                  } catch (error) {
                    console.error("Error parsing C3GP JSON:", error);
                  }
                };
                
                // Read the contents of the selected file as text.
                reader.readAsText(selectedFile);
              } else {
                console.error("Selected file is not a C3GP JSON file.");
              }
            }
            

          });

          
          
          
          
          
/*
          newParameterObj.bounding_box = [[$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_stride_input').val()],
                                      [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_stride_input').val()], 
                                      [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_stride_input').val()]];

          newParameterObj.dateRange = [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_start').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_end').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_stride').val()];

          //console.log($(GUI_parameter_data_source_provider_menu).find("option:selected")[0].innerHTML);
          newParameterObj.datasetsProvider = [$(GUI_parameter_data_source_provider_menu).find("option:selected").val(), $(GUI_parameter_data_source_provider_menu).find("option:selected")[0].innerHTML];

          newParameterObj.accessProtocol = $(GUI_parameter_data_source_protocol_menu).find("option:selected").val();
          
          newParameterObj.parameter_bounds = [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_stride_input').val()];         

          newParameterObj.variable = $(GUI_parameter_variables_menu).find("option:selected").data('value');       

          newParameterObj.datasetDescription = $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu').find("option:selected").prop('title');

          newParameterObj.color_preset = [];

          for(var i = 0; i < GUI_parameter_gradient.handlers.length; i++)
          {
            newParameterObj.color_preset.push([GUI_parameter_gradient.handlers[i].position, GUI_parameter_gradient.handlers[i].color]);
            //console.log(GUI_parameter_gradient.handlers[i]);

          }
*/
          //console.log(newParameterObj);
          //saveParameter(JSON.stringify(newParameterObj, null, 2), newParameterObj.name+'.c3gp', 'text/plain');
          //currentComponent.renderParameter(parameterRenderObj);
          //alert(event);

       


          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// End Load parameter
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////

                        //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// Save parameter
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////


          var GUI_parameter_save_button = document.createElement("div");

          GUI_parameter_save_button.className = "parameter_save_button";

          //GUI_parameter_render_button.setAttribute('content', 'Render button');
          //GUI_parameter_render_button.setAttribute('class', 'parameter_render_button ui-button ui-widget ui-corner-all');  
          GUI_parameter_save_button.innerHTML = 'Save parameter';

        GUI_parameter_settings_container.append(GUI_parameter_save_button);

        GUI_parameter_save_button.onclick = event => {
          
          console.log(newParameterObj);

          //currentObject = newParameterObj.objectGroup;

          newParameterObj.name = GUI_parameter_settings_header.innerHTML;
          
          newParameterObj.bounding_box = [[$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_stride_input').val()],
                                      [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_stride_input').val()], 
                                      [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_stride_input').val()]];

          newParameterObj.dateRange = [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_start').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_end').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_stride').val()];

          //console.log($(GUI_parameter_data_source_provider_menu).find("option:selected")[0].innerHTML);
          newParameterObj.datasetsProvider = [$(GUI_parameter_data_source_provider_menu).find("option:selected").val(), $(GUI_parameter_data_source_provider_menu).find("option:selected")[0].innerHTML];

          newParameterObj.accessProtocol = $(GUI_parameter_data_source_protocol_menu).find("option:selected").val();
          
          newParameterObj.parameter_bounds = [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_stride_input').val()];         

          newParameterObj.variable = $(GUI_parameter_variables_menu).find("option:selected").data('value');       

          newParameterObj.datasetDescription = $("#" + newParameterObj.id + '_parameter_'+ newParameterObj.timestamp +'_datasets_menu').find("option:selected").prop('title');

          //GUI_parameter_gradient = newParameterObj.gradientObj;

          GUI_parameter_gradient.className = "parameter_gradient";

          newParameterObj.range_size = diff (parseFloat($('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_start_input').val()), parseFloat($('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_end_input').val()));

          newParameterObj.color_preset = [];


          for(var i = 0; i < newParameterObj.gradientObj.handlers.length; i++)
          {
            //newParameterObj.color_preset.push([newParameterObj.gradientObj.handlers[i].position, newParameterObj.gradientObj.handlers[i].color]);
            newParameterObj.color_preset.push([newParameterObj.gradientObj.handlers[i].position, newParameterObj.gradientObj.handlers[i].color]);
            //console.log(GUI_parameter_gradient.handlers[i]);

          }

          //console.log(newParameterObj.variables.table.rows);

          if (newParameterObj?.isToggled === undefined)
            newParameterObj.isToggled = false;
            
          if (newParameterObj?.baseURL === undefined)
            newParameterObj.baseURL = "not set";
          
          if (newParameterObj?.variables === undefined)
            newParameterObj.variables={};

          if (newParameterObj?.variables.table === undefined)
            newParameterObj.variables.table = {};

          if (newParameterObj?.variables.table.rows === undefined)
            newParameterObj.variables.table.rows = [];

          if (Object.keys(newParameterObj.dataObject).length !== 0) {
            // The object is not empty
          } else {
            newParameterObj.dataObject = {};
          }


          newParameterObj.meshType = $(GUI_parameter_geometry_menu).val();

          var saveParameterObj = {};


          if(newParameterObj.meshType === "meshGrid")
          {
            
            console.log("mesh from save");
            console.log(mesh.toJSON());

            /*
            newParameterObj.meshObject = mesh;
            newParameterObj.meshObject.geometry = geometry;
            newParameterObj.gradientMaterial = mesh.material;
*/

            var geometryData = geometry.toJSON();

            console.log("geometry");
            console.log(geometry.toJSON());

            var vertexPositions = Array.from(geometry.attributes.position.array);
/*
            console.log("vertexPositions");
            console.log(vertexPositions);
*/

            newParameterObj.dataObject = {};
/*
            for(var i = 0; i < vertexPositions.length; i+=3)
            {
              var worldCoords = [vertexPositions[(i+2)], vertexPositions[i]];


              var result = [];

              result[0] = convertRange( worldCoords[0], [ -1024, 1024 ], [ 65.9, 7.18 - (((worldCoords[0]+1024)/2048)*3) ] );
              result[1] = convertRange( worldCoords[1], [ -1024, 1024 ], [ -16.25, 41.77 ] );
              
          
              newParameterObj.dataObject.push([vertexPositions[(i+2)],result[0],result[1]]);
            }
            */

            //console.log("newParameterObj.dataObject");
            //console.log(newParameterObj.dataObject);
/*
            var meshData = {
              uuid: geometry.uuid,
              type: "PlaneBufferGeometry",
              width: geometry.parameters.width,
              height: geometry.parameters.height,
              widthSegments: geometry.parameters.widthSegments,
              heightSegments: geometry.parameters.heightSegments,
              position: vertexPositions, // Include vertex positions
            };

            newParameterObj.geometry = meshData;
*/
            

            saveParameterObj = newParameterObj;

            saveParameterObj.objectGroup = {};

            saveParameterObj.meshObject = {};

            saveParameterObj.hasData = true;



          }
          else if(newParameterObj.meshType === "voxels")
          {

            //newParameterObj.hasMesh = true;

           // newParameterObj.objectGroup = saveObject(newParameterObj.objectGroup);

           //currentObject = newParameterObj.objectGroup;



            saveParameterObj = newParameterObj;

            saveParameterObj.objectGroup = {};

            saveParameterObj.meshObject = {};

            saveParameterObj.hasData = true;

            //const sizeInBytes = getObjectSize(saveParameterObj);
          //console.log(`Size of the object: ${sizeInBytes} bytes`);

            //newParameterObj.meshObject = [];

            //newParameterObj.objectGroup = newParameterObj.objectGroup.toJSON();

            //const json = newParameterObj.objectGroup.toJSON();

            // Convert the JSON to a string
            //const jsonString = JSON.stringify(json);

            //newParameterObj.objectGroup = jsonString;

          }
/*
          var string = JSON.stringify(newParameterObj, null, 2);
          alert("Size of sample is: " + string.length);
          var compressed = LZString.compress(string);
          alert("Size of compressed sample is: " + compressed.length);
          */

          //string = LZString.decompress(compressed);
          //alert("Sample is: " + string);
/*
          var compressed = "";
          var decompressed = "";
        // Usage
        compressData(newParameterObj, 'gzip')
          .then((compressedSegments) => {            
          compressed = compressedSegments;
          const sizeInBytes = getObjectSize(compressed);
          console.log(`Size of the object: ${sizeInBytes} bytes`);
          console.log(`Size of the object: ${sizeInBytes} bytes`);

          decompressData(compressed, 'gzip')
          .then((decompressedSegments) => {            
          decompressed = compressedSegments;
          const sizeInBytes = getObjectSize(compressed);
          console.log(`Size of the object: ${sizeInBytes} bytes`);
          console.log("decompressed");
          console.log(decompressed);
          })
          .catch((error) => {
            console.error('Compression error:', error);
          });

          })
          .catch((error) => {
            console.error('Compression error:', error);
          });
          
*/

          // Decompress the data
          //const decompressedData = await decompressData(compressedSegments, 'gzip');

          // You can then parse the decompressed data (assuming it's a JSON string)
          //const parsedData = JSON.parse(decompressedData);
          
          //var compressed = {"value" : compressedSegments};

          // Get the size of the object
          //const sizeInBytes = getObjectSize(compressed);

          //console.log(`Size of the object: ${sizeInBytes} bytes`);



          
          saveParameter(JSON.stringify(saveParameterObj, null, 2), saveParameterObj.name+'.c3gp', 'text/plain');

          

          
          
          



          // Assuming you have a plane geometry named 'planeGeometry'




// Assuming you have a plane geometry named 'planeGeometry'


//var meshJson = JSON.stringify(meshData);








          //console.log("newParameterObj.meshObject.geometry")
            //console.log(newParameterObj.meshObject.geometry);
/*

          if (Object.keys(newParameterObj.meshObject).length !== 0) {
            //newParameterObj.meshObject = mesh;
            //newParameterObj.meshObject.object.material = mesh.material;

            
            // The object is not empty
          } else {
            newParameterObj.meshObject = {};
          }

          console.log(newParameterObj);
          
          */

          //saveParameter(JSON.stringify(mesh.toJSON(), null, 2), newParameterObj.name+'.c3gp', 'text/plain');


          //currentComponent.renderParameter(parameterRenderObj);
          //alert(event);

        };


          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// End Save parameter
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////

        
      //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// Render
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////

          newParameterObj.localPlaneXMin = new THREE.Plane( new THREE.Vector3( 1, 0, 0 ), 0.8 );
          newParameterObj.localPlaneXMax = new THREE.Plane( new THREE.Vector3( -1, 0, 0 ), 0.8 );
          newParameterObj.localPlaneYMin = new THREE.Plane( new THREE.Vector3( 0, 1, 0 ), 0.8 );
          newParameterObj.localPlaneYMax = new THREE.Plane( new THREE.Vector3( 0, -1, 0 ), 0.8 );
          newParameterObj.localPlaneZMin = new THREE.Plane( new THREE.Vector3( 0, 0, -1 ), 0.8 );
          newParameterObj.localPlaneZMax = new THREE.Plane( new THREE.Vector3( 0, 0, 1 ), 0.8 );

          var posLat = geo2World([newParameterObj.bounding_box[0][0], newParameterObj.bounding_box[0][1]]);
          var posLong = geo2World([newParameterObj.bounding_box[1][0], newParameterObj.bounding_box[1][1]]);
          var posDepth = [newParameterObj.bounding_box[2][0], newParameterObj.bounding_box[2][1]];

          newParameterObj.localPlaneZMin.constant = posLat[0];
          newParameterObj.localPlaneZMax.constant = posLat[1];
          newParameterObj.localPlaneXMin.constant = posLong[0];
          newParameterObj.localPlaneXMax.constant = posLong[1];
          newParameterObj.localPlaneYMin.constant = posDepth[0] / -100;
          newParameterObj.localPlaneYMax.constant = posDepth[1];


          //newParameterObj.localPlaneYMin.translate(new THREE.Vector3(0,-25,0));
          

          //console.log(newParameterObj.localPlaneXMin.constant);


          var GUI_parameter_render_button = document.createElement("div");

          //GUI_parameter_render_button.text = "Render data";

          GUI_parameter_render_button.className = "parameter_render_button";

          //GUI_parameter_render_button.setAttribute('content', 'Render button');
          //GUI_parameter_render_button.setAttribute('class', 'parameter_render_button ui-button ui-widget ui-corner-all');  
          GUI_parameter_render_button.innerHTML = 'Render data';

        GUI_parameter_settings_container.append(GUI_parameter_render_button);

        GUI_parameter_render_button.onclick = event => {

          newParameterObj.bounding_box = [[$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Z_bounds_stride_input').val()],
                                      [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_X_bounds_stride_input').val()], 
                                      [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_Y_bounds_stride_input').val()]];

          newParameterObj.dateRange = [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_start').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_end').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_dateRange_stride').val()];

          newParameterObj.parameter_bounds = [$('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_start_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_end_input').val(), $('#' + newParameterObj.id + '_parameter_' + newParameterObj.timestamp + '_bounds_stride_input').val()];

          

          //newParameterObj.variable = $(GUI_parameter_variables_menu).find("option:selected").data('value');

          //console.log(newParameterObj.variable);//window.stop();

          //console.log($(GUI_parameter_variables_menu).find("option:selected"));

          //newParameterObj.baseURL = $(GUI_parameter_datasets_menu).find("option:selected").data('value').dataset.griddap;

          //var test = Object.create($(GUI_parameter_datasets_menu).find("option:selected").data('value'));

          //console.log(newParameterObj.dataset.griddap);

          const parameterRenderObj = newParameterObj;
/*
          try{

            parameterRenderObj = Object.create(newParameterObj);

          }
          catch(e){
            console.log(e);
          }
*/
          

          //console.log($(GUI_parameter_datasets_menu).find("option:selected").data('value').dataset.griddap);

          //console.log(parameterRenderObj);

          parameterRenderObj.gradientObj = GUI_parameter_gradient;

          newParameterObj.color_preset = [];

          for(var i = 0; i < GUI_parameter_gradient.handlers.length; i++)
          {
            newParameterObj.color_preset.push([GUI_parameter_gradient.handlers[i].position, GUI_parameter_gradient.handlers[i].color]);
            //console.log(GUI_parameter_gradient.handlers[i]);

          }

          newParameterObj = currentComponent.renderParameter(parameterRenderObj);

          
          console.log("new object: ",newParameterObj);
          //alert(event);

        };


          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////
          ///////// End render
          //////////////////////////////////////////////////////////////////////////////////////////////////////////////////

//console.log(newParameterObj);





        $( parameter_handler ).resizable({
          //alsoResize: '.mainGUI_container, .mainGUI_folders_container, .mainGUI_parameters_container',
          handles:'s',
          minHeight: parameter_handler.offsetHeight,
          minWidth: 300,
          start: function() {
              
              //mainGUI.GUI_folders_container.style.height = mainGUI.GUI_container.offsetHeight - 120 + 'px';
  
          },
  
          resize: function() {

            GUI_parameter_settings_container.style.height = parameter_handler.offsetHeight - 38 + 'px';
            GUI_parameter_settings_container.style.width = parameter_handler.offsetWidth + 'px';
  
          },
  
          stop: function() {
            //mainGUI.GUI_container.style.height = "auto";
            /*
              if(mainGUI.GUI_container.offsetHeight < 80)
                  mainGUI.toggleGUI();
  */
                  //mainGUI.GUI_folders_container.style.height = mainGUI.GUI_container.offsetHeight - 120 + 'px';
          }
  
          
      
      });

      $( '.mainGUI_parameters_container' ).sortable({
        cancel: '.grp-wrapper, .grp-preview, .parameter_datePicker_cell, .parameter_dateRange_table, .mainGUI_parameter_settings_container',
        cursor: 'grabbing',
        
        axis: "y",
        placeholder: "ui-state-highlight",
        //items: 'div:not(.mainGUI_folder_handler, .mainGUI_folders_container, .mainGUI_parameter_settings_container, .grp-wrapper, .grp-preview, .parameter_datePicker_cell, .parameter_dateRange_table, .mainGUI_parameter_gradient_container)',
        items: '> .mainGUI_parameter_handler',
        connectWith: '.mainGUI_parameters_container',
        appendTo: ".mainGUI_parameters_container",
        helper: "clone",
        distance: 0.5,
        dropOnEmpty: true,
        start: function (e, ui) { 
          // modify ui.placeholder however you like
          ui.placeholder.html("<div class='mainGUI_parameter_placeholder'></div>");
        }
 /*       start: function( event, ui ) {
          $('.mainGUI_folder_handler').mouseenter(function(e) {

            console.log(e);
          });

          $('.mainGUI_folder_handler').mouseleave(function(e) {

            console.log(e);
          });
          
        },

        stop: function( event, ui ) {
          
          $('.mainGUI_folder_handler').unbind('mouseenter mouseleave');
          
        }
*/
        
        //start: function( event, ui ) {$(ui).css('z-index', '10000000');}
      });



      

      //console.log(id + "_parameters_container");

      if(newParameterObj.group_id == false)
        return parameter_handler;
      else
      {
        //console.log(parameter_handler);
        $('#'+ newParameterObj.group_id + "_parameters_container").append(parameter_handler);
      }

      if(newParameterObj.isToggled)
        currentComponent.toggleParameter(newParameterObj.id + '_parameter_'+ newParameterObj.timestamp, parameter_handler);

      currentParameter = newParameterObj;

      /*
      for (let group in workspace.groups){

        if(group.id === newParameterObj.group_id)
        {
          group.parameters.push(newParameterObj);
          break;
        }
      }
*/
      

    }

    convertRange( value, r1, r2 ) { 
      //console.log(r2);
      return ( value - r1[ 0 ] ) * ( r2[ 1 ] - r2[ 0 ] ) / ( r1[ 1 ] - r1[ 0 ] ) + r2[ 0 ];
    }



    renderData(dataObj)
    {

//scene.add(mesh);
/*
      // Create a simple line
const line_material = new THREE.LineBasicMaterial({ color: 0x00ff00, linewidth: 5 });
const line_geometry = new THREE.BufferGeometry().setFromPoints([
new THREE.Vector3(-1024, 0, 0),
new THREE.Vector3(0, 1024, 0),
new THREE.Vector3(1024, 0, 0)
]);
const line = new THREE.Line(line_geometry, line_material);

// Add the line to the scene
featuresScene.add(line);
*/
      var currentComponent = this;

      var gradient_canvas;

      dataObj.objectGroup = new THREE.Object3D();

      if(!dataObj.isVisible)
      {
        dataObj.objectGroup.visible = false;
      }

      featuresScene.add(dataObj.objectGroup);

      gradient_canvas = document.createElement( 'canvas' );

        gradient_canvas.id = dataObj.id + '_parameter_' + dataObj.timestamp + '_gradient_canvas';
        
        gradient_canvas.width = 512;
        gradient_canvas.height = 50;
        var context = gradient_canvas.getContext( '2d' );
        context.rect( 0, 0, 512, 50 );
        var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );
  
        for(var i = 0; i < dataObj.gradientObj.handlers.length; i++)
        {
            canvasGradient.addColorStop(dataObj.gradientObj.handlers[i].position / 100, dataObj.gradientObj.handlers[i].color);
        }
  
        context.fillStyle = canvasGradient;
        context.fill();

        //console.log("dataObj.gradientObj");
        //console.log(dataObj.gradientObj);

        dataObj.gradientTexture = new THREE.Texture( gradient_canvas );

        dataObj.gradientTexture.needsUpdate = true;  

        dataObj.gradientMaterial = new THREE.MeshBasicMaterial( { map: dataObj.gradientTexture, transparent: true, opacity: 1.0, color: 0xffffff,

					// ***** Clipping setup (material): *****
					clippingPlanes: [ dataObj.localPlaneXMin, dataObj.localPlaneXMax, dataObj.localPlaneZMin, dataObj.localPlaneZMax, dataObj.localPlaneYMin, dataObj.localPlaneYMax ] } );
          


      if(dataObj.meshType === "MultiLineString")
      {


        
        var allLines = [];
        var linesCNT = 0;
        for(var i = 0; i < dataObj.dataObject.length; i++)
        {
          
          var linePoints = [];
          var badLine = false;

          for(var j = 0; j < dataObj.dataObject[i].length; j++)
          {

            

/*
            if(dataObj.dataObject[i][j][0] < 25 || dataObj.dataObject[i][j][0] > 89.99947917 || dataObj.dataObject[i][j][1] < -35.99947917 || dataObj.dataObject[i][j][1] > 49.33272899)
            {

              continue;
            }
            */
            var worldCoords = []; // var boundsPerZoomLevel = [[-35.99947917, 49.33272899, 89.99947917, 4.66733101]]; 
            worldCoords[0] = convertRange( dataObj.dataObject[i][j][1], latRange, [ -1023, 1024 ]);
            worldCoords[1] = convertRange( dataObj.dataObject[i][j][0], longRange, [ -1023, 1024 ]);
            worldCoords[2] = dataObj.dataObject[i][j][2];

            var depthIndex = Math.trunc((worldCoords[1]) + ((worldCoords[0]) * 1024));

            if(depthIndex > 1048575)
            {

              console.log(depthIndex+" is too big");
              badLine = true;
              break;
            }

            if(worldCoords[2] > 0)
              worldCoords[2] = 0;

            //console.log(dataObj.dataObject[i][j]);

            //console.log(imgSlotsSize[gridResLevel][0]);


            //var linePoint = [worldCoords[0],zoneBuffer[depthIndex] / 100,worldCoords[1]];

            //var linePoint = new THREE.Vector3(worldCoords[1],-zoneBuffer[depthIndex] / 100,worldCoords[0]);

            var linePoint = new THREE.Vector3(worldCoords[1],worldCoords[2]+200,worldCoords[0]);


            //console.log(linePoint);


            linePoints.push(linePoint);

            /*const linePoints = [
              new THREE.Vector3(-1024, 0, 0),
              new THREE.Vector3(0, 1024, 0),
              new THREE.Vector3(1024, 0, 0)
            ];
            */
                        // Create a Catmull-Rom curve
            

            //break;

            /*
            //var worldCoords = this.geo2world(dataObj.dataObject[i][j]);


            var worldCoords = []; // var boundsPerZoomLevel = [[-35.99947917, 49.33272899, 89.99947917, 4.66733101]]; 
            worldCoords[0] = convertRange( dataObj.dataObject[i][j][0], latRange, [ -1023, 1024 ]);
            worldCoords[1] = convertRange( dataObj.dataObject[i][j][1], longRange, [ -1023, 1024 ]);

            var depthIndex = Math.trunc(worldCoords[1] + (worldCoords[0] * imgSlotsSize[gridResLevel][0]));




            var linePoint = [worldCoords[0],zoneBuffer[depthIndex] / 100,worldCoords[1]];
            linePoints.push(linePoint);

          }

          const vertices = new Float32Array(linePoints.length * 3);

          for (let k = 0; k < linePoints.length; k++) {
            const point = linePoints[k];
            vertices[k * 3] = point.x;
            vertices[k * 3 + 1] = point.y;
            vertices[k * 3 + 2] = point.z;
          }

            // Create a Catmull-Rom curve
          const curve = new THREE.CatmullRomCurve3(linePoints);

          // Define the thickness of the line
          const lineThickness = 5;

          // Create a tube geometry for the line
          const tubeGeometry = new THREE.TubeBufferGeometry(curve, linePoints.length * 4, lineThickness, 8, false);
          //const lineMesh = new THREE.Mesh(tubeGeometry, dataObj.gradientMaterial);
          
          //dataObj.objectGroup.add(lineMesh);
          allLines.push(tubeGeometry);

          if(linesCNT > 1023){

            var geometriesLines = THREE.BufferGeometryUtils.mergeBufferGeometries(allLines);
            var featuresMesh = new THREE.Mesh( geometriesLines, dataObj.gradientMaterial );
            dataObj.objectGroup.add(featuresMesh);

            allLines = [];
            linesCNT = 0;

          }*/
          //linesCNT++;
          }
          //break;

          
          //if(linePoints.length != 3)
          //continue;

          //console.log(linePoints);

          //if(badLine)
            //continue;

          //if(linePoints.length < 20)
          //continue;

          try{

/*
            console.log(geometry);
                          // Assuming you have the line vertices in linePoints array
              const raycaster = new THREE.Raycaster();
              const intersection = new THREE.Vector3(); // To store the intersection point

              for (const vertex of linePoints) {
                // Set the ray's origin and direction at the vertex's X and Z position
                raycaster.ray.origin.copy(vertex); // Copy the vertex position
                raycaster.ray.direction.set(0, -1, 0); // Cast a vertical ray downward

                // Perform the raycasting to find the intersection
                const intersects = raycaster.intersectObject(mesh); // Replace landscapeGeometry with your landscape mesh

                if (intersects.length > 0) {
                  // Adjust the Y coordinate of the vertex to match the intersection point
                  const newY = intersects[0].point.y;
                  vertex.setY(newY); // Update the Y coordinate of the vertex
                }
              }
              */

              // Now, linePoints contains the adjusted vertices matching the landscape geometry


                          // Create a BufferGeometry for the line
                          /*
              const lineGeometry = new THREE.BufferGeometry();
              lineGeometry.setFromPoints(linePoints);
              const lineThickness = 3;
              const lineMaterial = new THREE.LineBasicMaterial({ color: 0x00ff00, linewidth: lineThickness });
              const line = new THREE.LineSegments(lineGeometry, lineMaterial);
              */


              // Create a tube geometry for the line
          const lineThickness = 0.8;
          const tension = 0.25; // Adjust the tension value
          const type = 'catmullrom';

          const curve = new THREE.CatmullRomCurve3(linePoints, false, type, tension);
          //const curve = new THREE.CatmullRomCurve3(linePoints);
          const tubeGeometry = new THREE.TubeBufferGeometry(curve, linePoints.length * 4, lineThickness, 8, false);
          const lineMaterial = dataObj.gradientMaterial;
          
          const lineMesh = new THREE.Mesh(tubeGeometry, lineMaterial);

              // Add the line to the scene
              dataObj.objectGroup.add(lineMesh);
              


/*
          const curve = new THREE.CatmullRomCurve3(linePoints);

          // Define the thickness of the line
          const lineThickness = 1;
  
          // Create a tube geometry for the line
          const tubeGeometry = new THREE.TubeBufferGeometry(curve, linePoints.length * 4, lineThickness, 8, false);
          const lineMaterial = new THREE.MeshBasicMaterial({ color: 0x00ff00 });
          const lineMesh = new THREE.Mesh(tubeGeometry, lineMaterial);
  
          // Add the line mesh to the scene
          featuresScene.add(lineMesh);*/
          }
          catch(e){console.log(e);}

        }


        dataObj.gradientObj.on('change', complete => {


          for(var i = allSceneObjects.length-1; i >= 0; i--){

            if(allSceneObjects[i][0] === dataObj.group_id && dataObj.objectGroup.uuid === allSceneObjects[i][1])
            {
              currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);

              break;
            }
          }

          var context = gradient_canvas.getContext( '2d' );
          context.rect( 0, 0, 512, 50 );
          var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );
    
          for(var i = 0; i < dataObj.gradientObj.handlers.length; i++)
  
          {
  
              canvasGradient.addColorStop(dataObj.gradientObj.handlers[i].position / 100, dataObj.gradientObj.handlers[i].color);
          }
    
          context.fillStyle = canvasGradient;
          context.fill();
  
  
          dataObj.gradientTexture.dispose();
          dataObj.gradientTexture = new THREE.Texture( gradient_canvas );
          //parameterObj.gradientMaterial = new THREE.MeshBasicMaterial( { map: parameterObj.gradientTexture, transparent: true, opacity: 0.03 } );
          //console.log("dataObj");
          //console.log(dataObj);
  
          for(var i = 0; i < currentObject.children.length; i++ )
          {
            dataObj.gradientTexture.dispose();
            dataObj.gradientTexture = new THREE.Texture( gradient_canvas );
  
            currentObject.children[i].material.needsUpdate = true;
          }
  
          dataObj.gradientMaterial.map = dataObj.gradientTexture;
          dataObj.gradientTexture.needsUpdate = true;
          dataObj.gradientMaterial.needsUpdate = true;


        });

        allSceneObjects.push([dataObj.group_id, dataObj.objectGroup.uuid, dataObj.id]);

          //renderObj.meshObject = featuresMesh;
          //console.log("mesh successfully added to scene");

          currentObject = dataObj.objectGroup;


          var parameterFound = false;

          for (var i = workspace.groups.length -1 ; i >= 0; i--) 
          {
            if (workspace.groups[i].group_id === dataObj.group_id)
            {
              for (var j = workspace.groups[i].parameters.length - 1; j >= 0; j--)
              {
                if (workspace.groups[i].parameters[j].id === dataObj.id)
                {
                  parameterFound = true;
                  workspace.groups[i].parameters[j].objectGroup = {};
                  //workspace.groups[i].parameters.splice(j, 1);
                }

              }

            }

          }

          if(!parameterFound)
          {
            for (var i = workspace.groups.length -1 ; i >= 0; i--) 
            {
              if (workspace.groups[i].group_id === dataObj.group_id)
              {
                
                var currentParam = dataObj;
                currentParam.objectGroup = {};
                workspace.groups[i].parameters.push(currentParam);
                
                

              }

            }

          }

      }




      if(dataObj.meshType === "voxels")
      {

        dataObj.gradientObj.on('change', complete => {

          /*console.log("dataObj");
          console.log(dataObj);
          console.log("workspace");
          console.log(workspace);*/

          //dataObj.objectGroup = currentObject;

          for(var i = allSceneObjects.length-1; i >= 0; i--){

            if(allSceneObjects[i][0] === dataObj.group_id && dataObj.objectGroup.uuid === allSceneObjects[i][1])
            {
              currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
              //dataObj.objectGroup = currentObject;

              break;
            }
          }

          /*
          allSceneObjects = allSceneObjects.filter((sceneObj) => {
            if (sceneObj[2] === id) {
              const currentObj = featuresScene.getObjectByProperty('uuid', sceneObj[1]);
              featuresScene.remove(currentObj);
              return false; // Remove the object from the array
            }
            return true; // Keep other objects in the array
          });
*/


          //console.log("currentObject");
          //console.log(currentObject);




        //console.log(parameterObj.objectGroup);


        var context = gradient_canvas.getContext( '2d' );
        context.rect( 0, 0, 512, 50 );
        var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );
  
        for(var i = 0; i < dataObj.gradientObj.handlers.length; i++)

        {

            canvasGradient.addColorStop(dataObj.gradientObj.handlers[i].position / 100, dataObj.gradientObj.handlers[i].color);
        }
  
        context.fillStyle = canvasGradient;
        context.fill();


        dataObj.gradientTexture.dispose();
        dataObj.gradientTexture = new THREE.Texture( gradient_canvas );
        //parameterObj.gradientMaterial = new THREE.MeshBasicMaterial( { map: parameterObj.gradientTexture, transparent: true, opacity: 0.03 } );
        //console.log("dataObj");
        //console.log(dataObj);

        for(var i = 0; i < currentObject.children.length; i++ )
        {
          dataObj.gradientTexture.dispose();
          dataObj.gradientTexture = new THREE.Texture( gradient_canvas );

          currentObject.children[i].material.needsUpdate = true;
        }

        dataObj.gradientMaterial.map = dataObj.gradientTexture;
        dataObj.gradientTexture.needsUpdate = true;
        dataObj.gradientMaterial.needsUpdate = true;

      });

        var mainGeometry = new THREE.BoxBufferGeometry((dataObj.bounding_box[0][2] * 3.75), (dataObj.bounding_box[1][2] * 3.75), (dataObj.bounding_box[2][2] * 10), 1, 1, 1);

        //var mainGeometry = new THREE.BoxBufferGeometry((dataObj.bounding_box[0][2] * 2), (dataObj.bounding_box[1][2] * 2), (dataObj.bounding_box[2][2] * 6), 1, 1, 1);

        //var mainGeometry = new THREE.BoxBufferGeometry((dataObj.bounding_box[0][2] * 1), (dataObj.bounding_box[1][2] * 1), (dataObj.bounding_box[2][2] * 3), 1, 1, 1);

      var cubes = [];var cubesCNT = 0;

      //console.log("dataObj.dataObject");
      //console.log(dataObj.dataObject);

      var cubesCNT = 0;
      for(var j = 0; j < dataObj.dataObject.length; j++)
        {//cubesCNT++;console.log("cubesCNT : ");console.log(cubesCNT);
          //console.log("boxgeo : ");

          if (dataObj.dataObject[j].some(element => element !== null))
          //if(dataObj.dataObject[j][4] != null)
          {


              cubesCNT++;

              var boxGeo = mainGeometry.clone();
              boxGeo.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

              var uvAttribute = boxGeo.attributes.uv;

              var pos = geo2World([dataObj.dataObject[j][2], dataObj.dataObject[j][3]]);
              boxGeo.translate(pos[1], -dataObj.dataObject[j][1], pos[0]);


              for ( var k = 0; k < uvAttribute.count; k++ ) {

                var u = uvAttribute.getX( k );
                var v = uvAttribute.getY( k );

                var newUV = currentComponent.convertRange(dataObj.dataObject[j][4], [dataObj.parameter_bounds[0], dataObj.parameter_bounds[1]], [0,1]);

                  
                uvAttribute.setXY( k, newUV, newUV );

                
               }

              cubes.push(boxGeo);

              if(cubesCNT > 1023){

                var geometriesCubes = THREE.BufferGeometryUtils.mergeBufferGeometries(cubes);
                var featuresMesh = new THREE.Mesh( geometriesCubes, dataObj.gradientMaterial );
                dataObj.objectGroup.add(featuresMesh);

                cubes = [];
                cubesCNT = 0;

              }

          }

        }

        
          //console.log(cubes);
          
          var geometriesCubes = THREE.BufferGeometryUtils.mergeBufferGeometries(cubes);
          //console.log("geometry successfully created");
          var featuresMesh = new THREE.Mesh( geometriesCubes, dataObj.gradientMaterial );
          //console.log("mesh successfully created");
          dataObj.objectGroup.add(featuresMesh);


          for (var i = 0; i < allSceneObjects.length; i++) 
          {
            if (allSceneObjects[i][2] === dataObj.id)
            {
              allSceneObjects.splice(i, 1);
            }
          }


          allSceneObjects.push([dataObj.group_id, dataObj.objectGroup.uuid, dataObj.id]);

          //renderObj.meshObject = featuresMesh;
          //console.log("mesh successfully added to scene");

          currentObject = dataObj.objectGroup;


          var parameterFound = false;

          for (var i = workspace.groups.length -1 ; i >= 0; i--) 
          {
            if (workspace.groups[i].group_id === dataObj.group_id)
            {
              for (var j = workspace.groups[i].parameters.length - 1; j >= 0; j--)
              {
                if (workspace.groups[i].parameters[j].id === dataObj.id)
                {
                  parameterFound = true;
                  workspace.groups[i].parameters[j].objectGroup = {};
                  //workspace.groups[i].parameters.splice(j, 1);
                }

              }

            }

          }

          if(!parameterFound)
          {
            for (var i = workspace.groups.length -1 ; i >= 0; i--) 
            {
              if (workspace.groups[i].group_id === dataObj.group_id)
              {
                
                var currentParam = dataObj;
                currentParam.objectGroup = {};
                workspace.groups[i].parameters.push(currentParam);
                
                

              }

            }

          }

      }


      else if(dataObj.meshType === "meshGrid")
      {

        dataObj.gradientObj.on('change', complete => {//alert("her");

          /*console.log("dataObj");
          console.log(dataObj);
          console.log("workspace");
          console.log(workspace);*/

          //dataObj.objectGroup = currentObject;

          //clippingPlanes

          for(var i = allSceneObjects.length-1; i >= 0; i--){

            if(allSceneObjects[i][0] === dataObj.group_id && dataObj.objectGroup.uuid === allSceneObjects[i][1])
            {
              currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
              //dataObj.objectGroup = currentObject;

              break;
            }
          }

          /*
          allSceneObjects = allSceneObjects.filter((sceneObj) => {
            if (sceneObj[2] === id) {
              const currentObj = featuresScene.getObjectByProperty('uuid', sceneObj[1]);
              featuresScene.remove(currentObj);
              return false; // Remove the object from the array
            }
            return true; // Keep other objects in the array
          });
*/


          //console.log("currentObject");
          //console.log(currentObject);




        //console.log(parameterObj.objectGroup);

        var canvas = document.getElementById( 'depth_gradient_canvas' );
        canvas.width = 512;
        canvas.height = 50;
        var context = canvas.getContext( '2d' );
        context.rect( 0, 0, 512, 50 );
        var canvasGradient = context.createLinearGradient(  512, 25, 0, 25 );

        //dataObj.gradientObj.handlers.reverse();
        //context.scale(1, -1);

        for(var i = 0; i < dataObj.gradientObj.handlers.length; i++)
        {

            canvasGradient.addColorStop(dataObj.gradientObj.handlers[i].position / 100, dataObj.gradientObj.handlers[i].color);
        }

        context.fillStyle = canvasGradient;
        context.fill();


        window['depth_gradientTexture'] = new THREE.Texture(canvas);
        window['depth_material'].uniforms.gradientTexture.value.needsUpdate = true;

        /*


        var context = gradient_canvas.getContext( '2d' );
        context.rect( 0, 0, 512, 50 );
        var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );
  
        for(var i = 0; i < dataObj.gradientObj.handlers.length; i++)

        {

            canvasGradient.addColorStop(dataObj.gradientObj.handlers[i].position / 100, dataObj.gradientObj.handlers[i].color);
        }
  
        context.fillStyle = canvasGradient;
        context.fill();


        depth_gradientTexture.dispose();
        depth_gradientTexture = new THREE.Texture( gradient_canvas );
        */
        //parameterObj.gradientMaterial = new THREE.MeshBasicMaterial( { map: parameterObj.gradientTexture, transparent: true, opacity: 0.03 } );
        //console.log("dataObj");
        //console.log(dataObj);

        
        //depth_gradientTexture = dataObj.gradientTexture;

        //depth_gradientTexture.needsUpdate = true;
        //depth_material.needsUpdate = true;

        
/*
        dataObj.gradientMaterial.map = dataObj.gradientTexture;
        dataObj.gradientTexture.needsUpdate = true;
        dataObj.gradientMaterial.needsUpdate = true;*/

      });

         //console.log("geometry successfully created");
         //var featuresMesh = mesh;
         //console.log("mesh successfully created");
         //dataObj.objectGroup.add(featuresMesh);
         mesh.scale.y = Elevation.object.Elevation;
         mesh.position.y = -Elevation.object.Elevation/1000;

         if(!dataObj.isVisible)
          mesh.visible = false;


         scene.add(mesh);

         //mainGeometry.attributes.position.array = new Float32Array(dataObj.dataObject);
         //mainGeometry.attributes.position.needsUpdate = true;


         //console.log("here");

         for (var i = 0; i < allSceneObjects.length; i++) 
         {
           if (allSceneObjects[i][2] === dataObj.id)
           {
             allSceneObjects.splice(i, 1);
           }
         }
//console.log(mesh.uuid);

         allSceneObjects.push([dataObj.group_id, mesh.uuid, dataObj.id]);

         console.log("[dataObj.group_id, mesh.uuid, dataObj.id]");
         console.log([dataObj.group_id, mesh.uuid, dataObj.id]);

         //renderObj.meshObject = featuresMesh;
         //console.log("mesh successfully added to scene");

         currentObject = dataObj.objectGroup;


         var parameterFound = false;

         for (var i = workspace.groups.length -1 ; i >= 0; i--) 
         {
           if (workspace.groups[i].group_id === dataObj.group_id)
           {
             for (var j = workspace.groups[i].parameters.length - 1; j >= 0; j--)
             {
               if (workspace.groups[i].parameters[j].id === dataObj.id)
               {
                 parameterFound = true;
                 workspace.groups[i].parameters[j].objectGroup = {};
                 //workspace.groups[i].parameters.splice(j, 1);
               }

             }

           }

         }

         if(!parameterFound)
         {
           for (var i = workspace.groups.length -1 ; i >= 0; i--) 
           {
             if (workspace.groups[i].group_id === dataObj.group_id)
             {
               
               var currentParam = dataObj;
               currentParam.objectGroup = {};
               workspace.groups[i].parameters.push(currentParam);
               
               

             }

           }

         }

     }
/*
        var mainGeometry  = new THREE.PlaneBufferGeometry( 2048, 2048, 1023, 1023 );
        mainGeometry.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );


        
        var uvAttribute = mainGeometry.attributes.uv;

        mainGeometry
*/

/*

          var uvCNT = 0; var minmax = [0,0];

          for ( var i = 0; i < dataObj.dataObject.length; i+=3 ) {
            var u = uvAttribute.getX( uvCNT );
            var v = uvAttribute.getY( uvCNT );

            



            var newUV = currentComponent.convertRange(dataObj.dataObject[(i+1)]*1000, [dataObj.parameter_bounds[0], dataObj.parameter_bounds[1]], [0,1]);
            uvAttribute.setXY( i/3, newUV, newUV);

            if(minmax[0] > newUV)
            {
              minmax[0] = newUV;
            }

            if(minmax[1] < newUV)
            {
              minmax[1] = newUV;
            }

            //console.log("newUV");
            //console.log(newUV);

            uvCNT++;
          }

          console.log(minmax);
          mainGeometry.attributes.uv.needsUpdate = true;

         */


          //mainGeometry.attributes.position.array = dataObj.dataObject;
/*
          console.log("mainGeometry.attributes.position.array");
          console.log(mainGeometry.attributes.position.array);

          console.log("dataObj.dataObject");
          console.log(dataObj.dataObject);
          */


          //new THREE.Texture( gradient_canvas );

//depth_gradient_canvas = createGradientController(seafloorParameters, depth_gradient_values, 512, 'Depth gradient', 'depth');

//depth_gradient_canvas.id = "depth_gradient_canvas";
/*
dataObj.gradientTexture = new THREE.Texture( gradient_canvas );
dataObj.gradientTexture.needsUpdate = true;


mainGeometry.computeVertexNormals();


    var baseColors = [255, 255, 255, 255, 0, 0, 255, 128, 51, 255, 204, 51, 0, 255, 77, 0, 0, 255, 0, 0, 130, 26, 0, 64];

    var baseDepths = [-0.00, -0.01, -1000.00, -2000.00, -3000.00, -4000.00, -5000.00, -6000.00];

    var baseRatios = [0.0001, 0.1428571, 0.1428571, 0.1428571, 0.1428571, 0.1428571, 0.1428571, 0.1428571];

var numColors = 8;


var newUniforms = {
  
          //fIndices: {value : indicesTexture},
          //fPositions: {value : positionsTexture},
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
          gradientTexture: { type : "t",  value : depth_gradientTexture,  needsUpdate : true}
  
          
      }; //uniforms



          dataObj.gradientMaterial = new THREE.ShaderMaterial( {

            uniforms: newUniforms,
            vertexShader: vs,
            fragmentShader: fs

            // ***** Clipping setup (material): *****
            //clippingPlanes: [ dataObj.localPlaneXMin, dataObj.localPlaneXMax, dataObj.localPlaneZMin, dataObj.localPlaneZMax, dataObj.localPlaneYMin, dataObj.localPlaneYMax ] 

          } );
          */

         

      


      return dataObj;
    }
    
    renderParameter(renderObj){

      var cntlay = 0;
     // console.log(renderObj);

      var currentComponent = this;

      var gradient_canvas;

      /*if(renderObj.hasOwnProperty('objectGroup')){

      }
      else{*/

        renderObj.objectGroup = new THREE.Object3D();

        //var pointLight = new THREE.PointLight(0xFFFFFF, 1, 100000);

        featuresScene.add(renderObj.objectGroup);

        //featuresScene.add(pointLight);

        gradient_canvas = document.createElement( 'canvas' );

        gradient_canvas.id = renderObj.id + '_parameter_' + renderObj.timestamp + '_gradient_canvas';
        
        gradient_canvas.width = 512;
        gradient_canvas.height = 50;
        var context = gradient_canvas.getContext( '2d' );
        context.rect( 0, 0, 512, 50 );
        var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );
  
        for(var i = 0; i < renderObj.gradientObj.handlers.length; i++)
        {
            canvasGradient.addColorStop(renderObj.gradientObj.handlers[i].position / 100, renderObj.gradientObj.handlers[i].color);
        }
  
        context.fillStyle = canvasGradient;
        context.fill();

        //console.log("renderObj.gradientObj");
        //console.log(renderObj.gradientObj);

        renderObj.gradientTexture = new THREE.Texture( gradient_canvas );

        renderObj.gradientTexture.needsUpdate = true;

        

        renderObj.gradientMaterial = new THREE.MeshBasicMaterial( { map: renderObj.gradientTexture, transparent: true, opacity: 1.0, color: 0xffffff,

					// ***** Clipping setup (material): *****
					clippingPlanes: [ renderObj.localPlaneXMin, renderObj.localPlaneXMax, renderObj.localPlaneZMin, renderObj.localPlaneZMax, renderObj.localPlaneYMin, renderObj.localPlaneYMax ] } );

          //renderObj.gradientMaterial.depthTest = false;
          //renderObj.gradientMaterial.depthWrite = true;
          //renderObj.gradientMaterial.blendDst = THREE.OneMinusSrcAlphaFactor;

          //console.log(localPlaneXMax);

          

        //renderObj.gradientMaterial.colorWrite = false;

        //renderObj.gradientMaterial.side = THREE.BackSide;

        renderObj.gradientObj.on('change', complete => {

          //console.log(parameterObj.objectGroup);


          var context = gradient_canvas.getContext( '2d' );
          context.rect( 0, 0, 512, 50 );
          var canvasGradient = context.createLinearGradient( 0, 25, 512, 25 );
    
          for(var i = 0; i < renderObj.gradientObj.handlers.length; i++)

          {

              canvasGradient.addColorStop(renderObj.gradientObj.handlers[i].position / 100, renderObj.gradientObj.handlers[i].color);
          }
    
          context.fillStyle = canvasGradient;
          context.fill();

          console.log("renderObj.gradientObj");
          console.log(renderObj.gradientObj);
  
          renderObj.gradientTexture.dispose();
          renderObj.gradientTexture = new THREE.Texture( gradient_canvas );
          //parameterObj.gradientMaterial = new THREE.MeshBasicMaterial( { map: parameterObj.gradientTexture, transparent: true, opacity: 0.03 } );

          renderObj.gradientMaterial.map = renderObj.gradientTexture;
          renderObj.gradientTexture.needsUpdate = true;
          renderObj.gradientMaterial.needsUpdate = true;
  
        });


        //console.log(parameterObj);


          /*

        const boxGeo = new THREE.BoxBufferGeometry(10, 10, 100);
        boxGeo.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );
        const featuresMaterial =  new THREE.MeshBasicMaterial( { transparent: true, color: "hsl("+getHue(data.table.rows[i][3])+", 100%, 50%)", opacity: 0.5 } );
        const featuresMesh = new THREE.Mesh( boxGeo, featuresMaterial );

        var pos = geo2World([data.table.rows[i][1], data.table.rows[i][0]]);

        

        featuresMesh.position.y = -data.table.rows[i][2];
        featuresMesh.position.x = pos[1];
        featuresMesh.position.z = pos[0];

        featuresScene.add(featuresMesh);
*/

      //}

      //console.log(renderObj.dataset);

      var baseURL = "";

      

      //throw new Error("my error message");

      var startValue, endValue, valueStep;

      
        startValue = parseFloat(renderObj.bounding_box[2][1]);
        endValue = parseFloat(renderObj.bounding_box[2][0]);
        valueStep = parseFloat(renderObj.bounding_box[2][2]);
      

      //console.log("start : " + startValue + " | end : " + endValue + " | step : " + valueStep);


      var mainGeometry = new THREE.BoxBufferGeometry((renderObj.bounding_box[0][2] * 3.75), (renderObj.bounding_box[1][2] * 3.75), (renderObj.bounding_box[2][2] * 10), 1, 1, 1);

      var cubes = [];
/*
      var featuresMesh;
      var boxGeo = mainGeometry.clone();
*/

var queriesURLs = [];

//for(var i = startValue; i > endValue; i -= valueStep)
//{

  //console.log(i);




    var queryString="";

    


    if(renderObj.accessProtocol == "griddap")
    {

      queryString = renderObj.variable[1] + "[(" + renderObj.dateRange[0] +
    "):" + renderObj.dateRange[2] +
      ":(" + renderObj.dateRange[1] +
      /*")][(" + Math.abs(i) +
        "):1:(" + Math.abs(i) +*/
        ")][(" + Math.abs(renderObj.bounding_box[2][1]) +
        "):"+renderObj.bounding_box[2][2]+":(" + Math.abs(renderObj.bounding_box[2][0]) +
        ")][(" + renderObj.bounding_box[0][0] +
          "):" + renderObj.bounding_box[0][2] +
          ":(" + renderObj.bounding_box[0][1] +
            ")][(" + renderObj.bounding_box[1][0] +
            "):" + renderObj.bounding_box[1][2] +
              ":(" + renderObj.bounding_box[1][1] + ")]";

      baseURL = renderObj.dataset.griddap + ".json?";

    }

    else if(renderObj.accessProtocol == "tabledap"){

      queryString = "time,depth,latitude,longitude,"+renderObj.variable[1]
      +"&longitude>="+renderObj.bounding_box[1][0]+"&longitude<="+renderObj.bounding_box[1][1]+"&latitude>="+renderObj.bounding_box[0][0]+"&latitude<="+renderObj.bounding_box[0][1]+"&time>="
      +renderObj.dateRange[0]+"T12:00:00Z&time<="+renderObj.dateRange[1]
      +"T12:00:00Z&depth<="+Math.abs(renderObj.bounding_box[2][0])+"&depth>="+(renderObj.bounding_box[2][1])+"&"+renderObj.variable[1]+">="+renderObj.parameter_bounds[0]+"&"+renderObj.variable[1]+"<="+renderObj.parameter_bounds[1];

      baseURL = renderObj.dataset.tabledap + ".json?";

      

      }
    
    //throw new Error(queryString);

              

    var JSONAddress = baseURL + urlencode(queryString);
    //console.log(renderObj);
    //if(renderObj.accessProtocol == "tabledap") https://erddap.emodnet-physics.eu/erddap/tabledap/EP_ERD_INT_SLCW_AL_PR_NRT.json?time%2Cdepth%2Clatitude%2Clongitude%2CSLCW&SLCW%3E=0&SLCW%3C=60
    //JSONAddress = "https://erddap.emodnet-physics.eu/erddap/tabledap/EP_ERD_INT_SLCW_AL_PR_NRT.json?time%2Cdepth%2Clatitude%2Clongitude%2CSLCW&SLCW%3E=0&SLCW%3C=50";
    //JSONAddress = "https://erddap.emodnet-physics.eu/erddap/tabledap/EP_ERD_INT_OSAT_AL_TS_NRT.json?time%2Cdepth%2Clatitude%2Clongitude%2COSAT&OSAT%3E=0&OSAT%3C=100";
  console.log("JSONAddress : "+JSONAddress);

    queriesURLs.push(JSONAddress);

//}
//console.log("queriesURLs");
  //console.log(queriesURLs);

    var ajaxManager = (function()
    {
      var requests = [];

      return {
        addReq:  function(opt) {
            requests.push(opt);
        },
        removeReq:  function(opt) {
            if( $.inArray(opt, requests) > -1 )
                requests.splice($.inArray(opt, requests), 1);
        },
        run: function() {
            var self = this,
                oriSuc;

            if( requests.length ) {
                oriSuc = requests[0].complete;

                requests[0].complete = function() {
                      if( typeof(oriSuc) === 'function' ) oriSuc();
                      requests.shift();
                      self.run.apply(self, []);
                };   

                $.ajax(requests[0]);
            }
            
            else {
              self.tid = setTimeout(function() {
                  self.run.apply(self, []);
              }, 1);
            }
            
        },
        stop:  function() {
            requests = [];
            clearTimeout(this.tid);
        }
      };
    }());


    ajaxManager.run();



var finished = false;
/*

if(finished)
{

  console.log(i);
  
  var geometriesCubes = THREE.BufferGeometryUtils.mergeBufferGeometries(cubes);
  console.log("geometry successfully created");
  var featuresMesh = new THREE.Mesh( geometriesCubes, renderObj.gradientMaterial );
  console.log("mesh successfully created");
  renderObj.objectGroup.add(featuresMesh);
  console.log("mesh successfully added to scene");



}
*/

  renderObj.dataObject = [];

    for(var i = 0; i < queriesURLs.length; i++)
    {
console.log("queriesURLs[i]");console.log(queriesURLs[i]);
      if(i == (queriesURLs.length - 1))
        finished = true;

      //console.log(queriesURLs[i]);
      ajaxManager.addReq({
      dataType: "json",
      type: "POST",
      url: "get_ERDDAP_JSON.php",
      data:{ address: queriesURLs[i] },
      beforeSend: function(){
        
      }, 
      success: function(data){
        
        console.log(data);
        
        var cubesCNT = 0;

        for(var j = 0; j < data.table.rows.length; j++)
        {
          cubesCNT++;
          //console.log("boxgeo : ");
          //if(data.table.rows[j][4] != null)
          if (data.table.rows[j].some(element => element !== null))
          {

            renderObj.dataObject.push(data.table.rows[j]);
  
              //const boxGeo = new THREE.BoxBufferGeometry(30, 30, 100);
              //const boxGeo = new THREE.PlaneBufferGeometry(1,1);


              var boxGeo = mainGeometry.clone();
              boxGeo.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

              boxGeo.scale(16,16,16);



              //throw new Error("test");

              //boxGeo.quaternion.copy(camera.quaternion);

              //const map = new THREE.TextureLoader().load( 'img/pdf.png' );

              /*
              const spriteMaterial = new THREE.SpriteMaterial( { color: '#69f' } );
          
              const sprite = new THREE.Sprite( renderObj.gradientMaterial );
              
              sprite.scale.set( 20, 2000, 2000 );
              */
                //featuresScene.add( sprite1 );
          
                //console.log(sprite1);
              
              /*featuresMaterial.depthTest = false;
              featuresMaterial.depthWrite = false;*/

              var uvAttribute = boxGeo.attributes.uv;

              //console.log(currentComponent.convertRange(data.table.rows[i][4], [parameterObj.parameter_bounds[0], parameterObj.parameter_bounds[1]], [0,1]));

              //console.log(data.table.rows[i][4]+" "+parameterObj.parameter_bounds[0]+" "+parameterObj.parameter_bounds[1]+" result : "+currentComponent.convertRange(data.table.rows[i][4], [parameterObj.parameter_bounds[0], parameterObj.parameter_bounds[1]], [0,1]));


              var pos = geo2World([data.table.rows[j][2], data.table.rows[j][3]]);
              boxGeo.translate(pos[1], -data.table.rows[j][1], pos[0]);


              for ( var k = 0; k < uvAttribute.count; k++ ) {

                var u = uvAttribute.getX( k );
                var v = uvAttribute.getY( k );

                var newUV = currentComponent.convertRange(data.table.rows[j][4], [renderObj.parameter_bounds[0], renderObj.parameter_bounds[1]], [0,1]);

                  
                uvAttribute.setXY( k, newUV, newUV );

                
               }


              //var featuresMesh = new THREE.Mesh( boxGeo, renderObj.gradientMaterial );
  
              //console.log(pos);

      

              //sprite.position.set( pos[1], -data.table.rows[i][1], pos[0] );

              cubes.push(boxGeo);

              if(cubesCNT > 1023){

                var geometriesCubes = THREE.BufferGeometryUtils.mergeBufferGeometries(cubes);
                var featuresMesh = new THREE.Mesh( geometriesCubes, renderObj.gradientMaterial );
                renderObj.objectGroup.add(featuresMesh);

                cubes = [];
                cubesCNT = 0;

              }
         //break;
  
              //console.log(renderObj.objectGroup);

              //featuresScene.remove(renderObj.objectGroup);

              //renderObj.objectGroup = new THREE.Object3D();

              //renderObj.objectGroup.add(featuresMesh);

              //renderObj.objectGroup.add(sprite);
  
          }
  
          //break;
  
          
  
        }

        if(finished)
        {
        
          //console.log(i);
          
          var geometriesCubes = THREE.BufferGeometryUtils.mergeBufferGeometries(cubes);
          //console.log("geometry successfully created");
          var featuresMesh = new THREE.Mesh( geometriesCubes, renderObj.gradientMaterial );
          //console.log("mesh successfully created");
          renderObj.objectGroup.add(featuresMesh);

          allSceneObjects.push([renderObj.group_id, renderObj.objectGroup.uuid], renderObj.id);

          //renderObj.meshObject = featuresMesh;
          console.log("mesh successfully added to scene :", renderObj);

          currentObject = featuresMesh;

          //console.log("renderObj.dataObject");
          //console.log(renderObj.dataObject);
/*
          featuresScene.traverse(function (object) {
            if (object instanceof THREE.Mesh) {
              // 'object' is a THREE.Mesh
              // You can perform actions or access properties of the mesh here
              console.log('Found a THREE.Mesh:', object);
            }
          });
*/

          //cntlay++;console.log("cntlay");console.log(cntlay);

          //ajaxManager.stop();
        
        
        
        }


      },
      error:function(xhr, ajaxOptions, thrownError){

        //console.log(xhr);

        //$(currentComponent.waitParametersDialog).dialog('open').html("<span class='errorMessage'><strong>error</strong> - "+xhr.responseText+"</span>");


        $('<div></div>').dialog({
          modal: true,
          title: "Request error",
          open: function() {
            var markup = "<span class='errorMessage'>"+xhr.responseText+"</span>";
            $(this).html(markup);
          },
          buttons: {
            Ok: function() {
              $( this ).dialog( "close" );
            }
          }   });  //end confirm dialog

      }
  });
}



//console.log("done");

return renderObj;

    //ajaxManager.stop();


  throw new Error("done");

      for(var i = startValue; i > endValue; i -= valueStep){

        //console.log(i);




          var queryString="";

          


          if(renderObj.accessProtocol == "griddap")
          {

            queryString = renderObj.variable[1] + "[(" + renderObj.dateRange[0] +
          "):" + renderObj.dateRange[2] +
            ":(" + renderObj.dateRange[1] +
            ")][(" + Math.abs(i) +
              "):1:(" + Math.abs(i) +
              //")][(" + Math.abs(renderObj.bounding_box[2][1]) +
              //"):"+renderObj.bounding_box[2][2]+":(" + Math.abs(renderObj.bounding_box[2][0]) +
              ")][(" + renderObj.bounding_box[0][0] +
                "):" + renderObj.bounding_box[0][2] +
                ":(" + renderObj.bounding_box[0][1] +
                  ")][(" + renderObj.bounding_box[1][0] +
                  "):" + renderObj.bounding_box[1][2] +
                    ":(" + renderObj.bounding_box[1][1] + ")]";

            baseURL = renderObj.dataset.griddap + ".json?";

          }

          else if(renderObj.accessProtocol == "tabledap"){

            queryString = "latitude,longitude,depth,"+renderObj.variable[1]
            +"&longitude>="+renderObj.bounding_box[1][0]+"&longitude<="+renderObj.bounding_box[1][1]+"&latitude>="+renderObj.bounding_box[0][0]+"&latitude<="+renderObj.bounding_box[0][1]+"&time>="
            +renderObj.dateRange[0]+"T12:00:00Z&time<="+renderObj.dateRange[1]
            +"T12:00:00Z&depth>="+renderObj.bounding_box[2][0]+"&depth<="+renderObj.bounding_box[2][0];

            baseURL = renderObj.dataset.tabledap + ".json?";
          }
          
          //throw new Error(queryString);

                    

          var JSONAddress = baseURL + urlencode(queryString);

          console.log(JSONAddress);


          


          $.ajax({
            dataType: "json",
            type: "POST",
            url: "get_ERDDAP_JSON.php",
            data:{ address: JSONAddress },
            beforeSend: function(){

              
          }, 
            success: function(data){

              //console.log(data);



              for(var j = 0; j < data.table.rows.length; j++){

                if(data.table.rows[j][4] != null){
        
                    //const boxGeo = new THREE.BoxBufferGeometry(30, 30, 100);
                    //const boxGeo = new THREE.PlaneBufferGeometry(1,1);


                    var boxGeo = mainGeometry.clone();
                    boxGeo.applyMatrix4( new THREE.Matrix4().makeRotationX( - Math.PI / 2 ) );

                    //boxGeo.scale(30,30,30);



                    //throw new Error("test");

                    //boxGeo.quaternion.copy(camera.quaternion);

                    //const map = new THREE.TextureLoader().load( 'img/pdf.png' );

                    /*
                    const spriteMaterial = new THREE.SpriteMaterial( { color: '#69f' } );
                
                    const sprite = new THREE.Sprite( renderObj.gradientMaterial );
                    
                    sprite.scale.set( 20, 2000, 2000 );
                    */
                      //featuresScene.add( sprite1 );
                
                      //console.log(sprite1);
                    
                    /*featuresMaterial.depthTest = false;
                    featuresMaterial.depthWrite = false;*/

                    var uvAttribute = boxGeo.attributes.uv;

                    //console.log(currentComponent.convertRange(data.table.rows[i][4], [parameterObj.parameter_bounds[0], parameterObj.parameter_bounds[1]], [0,1]));

                    //console.log(data.table.rows[i][4]+" "+parameterObj.parameter_bounds[0]+" "+parameterObj.parameter_bounds[1]+" result : "+currentComponent.convertRange(data.table.rows[i][4], [parameterObj.parameter_bounds[0], parameterObj.parameter_bounds[1]], [0,1]));


                    var pos = geo2World([data.table.rows[j][2], data.table.rows[j][3]]);
                  boxGeo.translate(pos[1], -data.table.rows[j][1], pos[0]);


                    for ( var k = 0; k < uvAttribute.count; k++ ) {
      
                      var u = uvAttribute.getX( k );
                      var v = uvAttribute.getY( k );

                      var newUV = currentComponent.convertRange(data.table.rows[j][4], [renderObj.parameter_bounds[0], renderObj.parameter_bounds[1]], [0,1]);

                      
                        
                      // do something with uv
                  
                      // write values back to attribute
                        
                      uvAttribute.setXY( k, newUV, newUV );

                      //break;
                      
                  }

                  


                  //boxGeo.merge(newGeo);

                    var featuresMesh = new THREE.Mesh( boxGeo, renderObj.gradientMaterial );
        
                    //console.log(pos);

                    
        /*
                    featuresMesh.position.y = -data.table.rows[j][1];
                    featuresMesh.position.x = pos[1];
                    featuresMesh.position.z = pos[0];
          */          

                    //sprite.position.set( pos[1], -data.table.rows[i][1], pos[0] );

                    //cubes.push(featuresMesh.geometry);
               
        
                    //console.log(renderObj.objectGroup);

                    //featuresScene.remove(renderObj.objectGroup);

                    //renderObj.objectGroup = new THREE.Object3D();

                    renderObj.objectGroup.add(featuresMesh);

                    //renderObj.objectGroup.add(sprite);
        
                }
        
                //break;
        
        
            }







            },
            error:function(xhr, ajaxOptions, thrownError){

              //console.log(xhr);

              //$(currentComponent.waitParametersDialog).dialog('open').html("<span class='errorMessage'><strong>error</strong> - "+xhr.responseText+"</span>");


              $('<div></div>').dialog({
                modal: true,
                title: "Request error",
                open: function() {
                  var markup = "<span class='errorMessage'>"+xhr.responseText+"</span>";
                  $(this).html(markup);
                },
                buttons: {
                  Ok: function() {
                    $( this ).dialog( "close" );
                  }
                }   });  //end confirm dialog

            }
        });

        //break;


        

      }

      

    }

 

    createParameterGradient(id, direction, bounds, unit, range_size, color_preset){
      
      
      var gp = new Grapick({
          el: '#'+id,
          direction: direction, 
          min: 0,
          max: 100,
          unit: unit,
          rangeSize: range_size,
          minValue: parseFloat(bounds[0]),
          maxValue: parseFloat(bounds[1]),
        });

        
        // Handlers are color stops


        
      
      for(var i = 0; i < color_preset.length; i++)
      {
        gp.addHandler(color_preset[i][0], color_preset[i][1]);
      }
        


      // Do stuff on change of the gradient
      gp.on('change', complete => {
        //document.body.style.background = gp.getSafeValue();
/*
        window[key + '_gradientTexture'] = new THREE.Texture(updateGradientCanvas(key, 512));
        window[key + '_material'].uniforms.gradientTexture.value.needsUpdate = true;
*/
      });

      return gp;
        

    }

    /*

    updateParameterGradient(id, direction, bounds, unit, range_size, color_preset){

      //console.log(color_preset);

      const gp = new Grapick({
        el: '#'+id,
        direction: direction, 
        min: 0,
        max: 100,
        unit: unit,
        rangeSize: range_size,
        minValue: bounds[0],
        maxValue: bounds[1],
      });

      // Handlers are color stops

      for(var i = 0; i < color_preset.length; i++)
      {
        gp.addHandler(color_preset[i].position, color_preset[i].color);
      }
        
      // Do stuff on change of the gradient
      gp.on('change', complete => {
        document.body.style.background = gp.getSafeValue();
      })

      return gp;

    }

*/

    createFolder(id, name){

        const GUI_folder_handler = this.newDIV(id + '_folder_handler');
        const GUI_parameters_container = this.newDIV(id + '_parameters_container');

        GUI_folder_handler.isToggled = false;

        //console.log(GUI_folder_handler.isToggled);

        GUI_folder_handler.className = "mainGUI_folder_handler context-menu-one btn btn-neutral";
        GUI_parameters_container.className = "mainGUI_parameters_container";

        const newTable = document.createElement("table");
        newTable.id = id + '_folder_header';

        newTable.className = "headerTable";

        var headerRow = newTable.insertRow(-1);

        var headerToggleButton = headerRow.insertCell(0);
        headerToggleButton.id = id + "_toggle_button";
        headerToggleButton.innerHTML = "&rtrif;";
        this.addTooltip(headerToggleButton, "expand group");
        headerToggleButton.className = "headerToggleButton";

        headerToggleButton.onclick = event =>{

          
          this.toggleFolder(id, GUI_folder_handler);

        };


        var headerFolderName = headerRow.insertCell(-1);
        headerFolderName.innerHTML = name;
        headerFolderName.contentEditable = true;
        headerFolderName.className = "headerFolderName";

        var addParameterButton = headerRow.insertCell(-1);      
        addParameterButton.innerHTML = "📊";
        this.addTooltip(addParameterButton, "add parameter");
        addParameterButton.className = "addParameterButton";
        
        addParameterButton.onclick = event =>{
  //        console.log(id);
          var timestamp = new Date().getTime();

          var newParameterObj = {};

          newParameterObj.id = "MSC-DPv09b_"+timestamp+"_";

        var stringTosha512Hash = timestamp + Math.floor(Math.random() * 1000000);

        sha512(stringTosha512Hash).then((hash) =>  {
          
          newParameterObj.id += hash;

          //console.log("newID : "+newParameterObj.id);


          //console.log(test);
            //newParameterObj.id = appNameAndVersion + "_" + timestamp + "_" + sha512(timestamp + Math.floor(Math.random() * 1000000));
  
            //newParameterObj.id = "newParameter";
            //console.log(newParameterObj.id);
            newParameterObj.name = "New parameter";
            newParameterObj.timestamp = timestamp;
            newParameterObj.group_id = id;
            newParameterObj.bounding_box =  [
              [
                "30",
                "50",
                "3"
              ],
              [
                "-20",
                "40",
                "3"
              ],
              [
                "-5000",
                "0",
                "1"
              ]
            ];
            newParameterObj.dateRange = [
              "1900-01-01",
              new Date().toISOString().split('T')[0],
              "1"
            ];
            newParameterObj.parameter_gradient_dir = "right";
            newParameterObj.parameter_bounds = [
              "0",
              "100",
              "0.0001"
            ];
            newParameterObj.unit = "not set";
            newParameterObj.range_size = 100;
            newParameterObj.color_preset = [
              [
                0,
                "#0026dd"
              ],
              [
                13.440860215053762,
                "#0005d9"
              ],
              [
                25.822621068801045,
                "#726fff"
              ],
              [
                33.52882205513784,
                "#09ffa3"
              ],
              [
                53.84024577572964,
                "#ffe320"
              ],
              [
                71.19815668202764,
                "#ffae35"
              ],
              [
                84.02457757296466,
                "#ff0006"
              ],
              [
                100,
                "rgba(255, 255, 255, 1.0)"
              ]
            ];
            newParameterObj.isToggled = false;
            newParameterObj.baseURL = "not set";
            newParameterObj.variables={};
            newParameterObj.variables.table = {};
            newParameterObj.variables.table.rows = [];
            newParameterObj.hasData = false;
            newParameterObj.hasMesh = false;
            newParameterObj.dataObject = {};
            newParameterObj.meshObject = {};

  /*
            const param = this.createParameter(
                                                id + "_parameter_" + new Date().getTime(), 
                                                "New parameter", 
                                                false,
                                                [ [ 4.66733101 , 89.99947917 ] , [ -35.99947917 , 49.33272899 ] , [ 0 , 1000 ]],
                                                "right",
                                                [ 0 , 100 ],
                                                "unit",
                                                100,
                                                [[[255, 0, 0, 1.0], 0.00], [[0, 255, 0, 1.0], 50], [[0, 0, 255, 1.0], 100]] );
  */
  
  const param = this.createParameter(newParameterObj);


        }).catch(function(error) {
          console.error(error);
        });

        

       

          //GUI_parameters_container.append(param);


          $( GUI_parameters_container ).sortable({
            //cancel: '.mainGUI_parameters_container',
            cursor: 'grabbing',
            
            axis: "y",
            placeholder: "ui-state-highlight",
            items: 'div:not(.mainGUI_folder_handler, .mainGUI_folders_container, .mainGUI_parameter_settings_container, .grp-wrapper, .grp-preview, .parameter_datePicker_cell, .parameter_dateRange_table)',
            connectWith: '.mainGUI_parameters_container',
            appendTo: ".mainGUI_folders_container",
            helper: "clone",
            distance: 0.5,
            dropOnEmpty: true
            //start: function( event, ui ) {$(ui).css('z-index', '10000000');}
          });



        };

        

        //GUI_parameters_container.remove(dummyParam);
        
        
        var renameFolderButton = headerRow.insertCell(-1);      
        renameFolderButton.innerHTML = "✎";
        this.addTooltip(renameFolderButton, "rename group");
        renameFolderButton.className = "renameFolderButton";
        headerFolderName.onselectstart = "return false";

        renameFolderButton.onclick = function(){

          headerFolderName.focus();
          document.execCommand('selectAll',false,null);
          headerFolderName.spellcheck = false;

          headerFolderName.onselectstart = "return true";

          headerFolderName.addEventListener('keydown', function(e) {
            if (e.keyCode == 13) {    // if Enter has been pressed
              e.preventDefault();
              headerFolderName.blur();
              headerFolderName.removeEventListener('keydown', null);
              headerFolderName.onselectstart = "return false";

            }
          });

        };


        var deleteFolderButton = headerRow.insertCell(-1);
        deleteFolderButton.innerHTML = "🗑";
        this.addTooltip(deleteFolderButton, "delete group");
        deleteFolderButton.className = "deleteFolderButton";

        deleteFolderButton.onclick = event => {

            var deleteFolderConfirmDialog = this.newDIV(this.id + '_delete_folder_confirm_dialog');

            deleteFolderConfirmDialog.title = "Confirm parameter group removal";

            deleteFolderConfirmDialog.innerHTML = '<strong>Warning</strong> : The group "<strong>'+headerFolderName.innerHTML+'</strong>" and all underlying parameters will be deleted (can not be undone).';

            var currentComponent = this;

            $( deleteFolderConfirmDialog ).dialog({
              resizable: false,
              height: "auto",
              width: 500,
              modal: true,
              buttons: {
                "Delete group": function() {
                  $( this ).dialog( "close" );
                  currentComponent.deleteFolder(id);
                },
                Cancel: function() {
                  $( this ).dialog( "close" );
                }
              }
            });
        }



        var showHideFolderButton = headerRow.insertCell(-1);
        showHideFolderButton.innerHTML = "👁";
        this.addTooltip(showHideFolderButton, "hide group");
        showHideFolderButton.className = "showHideFolderButton";


        GUI_folder_handler.append(newTable);

        GUI_folder_handler.append(GUI_parameters_container);

        this.GUI_folders_container.append(GUI_folder_handler);

        showHideFolderButton.status = true;


        showHideFolderButton.onclick = event => {

          for(var i = 0; i < allSceneObjects.length;i++){

            if(allSceneObjects[i][0] === id && showHideFolderButton.status)
            {
              var foundObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
              foundObject.visible = false;
              
            }

            else if(allSceneObjects[i][0] === id && !showHideFolderButton.status)
            {
              var foundObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[i][1]);
              foundObject.visible = true;
              
            }



          }

          showHideFolderButton.status = !showHideFolderButton.status;

          if(showHideFolderButton.status)
          showHideFolderButton.innerHTML = "👁";
        else
          showHideFolderButton.innerHTML = "―";
          
          //newParameterObj.objectGroup.visible = !newParameterObj.objectGroup.visible;
        }

        




        $( GUI_folder_handler ).resizable({
          //alsoResize: '.mainGUI_container, .mainGUI_folders_container, .mainGUI_parameters_container',
          handles:'s',
          minHeight: GUI_folder_handler.offsetHeight,
          minWidth: 300,
          start: function() {
              
              //mainGUI.GUI_folders_container.style.height = mainGUI.GUI_container.offsetHeight - 120 + 'px';
  
          },
  
          resize: function() {

            GUI_parameters_container.style.height = GUI_folder_handler.offsetHeight - 38 + 'px';
            GUI_parameters_container.style.width = GUI_folder_handler.offsetWidth + 'px';
  
          },
  
          stop: function() {
            mainGUI.GUI_container.style.height = "auto";
            /*
              if(mainGUI.GUI_container.offsetHeight < 80)
                  mainGUI.toggleGUI();
  */
                  //mainGUI.GUI_folders_container.style.height = mainGUI.GUI_container.offsetHeight - 120 + 'px';
          }
  
          
      
      });


        $( '#' + 'mainGUI_folders_container' ).sortable({
          cancel: ':input,button,.contenteditable, .grp-wrapper, .grp-preview, .mainGUI_parameter_handler, .parameter_datePicker_cell, .parameter_dateRange_table, .mainGUI_parameter_settings_container, .mainGUI_parameters_container',
          cursor: 'grabbing',
          axis: "y",
          placeholder: "ui-state-highlight",
          items: '> .mainGUI_folder_handler',
          //items: 'div:not( .mainGUI_container_handler, .mainGUI_container_close_handler, .mainGUI_parameter_settings_container, .grp-wrapper, .grp-preview, .mainGUI_parameter_handler, .parameter_datePicker_cell, .parameter_dateRange_table, .mainGUI_parameter_gradient_container)',
          distance: 0.5,
          //classes: 'div:not(.mainGUI_folders_container)',
          //dropOnEmpty: false,
          revert: true,
          //placeholder: ".mainGUI_folders_container",
          //appendTo: ".mainGUI_folders_container",
          //connectWith: 'div:(.mainGUI_folder_handler)',
/*      start: function( event, ui ) {
            $('.mainGUI_folder_handler').mouseenter(function(e) {
  
              console.log(e);
            });
  
            $('.mainGUI_folder_handler').mouseleave(function(e) {
  
              console.log(e);
            });
            
          },
  
          stop: function( event, ui ) {
            
            $('.mainGUI_folder_handler').unbind('mouseenter mouseleave');
            
          }*/
        });
        
        //$( this.GUI_container ).disableSelection();

        //console.log(this.GUI_folders_container);


        return GUI_folder_handler;
       

    }

    deleteFolder(id){
      $('#' + id + '_folder_handler').remove();
    }



/*


    for(var i = 0; i < workspace.groups.length; i++)
    {

      if(workspace.groups[i].group_id === dataObj.group_id)
      {
        var paramLength = workspace.groups[i].parameters.length;
        for(var j = 0; j < paramLength; j++)
        {
          if(workspace.groups[i].parameters[j].id === dataObj.id)
          {
            

            for(var k = 0; k < allSceneObjects.length; k++)
            {
              if(allSceneObjects[k][2] === dataObj.id)
              {
                console.log("found!!!!!!!!!!");
                workspace.groups[i].parameters.splice(j,1,currentObj);
                parameterFound = true;
              }
            }
          
            if(!parameterFound)
            {console.log("Not found!!!!!!!!!!");

              allSceneObjects.push([dataObj.group_id, dataObj.objectGroup.uuid, dataObj.id]);
              
              var currentObj = dataObj;
              currentObj.objectGroup = {};
              currentObj.variables = {};
              workspace.groups[i].parameters.push(currentObj);
            }
          }
        }
      }



      for(var i = 0; i < workspace.groups.length; i++)
      {

        if(workspace.groups[i].group_id === group_id)
        {
          var paramLength = workspace.groups[i].parameters.length;
          for(var j = 0; j < paramLength; j++)
          {
            if(workspace.groups[i].parameters[j].id === dataObj.id)
            {
              
              if(allSceneObjects[i][2] === dataObj.id)
              {
                console.log("found!!!!!!!!!!");
                workspace.groups[i].parameters.splice(j,1);
                parameterFound = true;
              }
              
            
              if(!parameterFound)
              {
                console.log("delete parameter : Not found!!!!!!!!!!");

                
              }
            }
          }
        }
      }
            

*/





    deleteParameter(id, group_id, handler){
      console.log(id);

      $('#' + handler).remove();

      var parameterFound = false;

      for (var i = allSceneObjects.length - 1; i >= 0; i--) {
        if (allSceneObjects[i][2] === id) {
          const currentObj = featuresScene.getObjectByProperty('uuid', allSceneObjects[i][1]);
          featuresScene.remove(currentObj);
          allSceneObjects.splice(i, 1);
        }
      }

      

      for (var i = workspace.groups.length - 1; i >= 0; i--) {//console.log("if "+workspace.groups[i].group_id+" === "+group_id);

        if (workspace.groups[i].group_id === group_id) {
          
          
          for(var j = workspace.groups[i].parameters.length - 1; j >= 0; j--) {

            if(workspace.groups[i].parameters[j].id === id)
            {
              workspace.groups[i].parameters.splice(j, 1);
            }
            
          }
        }
      }


/*
      for(var i = 0; i < workspace.groups.length; i++)
      {
        if(workspace.groups[i].id === group_id)
        {
          

          console.log("group found");

          for(var j = 0; j < workspace.groups[i].parameters.length; j++)
          {

            if(workspace.groups[i].parameters[j].id === id)
            {

              workspace.groups[i].parameters.splice(j,1);

              for(var k = 0; k < allSceneObjects.length; k++)
              {
                if(allSceneObjects[k][2] === id)
                {
                  currentObject = featuresScene.getObjectByProperty( 'uuid' , allSceneObjects[k][1]);
                  featuresScene.remove(currentObject);
                  allSceneObjects.splice(k,1);
                }

              }
              workspace.groups[i].parameters.splice(j,1);
              parameterFound = true;
              
            }

          }

        }

      }

      */


/*
      for(var i = 0; i < workspace.groups.length;i++)
          {

            

            if(workspace.groups[i].group_id === group_id)
            {
              for(var j = 0; j < workspace.groups[i].parameters.length;j++)
              {
                
                if(workspace.groups[i].parameters[j].id === id)
                {

                  workspace.groups[i].parameters.splice(j, 1);

                  //console.log('found');

                  

                  break;

                }
              }

            }

          }


*/

    }

    addTooltip(element, text){

      element.title = text;
        $(element).tooltip({
          position: {
            my: "center bottom-10",
            at: "center top",
            using: function( position, feedback ) {
              $( this ).css( position );
              $( "<div>" )
                .addClass( "arrow" )
                .addClass( feedback.vertical )
                .addClass( feedback.horizontal )
                .appendTo( this );
            }
          }
        });

    }





}

function diff (num1, num2) {
  if (num1 > num2) {
    return num1 - num2
  } else {
    return num2 - num1
  }
}

function urlencode(str) {
  let newStr = '';
  const len = str.length;

  for (let i = 0; i < len; i++) {
    let c = str.charAt(i);
    let code = str.charCodeAt(i);

    // Spaces
    if (c === ' ') {
      newStr += '+';
    }
    // Non-alphanumeric characters except "-", "_", and "."
    else if ((code < 48 && code !== 45 && code !== 46) ||
             (code < 65 && code > 57) ||
             (code > 90 && code < 97 && code !== 95) ||
             (code > 122)) {
      newStr += '%' + code.toString(16);
    }
    // Alphanumeric characters
    else {
      newStr += c;
    }
  }

  return newStr;
}

function saveParameter(content, fileName, contentType) {
  //console.log(content);
  var a = document.createElement("a");
  var file = new Blob([content], {type: contentType});
  a.href = URL.createObjectURL(file);
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(a.href);
}

function arraysEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (a.length !== b.length) return false;

  // If you don't care about the order of the elements inside
  // the array, you should sort both arrays here.
  // Please note that calling sort on an array will modify that array.
  // you might want to clone your array first.

  for (var i = 0; i < a.length; ++i) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}


var query_patterns = { 

  griddap:"",
  tabledap:"longitude,latitude,depth,salinity&longitude>=-35.99947917&longitude<=49.33272899&latitude>=4.66733101&latitude<=89.99947917&time>=2015-05-23T12:00:00Z&time<=2015-05-31T12:00:00Z&depth>=depth_min&depth<=depth_max"


};


function sha512(str) {
  return new Promise(function(resolve, reject) {
    try {
      const encoder = new TextEncoder("utf-8");
      const data = encoder.encode(str);

      window.crypto.subtle.digest("SHA-512", data).then(function(buffer) {
        const hashArray = Array.from(new Uint8Array(buffer));
        const hashHex = hashArray.map(function(byte) {
          return ('00' + byte.toString(16)).slice(-2);
        }).join('');

        resolve(hashHex);
      }).catch(reject);
    } catch (error) {
      reject(error);
    }
  });
}

function loadObject(jsonString, callback) {
  // Parse the JSON string
  //const json = JSON.parse(jsonString);

  // Create a JSONLoader instance
  const loader = new THREE.ObjectLoader();

  // Load the JSON data using the loader
  loader.parse(jsonString, (geometry, materials) => {
      // Create a new mesh with the loaded geometry and materials
      const object = new THREE.Mesh(geometry, materials);

      // Return the loaded object through the callback
      callback(object);
  });
}

function saveObject(object) {
  // Convert the Object3D to a JSON format that THREE.JSONLoader can load
  const json = object.toJSON();

  // Serialize the JSON to a string
  const jsonString = JSON.stringify(json);

  // Save the JSON string to a file or store it as needed
  // Example: localStorage.setItem('savedObject', jsonString);
  // Example: File save using Node.js or a similar backend

  return jsonString;
}


function getObjectSize(obj) {
  // Convert the object to a JSON-formatted string
  const jsonString = JSON.stringify(obj);

  // Split the string into smaller chunks (e.g., 1 MB each)
  const chunkSize = 1024 * 1024; // 1 MB
  const chunks = [];
  for (let i = 0; i < jsonString.length; i += chunkSize) {
    chunks.push(jsonString.substr(i, chunkSize));
  }

  // Measure the size of each chunk
  const sizes = chunks.map(chunk => new TextEncoder().encode(chunk).length);

  // Sum up the sizes of all chunks
  const totalSize = sizes.reduce((acc, size) => acc + size, 0);

  return totalSize;
}

function compress(string, encoding) {
  const byteArray = new TextEncoder().encode(string);
  const cs = new CompressionStream(encoding);
  const writer = cs.writable.getWriter();
  writer.write(byteArray);
  writer.close();
  return new Response(cs.readable).arrayBuffer();
}

function decompress(byteArray, encoding) {
  const cs = new DecompressionStream(encoding);
  const writer = cs.writable.getWriter();
  writer.write(byteArray);
  writer.close();
  return new Response(cs.readable).arrayBuffer().then(function (arrayBuffer) {
    return new TextDecoder().decode(arrayBuffer);
  });
}

/*
async function testCompression(text, encoding = 'deflate') {
  console.log(encoding + ':');
  console.time('compress');
  const compressedData = await compress(text, encoding);
  console.timeEnd('compress');
  console.log('compressed length:', compressedData.byteLength, 'bytes');
  console.time('decompress');
  const decompressedText = await decompress(compressedData, encoding);
  console.timeEnd('decompress');
  console.log('decompressed length:', decompressedText.length, 'characters');
  console.assert(text === decompressedText);
}

(async function () {
  await testCompression(test, 'deflate');
  await testCompression(test, 'gzip');
}());

document.getElementById('go').onclick = function () {
  const s = document.getElementById('string').value;
  testCompression(s, 'gzip');
};
*/

function compressData(data, encoding) {
  return new Promise((resolve, reject) => {
    const segments = [];
    const chunkSize = 1024 * 1024; // 1 MB chunks (adjust as needed)

    const jsonString = JSON.stringify(data); // Serialize the object to a JSON string

    function processSegment(i) {
      if (i >= jsonString.length) {
        resolve(segments);
        return;
      }

      const segment = jsonString.substring(i, i + chunkSize);
      compress(segment, encoding)
        .then((compressedSegment) => {
          segments.push(compressedSegment);
          processSegment(i + chunkSize);
        })
        .catch(reject);
    }

    processSegment(0);
  });
}

function decompressData(segments, encoding) {
  return new Promise((resolve, reject) => {
    const decompressedSegments = [];

    function processSegment(i) {
      if (i >= segments.length) {
        resolve(decompressedSegments.join(''));
        return;
      }

      decompress(segments[i], encoding)
        .then((decompressedSegment) => {
          decompressedSegments.push(decompressedSegment);
          processSegment(i + 1);
        })
        .catch(reject);
    }

    processSegment(0);
  });
}

function saveWorkspace()
{

    console.log(workspace);

    try{

    var currentWorkspace = {};

    currentWorkspace.workspace = workspace;

    for(var i = 0; i < currentWorkspace.workspace.groups.length; i++)
    {
      for(var j = 0; j < currentWorkspace.workspace.groups[i].parameters.length; j++)
      {

        currentWorkspace.workspace.groups[i].parameters[j].objectGroup = {};

      }

    }

    var a = document.createElement("a");
    var file = new Blob([JSON.stringify(currentWorkspace, null, 2)], {type: 'text/plain'});
    a.href = URL.createObjectURL(file);
    a.download = 'default_workspace.c3gw';
    a.click();
    URL.revokeObjectURL(a.href);
    }
    catch(e){console.log(e);}

}


