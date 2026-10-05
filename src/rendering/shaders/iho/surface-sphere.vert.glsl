uniform sampler2D elevationMap;
uniform float elevMin;
uniform float elevMax;
uniform float rescaleY;
uniform float noDataValue;
uniform vec2 texSize;
uniform float sphereRadius;
uniform float lonStart;
uniform float lonLength;
uniform float latStart;
uniform float latLength;

varying float vElevation;
varying vec3 vNormal;
varying vec2 vUv;

// Reconstruct sphere direction from UV using the mesh's geographic extent.
// uv.x=0 → west, uv.x=1 → east; uv.y=0 → south, uv.y=1 → north.
// GLSL twin of lonLatToSphere (src/utils/CoordinateTransforms.js):
//   x = R*cos(lat)*sin(lon), y = R*sin(lat), z = R*cos(lat)*cos(lon)
vec3 uvToSphereDir(vec2 tc) {
    float lon = lonStart + tc.x * lonLength;
    float lat = latStart + tc.y * latLength;
    float cLat = cos(lat), sLat = sin(lat);
    float cLon = cos(lon), sLon = sin(lon);
    return vec3(cLat * sLon, sLat, cLat * cLon);
}

void main() {
    vUv = uv;
    float elev = texture2D(elevationMap, uv).r;
    bool isNoData = elev < (noDataValue + 1.0);
    float clamped = clamp(elev, elevMin, elevMax);
    vElevation = isNoData ? -1.0 : (clamped - elevMin) / (elevMax - elevMin);

    vec3 dir = normalize(position);
    vec3 pos = position + dir * (isNoData ? 0.0 : clamped * rescaleY);

    // Neighbor samples for displaced normal (same pattern as DEMTileRenderer).
    float dx = 1.0 / texSize.x;
    float dy = 1.0 / texSize.y;
    float l = texture2D(elevationMap, uv - vec2(dx, 0.0)).r;
    float r = texture2D(elevationMap, uv + vec2(dx, 0.0)).r;
    float u_ = texture2D(elevationMap, uv - vec2(0.0, dy)).r;
    float d = texture2D(elevationMap, uv + vec2(0.0, dy)).r;
    if (l < noDataValue + 1.0) l = elev;
    if (r < noDataValue + 1.0) r = elev;
    if (u_ < noDataValue + 1.0) u_ = elev;
    if (d < noDataValue + 1.0) d = elev;
    float lv = clamp(l, elevMin, elevMax);
    float rv = clamp(r, elevMin, elevMax);
    float uv_ = clamp(u_, elevMin, elevMax);
    float dv_ = clamp(d, elevMin, elevMax);

    vec3 dirL = uvToSphereDir(uv - vec2(dx, 0.0));
    vec3 dirR = uvToSphereDir(uv + vec2(dx, 0.0));
    vec3 dirU = uvToSphereDir(uv - vec2(0.0, dy));
    vec3 dirD = uvToSphereDir(uv + vec2(0.0, dy));

    vec3 posL = dirL * (sphereRadius + lv * rescaleY);
    vec3 posR = dirR * (sphereRadius + rv * rescaleY);
    vec3 posU = dirU * (sphereRadius + uv_ * rescaleY);
    vec3 posD = dirD * (sphereRadius + dv_ * rescaleY);

    vec3 tangent = posR - posL;
    vec3 bitangent = posD - posU;
    vec3 normal = normalize(cross(tangent, bitangent));
    vNormal = normalMatrix * normal;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
