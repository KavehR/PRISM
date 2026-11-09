/**
 * DepthRuler.js - Depth labels beside a deep volume in the planar view: the
 * km depths of its span, at the heights the volume draws them.
 */
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

export class DepthRuler {
    /**
     * @param {THREE.Object3D} parent - Holds the labels
     * @param {number[]} depthsKm - The depths it labels, km down (depthMapping.rulerDepths)
     */
    constructor(parent, depthsKm) {
        this.parent = parent;
        this.labels = depthsKm.map((depthKm) => {
            const div = document.createElement('div');
            div.textContent = `- ${+depthKm.toFixed(1)} km`;
            Object.assign(div.style, {
                color: '#fff',
                fontSize: '10px',
                fontFamily: "'Play', sans-serif",
                textShadow: '1px 1px 3px rgba(0,0,0,0.9)',
                padding: '1px 4px',
                backgroundColor: 'rgba(0,0,0,0.55)',
                borderRadius: '3px',
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
            });
            const label = new CSS2DObject(div);
            label.userData.depthKm = depthKm;
            parent.add(label);
            return label;
        });
    }

    /** Labels at scene x, z; `yOf(depthKm)` gives each one's height. */
    place(x, z, yOf) {
        for (const label of this.labels) label.position.set(x, yOf(label.userData.depthKm), z);
    }

    setVisible(visible) {
        for (const label of this.labels) label.visible = visible;
    }

    dispose() {
        for (const label of this.labels) this.parent.remove(label);
        this.labels = [];
    }
}
