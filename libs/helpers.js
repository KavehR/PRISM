import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

export class Helper {

    constructor(id, type, settings) {
        this.id = id; // Unique ID object with various data such as date/creation time, author, etc.
        this.type = type; // Metadata object about the entity
        this.settings = settings; // Object containing various elements entities like camera, lights, etc.

        this.validate();
    }

    // Validation method to ensure data integrity
    validate() {
        //if (!this.id || typeof this.id !== 'object') throw new Error('Invalid ID');
        //if (!this.type || typeof this.type !== 'object') throw new Error('Invalid info');
        //if (!this.settings || typeof this.settings !== 'object') throw new Error('Invalid settings');
    }

    makeTextSprite(message, opts = {}) {
        const parameters = opts || {};
        const fontface = parameters.fontface || 'mainFont';
        const fontsize = parameters.fontsize || 12;
        const borderThickness = parameters.borderThickness || 0;
        const borderColor = parameters.borderColor || { r: 0, g: 0, b: 0, a: 1.0 };
        const backgroundColor = parameters.backgroundColor || { r: 255, g: 255, b: 255, a: 1.0 };
        const devicePixelRatio = window.devicePixelRatio || 1;

        // Create canvas
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');

        // Set font properties
        context.font = `${fontsize}px ${fontface}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';

        // Measure text
        const metrics = context.measureText(message);
        const textWidth = metrics.width;
        const textHeight = fontsize; // Approximation

        // Set canvas size with padding and device pixel ratio
        const padding = 10;
        canvas.width = (textWidth + padding * 2) * devicePixelRatio;
        canvas.height = (textHeight + padding * 2) * devicePixelRatio;

        // Scale the context to account for device pixel ratio
        context.scale(devicePixelRatio, devicePixelRatio);

        // Redefine font after resizing canvas
        context.font = `${fontsize}px ${fontface}`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        /*
                // Draw background (optional)
                if (borderThickness > 0 || backgroundColor.a > 0) {
                    context.fillStyle = `rgba(${backgroundColor.r}, ${backgroundColor.g}, ${backgroundColor.b}, ${backgroundColor.a})`;
                    context.fillRect(0, 0, canvas.width / devicePixelRatio, canvas.height / devicePixelRatio);
                }
        
                // Draw border (optional)
                if (borderThickness > 0) {
                    context.lineWidth = borderThickness;
                    context.strokeStyle = `rgba(${borderColor.r}, ${borderColor.g}, ${borderColor.b}, ${borderColor.a})`;
                    context.strokeRect(borderThickness / 2, borderThickness / 2, canvas.width / devicePixelRatio - borderThickness, canvas.height / devicePixelRatio - borderThickness);
                }
        */
        // Draw text
        context.fillStyle = 'rgba(100, 100, 255, 0.1)'; // Text color
        context.fillText(message, canvas.width / (2 * devicePixelRatio), canvas.height / (2 * devicePixelRatio));

        // Create texture
        const texture = new THREE.Texture(canvas);
        texture.needsUpdate = true;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;

        // Create sprite material with fixed size
        const spriteMaterial = new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            sizeAttenuation: false // Prevent size from changing with distance
        });

        // Create sprite
        const sprite = new THREE.Sprite(spriteMaterial);
        // Adjust scale based on desired size and canvas resolution
        const spriteScale = 0.04; // Adjust as needed
        sprite.scale.set(spriteScale, spriteScale, 1);

        return sprite;
    }



    createGrid(dimensions, gridMin, gridMax, gridLines, gridColor, gridOpacity) {

        const linesGroup = new THREE.Group();

        const gridPosition = new THREE.Vector3(-50.0, 0.0, -50.0);

        for (var i = 0; i < dimensions.length; i++) {

            //console.log(dimensions[i]);

            if (dimensions[i] === "X") {

                for (var j = 0; j <= gridLines; j++) {

                    var lineMaterial = new THREE.LineBasicMaterial({ color: gridColor[i], opacity: gridOpacity, transparent: true });
                    const points = [];

                    points.push(new THREE.Vector3(gridPosition.x + j, 0.0, gridPosition.z));
                    points.push(new THREE.Vector3(gridPosition.x + j, 0.0, gridPosition.z + gridLines));

                    const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
                    const line = new THREE.Line(lineGeometry, lineMaterial);

                    linesGroup.add(line);

                    if (j % 5 == 0) {

                        var sprite = this.makeTextSprite(gridPosition.z + j,
                            { fontsize: 20, fontface: "mainFont", borderColor: { r: 255, g: 100, b: 100, a: 0.0 } });
                        sprite.position.set(gridPosition.x + j, 0.0, 0.0);
                        this.settings.targetLabelsScene.add(sprite);

                    }




                }



            }

            if (dimensions[i] === "Z") {

                for (var j = 0; j <= gridLines; j++) {
                    var lineMaterial = new THREE.LineBasicMaterial({ color: gridColor[i], opacity: gridOpacity, transparent: true });

                    const points = [];

                    points.push(new THREE.Vector3(gridPosition.x, 0.0, gridPosition.z + j));
                    points.push(new THREE.Vector3(gridPosition.x + gridLines, 0.0, gridPosition.z + j));

                    const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
                    const line = new THREE.Line(lineGeometry, lineMaterial);
                    linesGroup.add(line);

                    if (j % 5 == 0) {
                        var sprite = this.makeTextSprite(gridPosition.z + j,
                            { fontsize: 20, fontface: "mainFont", borderColor: { r: 100, g: 100, b: 255, a: 0.0 } });
                        sprite.position.set(0.0, 0.0, gridPosition.z + j);
                        this.settings.targetLabelsScene.add(sprite);
                    }


                }


            }



        }


        linesGroup.position.set(0, 0, 0);

        return linesGroup;

    }

    generate() {
        const customFont = new FontFace('mainFont', 'url(./fonts/Play-Regular.ttf)', {
            style: 'normal',
            weight: 100
        });

        customFont.load().then((loadedFont) => { // Use arrow function here
            // 'this' now correctly refers to your class instance
            document.fonts.add(loadedFont);
            //console.log('Custom font loaded successfully.');

            var gridColor = [0xffffff, 0xffffff, 0xffffff];
            var gridDimensions = ["X", "Z"];
            var gridMin = 0; // Should be a number
            var gridMax = 100; // Should be a number
            var gridLines = 100;

            // Ensure gridMin and gridMax are numbers, not arrays or Vector3 objects
            var gridGroup = this.createGrid(gridDimensions, gridMin, gridMax, gridLines, gridColor, 0.1);

            const axesHelper = new THREE.AxesHelper(5);
            // THREE.AxesHelper does not have a setColors method. Use material properties instead.
            axesHelper.material.depthTest = false; // Example adjustment
            axesHelper.position.set(0, 0, 0);

            this.settings.targetScene.add(axesHelper);
            this.settings.targetScene.add(gridGroup);
        }).catch((error) => { // Also use arrow function here for consistency
            console.error('Failed to load the custom font:', error);
        });
    }

}

export function getFormattedDateTime() {
    const now = new Date();
    const datePart = now.toLocaleDateString("en-US", {
        month: "2-digit",
        day: "2-digit",
        year: "numeric"
    });
    const timePart = now.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
    });
    return `${datePart}_${timePart}`;
}

