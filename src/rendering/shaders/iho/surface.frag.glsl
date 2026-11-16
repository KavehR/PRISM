uniform sampler2D rampTexture;
uniform float alphaMultiplier;
// The light from the camera (the camera's frame: the reference terrain's Lighting Mode "From Camera", Kaveh
// 2026-11-16); zero: the globe's Sun (world frame, from the data viewport centre's sky: GlobeViewport.js); both zero:
// a light fixed on the view, upper right (the plane's look)
uniform vec3 viewLight;
uniform vec3 sunDirection;

varying float vElevation;
varying vec3 vNormal;
varying vec2 vUv;

void main() {
    if (vElevation < 0.0) discard;
    vec4 color = texture2D(rampTexture, vec2(vElevation, 0.5));
    // vNormal is in the view's frame: the camera's light as it is, the Sun turned into it
    vec3 lightDir = dot(viewLight, viewLight) > 0.0
        ? normalize(viewLight)
        : dot(sunDirection, sunDirection) > 0.0
            ? normalize(mat3(viewMatrix) * sunDirection)
            : normalize(vec3(0.5, 1.0, 0.3));
    float diffuse = max(dot(normalize(vNormal), lightDir), 0.0);
    color.rgb *= 0.3 + diffuse * 0.7;
    gl_FragColor = vec4(color.rgb, color.a * alphaMultiplier);
}
