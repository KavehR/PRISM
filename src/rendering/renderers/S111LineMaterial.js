/**
 * S111LineMaterial.js - Line material of the vector-field meshes (arrows,
 * particle trails, smoke trails): a colour and an alpha per vertex, faded by
 * the layer's opacity, cut by the renderer's frame clip planes.
 */
import * as THREE from 'three';

/**
 * @param {number} opacity - 0..1 (uOpacity)
 * @param {THREE.Plane[]} clipPlanes - Shared with the renderer, which moves them
 * @returns {THREE.ShaderMaterial}
 */
export function createS111LineMaterial(opacity, clipPlanes) {
    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: false, // drawn over the volume raymarcher and the terrain
        clipping: true,
        clippingPlanes: clipPlanes,
        uniforms: { uOpacity: { value: opacity } },
        vertexShader: /* glsl */ `
            #include <clipping_planes_pars_vertex>
            attribute vec3 color;
            attribute float alpha;
            varying vec3 vColor;
            varying float vAlpha;
            void main() {
                vColor = color;
                vAlpha = alpha;
                vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                gl_Position = projectionMatrix * mvPosition;
                #include <clipping_planes_vertex>
            }
        `,
        fragmentShader: /* glsl */ `
            #include <clipping_planes_pars_fragment>
            uniform float uOpacity;
            varying vec3 vColor;
            varying float vAlpha;
            void main() {
                #include <clipping_planes_fragment>
                gl_FragColor = vec4(vColor, vAlpha * uOpacity);
            }
        `,
    });
}
