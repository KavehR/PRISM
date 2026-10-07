uniform sampler2D elevationMap;
uniform float elevMin;     // colour range, in heights (values × valueSign)
uniform float elevMax;
uniform float valueSign;   // +1: values are heights (up), -1: depths (down)
uniform float rescaleUp;   // radius units per metre above 0 (0 = flat)
uniform float rescaleDown; // radius units per metre below 0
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

// Height (metres, up) → radial offset.
float lift(float h) {
    return h >= 0.0 ? h * rescaleUp : h * rescaleDown;
}

float liftAt(vec2 tc, float fallback) {
    float v = texture2D(elevationMap, tc).r;
    if (v < noDataValue + 1.0) v = fallback;
    return lift(clamp(v * valueSign, elevMin, elevMax));
}

void main() {
    vUv = uv;
    float elev = texture2D(elevationMap, uv).r;
    bool isNoData = elev < (noDataValue + 1.0);
    float clamped = clamp(elev * valueSign, elevMin, elevMax);
    vElevation = isNoData ? -1.0 : (clamped - elevMin) / max(1e-6, elevMax - elevMin);

    vec3 dir = normalize(position);
    vec3 pos = position + dir * (isNoData ? 0.0 : lift(clamped));

    // Neighbor samples for displaced normal (same pattern as DEMTileRenderer).
    float dx = 1.0 / texSize.x;
    float dy = 1.0 / texSize.y;
    vec3 posL = uvToSphereDir(uv - vec2(dx, 0.0)) * (sphereRadius + liftAt(uv - vec2(dx, 0.0), elev));
    vec3 posR = uvToSphereDir(uv + vec2(dx, 0.0)) * (sphereRadius + liftAt(uv + vec2(dx, 0.0), elev));
    vec3 posU = uvToSphereDir(uv - vec2(0.0, dy)) * (sphereRadius + liftAt(uv - vec2(0.0, dy), elev));
    vec3 posD = uvToSphereDir(uv + vec2(0.0, dy)) * (sphereRadius + liftAt(uv + vec2(0.0, dy), elev));

    vec3 tangent = posR - posL;
    vec3 bitangent = posD - posU;
    vec3 normal = normalize(cross(tangent, bitangent));
    vNormal = normalMatrix * normal;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
