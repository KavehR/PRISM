import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
class Entity {
    // Constructor method to initialize a new research data parameter instance
    constructor(id, info, elements) {
        this.id = id; // Unique ID object with various data such as date/creation time, author, etc.
        this.info = info; // Metadata object about the entity
        this.elements = elements; // Object containing various elements entities like camera, lights, etc.

        this.validate();
    }

    // Validation method to ensure data integrity
    validate() {
        if (!this.id || typeof this.id !== 'object') throw new Error('Invalid ID');
        if (!this.info || typeof this.info !== 'object') throw new Error('Invalid info');
        if (!this.elements || typeof this.elements !== 'object') throw new Error('Invalid elements');
    }
}

class Element {

    constructor(id, info, element) {
        this.id = id; // Unique ID object with various data such as date/creation time, author, etc.
        this.info = info; // Metadata object about the entity
        this.element = element; // Object containing various elements entities like camera, lights, etc.

        this.validate();
    }

    // Validation method to ensure data integrity
    validate() {
        if (!this.id || typeof this.id !== 'object') throw new Error('Invalid ID');
        if (!this.info || typeof this.info !== 'object') throw new Error('Invalid info');
        if (!this.element || typeof this.element !== 'object') throw new Error('Invalid element');
    }

}

class Variable {

    constructor(id, info, data) {
        this.id = id; // Unique ID object with various data such as date/creation time, author, etc.
        this.info = info; // Metadata object about the entity
        this.data = data; // Object containing various elements entities like camera, lights, etc.

        this.validate();
    }

    // Validation method to ensure data integrity
    validate() {
        if (!this.id || typeof this.id !== 'object') throw new Error('Invalid ID');
        if (!this.info || typeof this.info !== 'object') throw new Error('Invalid info');
        if (!this.data || typeof this.data !== 'object') throw new Error('Invalid data');
    }

}

class Parameter {

    constructor(id, info, data) {
        this.id = id; // Unique ID object with various data such as date/creation time, author, etc.
        this.info = info; // Metadata object about the entity
        this.settings = settings; // Object containing various elements entities like camera, lights, etc.

        this.validate();
    }

    // Validation method to ensure data integrity
    validate() {
        if (!this.id || typeof this.id !== 'object') throw new Error('Invalid ID');
        if (!this.info || typeof this.info !== 'object') throw new Error('Invalid info');
        if (!this.settings || typeof this.settings !== 'object') throw new Error('Invalid settings');
    }

}

class ThickGridHelper extends THREE.Object3D {
    constructor(size = 10, divisions = 10, color1 = 0x444444, color2 = 0x888888, lineThickness = 0.1) {
        super();

        const center = divisions / 2;
        const step = size / divisions;
        const halfSize = size / 2;

        const material1 = new THREE.MeshBasicMaterial({ color: color1 });
        const material2 = new THREE.MeshBasicMaterial({ color: color2 });

        for (let i = 0; i <= divisions; i++) {
            const offset = -halfSize + i * step;

            // Lines parallel to X-axis (constant Z)
            const geometryX = new THREE.BoxGeometry(size, lineThickness, lineThickness);
            const lineX = new THREE.Mesh(geometryX, i === center ? material1 : material2);
            lineX.position.y = 0;
            lineX.position.z = offset;
            this.add(lineX);

            // Lines parallel to Z-axis (constant X)
            const geometryZ = new THREE.BoxGeometry(lineThickness, lineThickness, size);
            const lineZ = new THREE.Mesh(geometryZ, i === center ? material1 : material2);
            lineZ.position.y = 0;
            lineZ.position.x = offset;
            this.add(lineZ);
        }
    }
}




/*
WORKSPACE = set of entities can be saved as compressed JSON file
ENTITY = set of datasets and/or custom subsets
DATASET AND SUBSET = metadata and set of variables, parameters and helpers
VARIABLE = Local or URL data stream
PARAMETER = constants and functions affecting a given variable
HELPER = Grid, axis, transformation tools (translate, rotate, scale), clipping planes
*/