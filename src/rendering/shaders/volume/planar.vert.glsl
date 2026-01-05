/**
 * Planar Volume Rendering - Vertex Shader
 *
 * Sets up ray origin and direction for volume raycasting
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
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);

    if (isOrthographic) {
        // Orthographic: rays are parallel, origin is on the near plane
        vec3 worldPos = vec3(modelMatrix * vec4(position, 1.0));
        vec3 camDir = normalize(cameraDirection);

        // Set origin at the vertex position projected onto camera's near plane
        vOrigin = position;
        // All rays point in the same direction (camera forward)
        vDirection = vec3(inverse(modelMatrix) * vec4(camDir, 0.0)).xyz;
    } else {
        // Perspective: rays converge to camera position
        vOrigin = vec3(inverse(modelMatrix) * vec4(cameraPos, 1.0)).xyz;
        vDirection = position - vOrigin;
    }

    gl_Position = projectionMatrix * mvPosition;
}
