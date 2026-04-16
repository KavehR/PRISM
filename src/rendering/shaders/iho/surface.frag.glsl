uniform sampler2D rampTexture;
uniform float alphaMultiplier;

varying float vElevation;
varying vec3 vNormal;
varying vec2 vUv;

void main() {
    if (vElevation < 0.0) discard;
    vec4 color = texture2D(rampTexture, vec2(vElevation, 0.5));
    vec3 lightDir = normalize(vec3(0.5, 1.0, 0.3));
    float diffuse = max(dot(normalize(vNormal), lightDir), 0.0);
    color.rgb *= 0.3 + diffuse * 0.7;
    gl_FragColor = vec4(color.rgb, color.a * alphaMultiplier);
}
