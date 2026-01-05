/**
 * Coastline Rendering - Vertex Shader
 *
 * Passes position and view direction for view-dependent opacity
 *
 * @license MIT
 */

varying vec3 vPosition;
varying vec3 vViewDirection;

void main() {
    vPosition = position;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vViewDirection = normalize(cameraPosition - worldPosition.xyz);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
