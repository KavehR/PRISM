uniform sampler2D elevationMap;
uniform float elevMin;
uniform float elevMax;
uniform float rescaleY;
uniform float noDataValue;
uniform vec2 texSize;

varying float vElevation;
varying vec3 vNormal;
varying vec2 vUv;

void main() {
    vUv = uv;
    float elev = texture2D(elevationMap, uv).r;
    bool isNoData = elev < (noDataValue + 1.0);
    float clamped = clamp(elev, elevMin, elevMax);
    vElevation = isNoData ? -1.0 : (clamped - elevMin) / (elevMax - elevMin);

    vec3 pos = position;
    pos.z = isNoData ? 0.0 : clamped * rescaleY;

    // Normal from neighboring samples
    float dx = 1.0 / texSize.x;
    float dy = 1.0 / texSize.y;
    float l = texture2D(elevationMap, uv - vec2(dx, 0.0)).r;
    float r = texture2D(elevationMap, uv + vec2(dx, 0.0)).r;
    float u = texture2D(elevationMap, uv - vec2(0.0, dy)).r;
    float d = texture2D(elevationMap, uv + vec2(0.0, dy)).r;
    if (l < noDataValue + 1.0) l = elev;
    if (r < noDataValue + 1.0) r = elev;
    if (u < noDataValue + 1.0) u = elev;
    if (d < noDataValue + 1.0) d = elev;

    vec3 normal = normalize(vec3(
        (l - r) * rescaleY,
        2.0,
        (u - d) * rescaleY
    ));
    vNormal = normalMatrix * normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
