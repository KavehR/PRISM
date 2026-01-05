/**
 * Spherical Volume Rendering - Vertex Shader
 *
 * Sets up ray origin and direction for spherical shell raycasting
 * Supports both perspective and orthographic projections
 *
 * @license MIT
 */

#version 300 es

in vec3 position;

uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPos;
uniform vec3 cameraDirection;
uniform bool isOrthographic;

out vec3 vOrigin;
out vec3 vDirection;

void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);

    if (isOrthographic) {
        // Orthographic: rays are parallel
        vOrigin = worldPos.xyz;
        vDirection = normalize(cameraDirection);
    } else {
        // Perspective: rays converge to camera position
        vOrigin = cameraPos;
        vDirection = worldPos.xyz - cameraPos;
    }

    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
