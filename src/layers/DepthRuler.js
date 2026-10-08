/**
 * DepthRuler.js - Depth labels beside a deep volume in the planar view: the
 * km depths of its span, at the heights the volume draws them.
 */
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

const RULER_DEPTHS_KM = [5, 50, 100, 200, 400, 660, 1000, 1500, 2000, 2815];

export class DepthRuler {
    /**
     * @param {THREE.Object3D} parent - Holds the labels
     * @param {[number, number]} spanKm - The volume's depth span, km down (top, bottom)
     */
    constructor(parent, [topKm, bottomKm]) {
        this.parent = parent;
        this.labels = RULER_DEPTHS_KM.filter((d) => d >= topKm - 1e-6 && d <= bottomKm + 1e-6).map((depthKm) => {
            const div = document.createElement('div');
            div.textContent = `- ${depthKm} km`;
            Object.assign(div.style, {
                color: '#fff',
                fontSize: '10px',
                fontFamily: 'monospace',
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
