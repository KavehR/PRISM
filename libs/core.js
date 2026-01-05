import * as THREE from 'three';
import { uuidv7 } from "./uuidv7-main/dist/index.js";
import { getFormattedDateTime } from './helpers.js';

export class SceneGraph {

    constructor(user, metaData) {
        this.id = getFormattedDateTime()+"_"+user.firstName+"_"+user.lastName+"_"+uuidv7(); // Unique ID object with various data such as date/creation time, author, etc.
        this.metaData = metaData;
        this.root = new THREE.Object3D();
        //this.settings = settings; // Object containing various elements entities like camera, lights, etc.

        //this.validate();
    }
}