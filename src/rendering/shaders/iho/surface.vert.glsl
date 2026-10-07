uniform sampler2D elevationMap;
uniform float elevMin;     // colour range, in heights (values × valueSign)
uniform float elevMax;
uniform float valueSign;   // +1: values are heights (up), -1: depths (down)
uniform float rescaleUp;   // world units per metre above 0 (0 = flat)
uniform float rescaleDown; // world units per metre below 0
uniform float noDataValue;
uniform vec2 texSize;
uniform vec2 uvOffset;     // part of the grid this plane covers (viewport clip)
uniform vec2 uvScale;

varying float vElevation;
varying vec3 vNormal;
varying vec2 vUv;

// Height (metres, up) at a grid position → displacement along local z.
float lift(float h) {
    return h >= 0.0 ? h * rescaleUp : h * rescaleDown;
}

float liftAt(vec2 tc, float fallback) {
    float v = texture2D(elevationMap, tc).r;
    if (v < noDataValue + 1.0) v = fallback;
    return lift(clamp(v * valueSign, elevMin, elevMax));
}

void main() {
    vec2 tc = uvOffset + uv * uvScale;
    vUv = tc;
    float elev = texture2D(elevationMap, tc).r;
    bool isNoData = elev < (noDataValue + 1.0);
    float clamped = clamp(elev * valueSign, elevMin, elevMax);
    vElevation = isNoData ? -1.0 : (clamped - elevMin) / max(1e-6, elevMax - elevMin);

    vec3 pos = position;
    pos.z = isNoData ? 0.0 : lift(clamped);

    // Surface normal (local frame, z up) from neighbouring samples; the
    // plane spans uvScale of the grid over one local unit.
    float dx = 1.0 / texSize.x;
    float dy = 1.0 / texSize.y;
    float hl = liftAt(tc - vec2(dx, 0.0), elev);
    float hr = liftAt(tc + vec2(dx, 0.0), elev);
    float hs = liftAt(tc - vec2(0.0, dy), elev);
    float hn = liftAt(tc + vec2(0.0, dy), elev);
    vec3 normal = normalize(vec3((hl - hr) * uvScale.x / (2.0 * dx), (hs - hn) * uvScale.y / (2.0 * dy), 1.0));
    vNormal = normalMatrix * normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
