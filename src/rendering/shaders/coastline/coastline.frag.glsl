/**
 * Coastline Rendering - Fragment Shader
 *
 * View-dependent opacity for spherical coastline rendering
 * Front-facing lines are more opaque than back-facing
 *
 * @license MIT
 */

uniform vec3 color;
uniform float baseOpacity;

varying vec3 vPosition;
varying vec3 vViewDirection;

void main() {
    // Calculate the normal at this point (radial direction from sphere center)
    vec3 normal = normalize(vPosition);

    // Calculate how much this point faces the camera
    float facing = dot(normal, vViewDirection);

    // Map facing from [-1, 1] to opacity range
    // facing = 1.0 (front): full opacity
    // facing = 0.0 (side): medium opacity
    // facing = -1.0 (back): very low opacity
    float opacity = mix(0.05, baseOpacity, smoothstep(-1.0, 0.5, facing));

    gl_FragColor = vec4(color, opacity);
}
