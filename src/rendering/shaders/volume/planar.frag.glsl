/**
 * Planar Volume Rendering - Fragment Shader
 *
 * GPU-accelerated volume raycasting with:
 * - ISO-surface and MIP rendering modes
 * - SDF-based polygon clipping
 * - Trilinear/bilinear interpolation
 * - Customizable color gradients
 *
 * @license MIT
 */

#version 300 es

precision highp float;
precision highp sampler3D;
precision highp sampler2D;

// ============================================================================
// VARYINGS
// ============================================================================
in vec3 vOrigin;
in vec3 vDirection;
out vec4 color;

// ============================================================================
// UNIFORMS - Volume Data
// ============================================================================
uniform sampler3D map;
uniform sampler2D gradientMap;
uniform float threshold;
uniform float steps;
uniform float opacity;
uniform float rangeMin;
uniform float rangeMax;
uniform bool Depth_Map;
uniform bool Trilinear;
uniform int raycastMode;  // 0 = ISO-surface, 1 = MIP

// ============================================================================
// UNIFORMS - Clipping
// ============================================================================
uniform float clippingValues[6];  // minX, minY, minZ, maxX, maxY, maxZ
uniform float rotationValues[3];  // rotation around X, Y, Z

// SDF Clipping
uniform bool sdfClipEnabled;
uniform int sdfClipMode;  // 0 = subtract, 1 = add
uniform vec3 sdfClipVertices[256];
uniform int sdfClipCount;
uniform vec3 sdfClipPlaneNormal;
uniform vec3 sdfClipPlanePoint;
uniform float sdfClipDepthMin;
uniform float sdfClipDepthMax;
uniform vec3 sdfCameraPosition;

// Simple clipping plane (for 2-vertex mode)
uniform bool simpleClipEnabled;
uniform vec3 simpleClipPlaneNormal;
uniform float simpleClipPlaneConstant;

// Model matrix for local-to-world transformation
uniform mat4 modelMatrix;

// ============================================================================
// CONSTANTS
// ============================================================================
const float PI = 3.14159265359;

// ============================================================================
// SDF CLIPPING - Cached values
// ============================================================================
vec3 g_perpDir1;
vec3 g_perpDir2;
vec3 g_clipBBoxMin;
vec3 g_clipBBoxMax;
vec2 g_polygonCentroid2D;
bool g_clippingInitialized = false;

// ============================================================================
// RAY-BOX INTERSECTION
// ============================================================================
vec2 hitBox(vec3 orig, vec3 dir) {
    const vec3 box_min = vec3(-0.5);
    const vec3 box_max = vec3(0.5);
    vec3 inv_dir = 1.0 / dir;
    vec3 tmin_tmp = (box_min - orig) * inv_dir;
    vec3 tmax_tmp = (box_max - orig) * inv_dir;
    vec3 tmin = min(tmin_tmp, tmax_tmp);
    vec3 tmax = max(tmin_tmp, tmax_tmp);
    float t0 = max(tmin.x, max(tmin.y, tmin.z));
    float t1 = min(tmax.x, min(tmax.y, tmax.z));
    return vec2(t0, t1);
}

// ============================================================================
// ROTATION FUNCTIONS
// ============================================================================
vec3 rotateX(vec3 p, float angle) {
    float s = sin(angle);
    float c = cos(angle);
    return vec3(p.x, c * p.y + s * p.z, -s * p.y + c * p.z);
}

vec3 rotateY(vec3 p, float angle) {
    float s = sin(angle);
    float c = cos(angle);
    return vec3(c * p.x + s * p.y, -s * p.x + c * p.y, p.z);
}

vec3 rotateZ(vec3 p, float angle) {
    float s = sin(angle);
    float c = cos(angle);
    return vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
}

// ============================================================================
// SDF CLIPPING FUNCTIONS
// ============================================================================
void initClipping() {
    if (g_clippingInitialized || !sdfClipEnabled || sdfClipCount < 3) return;
    g_clippingInitialized = true;

    vec3 arbitrary = abs(sdfClipPlaneNormal.x) > 0.9
        ? vec3(0.0, 1.0, 0.0)
        : vec3(1.0, 0.0, 0.0);
    g_perpDir1 = normalize(cross(sdfClipPlaneNormal, arbitrary));
    g_perpDir2 = normalize(cross(sdfClipPlaneNormal, g_perpDir1));

    g_polygonCentroid2D = vec2(0.0);
    for (int i = 0; i < sdfClipCount; i++) {
        vec3 relativeVertex = sdfClipVertices[i] - sdfClipPlanePoint;
        float x = dot(relativeVertex, g_perpDir1);
        float y = dot(relativeVertex, g_perpDir2);
        g_polygonCentroid2D += vec2(x, y);
    }
    g_polygonCentroid2D /= float(sdfClipCount);

    g_clipBBoxMin = vec3(1e10);
    g_clipBBoxMax = vec3(-1e10);
    for (int i = 0; i < sdfClipCount; i++) {
        g_clipBBoxMin = min(g_clipBBoxMin, sdfClipVertices[i]);
        g_clipBBoxMax = max(g_clipBBoxMax, sdfClipVertices[i]);
    }

    // Extend bounding box along the clipping plane normal
    vec3 backwardExtension = sdfClipPlaneNormal * -10.0;
    vec3 forwardExtension = sdfClipPlaneNormal * sdfClipDepthMax;
    g_clipBBoxMin = min(g_clipBBoxMin, g_clipBBoxMin + backwardExtension);
    g_clipBBoxMin = min(g_clipBBoxMin, g_clipBBoxMin + forwardExtension);
    g_clipBBoxMax = max(g_clipBBoxMax, g_clipBBoxMax + backwardExtension);
    g_clipBBoxMax = max(g_clipBBoxMax, g_clipBBoxMax + forwardExtension);
}

bool isInsideClippingPolygon(vec3 worldPoint) {
    float depth = dot(worldPoint - sdfClipPlanePoint, sdfClipPlaneNormal);
    if (depth > sdfClipDepthMax) return false;

    vec3 relativePoint = worldPoint - sdfClipPlanePoint;
    float px = dot(relativePoint, g_perpDir1);
    float py = dot(relativePoint, g_perpDir2);

    const float EPSILON_BIAS = 0.15;
    vec2 testPoint = vec2(px, py);
    vec2 toCentroid = g_polygonCentroid2D - testPoint;
    testPoint += toCentroid * EPSILON_BIAS;
    px = testPoint.x;
    py = testPoint.y;

    int windingNumber = 0;
    for (int i = 0; i < sdfClipCount; i++) {
        int j = (i + 1) % sdfClipCount;
        vec3 relativeVertexI = sdfClipVertices[i] - sdfClipPlanePoint;
        vec3 relativeVertexJ = sdfClipVertices[j] - sdfClipPlanePoint;
        float xi = dot(relativeVertexI, g_perpDir1);
        float yi = dot(relativeVertexI, g_perpDir2);
        float xj = dot(relativeVertexJ, g_perpDir1);
        float yj = dot(relativeVertexJ, g_perpDir2);

        float cross = (xj - xi) * (py - yi) - (px - xi) * (yj - yi);

        if (yi <= py && yj > py && cross > 0.0) {
            windingNumber += 1;
        } else if (yj <= py && yi > py && cross < 0.0) {
            windingNumber -= 1;
        }
    }

    return abs(windingNumber) > 0;
}

vec2 rayClipIntersection(vec3 rayOrigin, vec3 rayDir, vec2 rayBounds) {
    // Transform ray from local to world space for intersection with world-space bounding box
    vec3 worldRayOrigin = (modelMatrix * vec4(rayOrigin, 1.0)).xyz;
    vec3 worldRayDir = normalize(mat3(modelMatrix) * rayDir);

    vec3 invDir = 1.0 / worldRayDir;
    vec3 tmin_tmp = (g_clipBBoxMin - worldRayOrigin) * invDir;
    vec3 tmax_tmp = (g_clipBBoxMax - worldRayOrigin) * invDir;
    vec3 tmin = min(tmin_tmp, tmax_tmp);
    vec3 tmax = max(tmin_tmp, tmax_tmp);
    float tEnter = max(max(tmin.x, tmin.y), tmin.z);
    float tExit = min(min(tmax.x, tmax.y), tmax.z);

    if (tEnter > tExit || tExit < rayBounds.x || tEnter > rayBounds.y) {
        return vec2(-1.0);
    }
    return vec2(max(tEnter, rayBounds.x), min(tExit, rayBounds.y));
}

// ============================================================================
// SAMPLING FUNCTIONS
// ============================================================================
float bilinearSample(vec3 coord) {
    vec3 center = vec3(0.5, 0.5, 0.5);
    vec3 pc = coord - center;

    pc = rotateZ(pc, PI * rotationValues[2]);
    pc = rotateY(pc, PI * rotationValues[1]);
    pc = rotateX(pc, PI * rotationValues[0]);
    pc += center;

    if (pc.x < clippingValues[0] || pc.y < clippingValues[1] || pc.z < clippingValues[2] ||
        pc.x > clippingValues[3] || pc.y > clippingValues[4] || pc.z > clippingValues[5])
        return 0.0;

    return texture(map, coord).r;
}

float trilinearSample(vec3 coord) {
    vec3 center = vec3(0.5, 0.5, 0.5);
    vec3 pc = coord - center;

    pc = rotateZ(pc, PI * rotationValues[2]);
    pc = rotateY(pc, PI * rotationValues[1]);
    pc = rotateX(pc, PI * rotationValues[0]);
    pc += center;

    if (pc.x < clippingValues[0] || pc.y < clippingValues[1] || pc.z < clippingValues[2] ||
        pc.x > clippingValues[3] || pc.y > clippingValues[4] || pc.z > clippingValues[5])
        return 0.0;

    vec3 texSize = vec3(textureSize(map, 0));
    vec3 texelCoord = coord * texSize - 0.5;
    vec3 base = floor(texelCoord);
    vec3 frac = texelCoord - base;
    vec3 baseTex = base / texSize;
    vec3 nextTex = (base + vec3(1.0)) / texSize;

    float c000 = texture(map, baseTex).r;
    float c100 = texture(map, vec3(nextTex.x, baseTex.y, baseTex.z)).r;
    float c010 = texture(map, vec3(baseTex.x, nextTex.y, baseTex.z)).r;
    float c110 = texture(map, vec3(nextTex.x, nextTex.y, baseTex.z)).r;
    float c001 = texture(map, vec3(baseTex.x, baseTex.y, nextTex.z)).r;
    float c101 = texture(map, vec3(nextTex.x, baseTex.y, nextTex.z)).r;
    float c011 = texture(map, vec3(baseTex.x, nextTex.y, nextTex.z)).r;
    float c111 = texture(map, nextTex).r;

    float c00 = mix(c000, c100, frac.x);
    float c10 = mix(c010, c110, frac.x);
    float c01 = mix(c001, c101, frac.x);
    float c11 = mix(c011, c111, frac.x);
    float c0 = mix(c00, c10, frac.y);
    float c1 = mix(c01, c11, frac.y);
    return mix(c0, c1, frac.z);
}

vec3 normal(vec3 coord) {
    float step = 0.01;
    float x = bilinearSample(coord + vec3(-step, 0.0, 0.0)) - bilinearSample(coord + vec3(step, 0.0, 0.0));
    float y = bilinearSample(coord + vec3(0.0, -step, 0.0)) - bilinearSample(coord + vec3(0.0, step, 0.0));
    float z = bilinearSample(coord + vec3(0.0, 0.0, -step)) - bilinearSample(coord + vec3(0.0, 0.0, step));
    return normalize(vec3(x, y, z));
}

vec3 temperatureColor(float t) {
    return texture(gradientMap, vec2(t, 0.5)).rgb;
}

// ============================================================================
// MAIN
// ============================================================================
void main() {
    vec3 rayDir = normalize(vDirection);
    vec2 bounds = hitBox(vOrigin, rayDir);

    if (bounds.x > bounds.y) discard;
    bounds.x = max(bounds.x, 0.0);

    // Simple clipping plane test
    if (simpleClipEnabled) {
        float d1 = dot(vOrigin, simpleClipPlaneNormal) + simpleClipPlaneConstant;
        vec3 endPoint = vOrigin + bounds.y * rayDir;
        float d2 = dot(endPoint, simpleClipPlaneNormal) + simpleClipPlaneConstant;
        if (d1 < 0.0 && d2 < 0.0) discard;
    }

    // Initialize SDF clipping
    if (sdfClipEnabled && sdfClipCount >= 3) {
        initClipping();
    }

    // Compute ray-clipping intersection
    vec2 clipRegion = vec2(-1.0);
    if (sdfClipEnabled && sdfClipCount >= 3) {
        clipRegion = rayClipIntersection(vOrigin, rayDir, bounds);
    }

    vec3 p = vOrigin + bounds.x * rayDir;
    vec3 inc = 1.0 / abs(rayDir);
    float delta = min(inc.x, min(inc.y, inc.z));
    delta /= steps;

    if (raycastMode == 0) {
        // ISO-SURFACE mode
        for (float t = bounds.x; t < bounds.y; t += delta) {
            bool shouldRender = true;
            if (sdfClipEnabled && sdfClipCount >= 3) {
                // Transform local position to world space for polygon test
                vec3 worldP = (modelMatrix * vec4(p, 1.0)).xyz;
                bool isInside = isInsideClippingPolygon(worldP);
                shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
            }

            if (shouldRender) {
                float d = Trilinear ? trilinearSample(p + 0.5) : bilinearSample(p + 0.5);

                if (d > rangeMin && d < rangeMax) {
                    vec3 gradientColor = temperatureColor(d);
                    vec3 N = normal(p + 0.5);
                    vec3 L = vec3(-0.577, 0.577, 0.577);
                    vec3 L2 = vec3(-0.577, -0.577, -0.577);
                    float diff = max(dot(N, L), 0.2);
                    float diff2 = max(dot(N, L2), 0.2);
                    color.rgb = (diff + diff2) * gradientColor;
                    color.a = opacity;
                    break;
                }
            }
            p += rayDir * delta;
        }
        if (color.a == 0.0) discard;

    } else {
        // MIP mode
        vec4 accColor = vec4(0.0);
        for (float t = bounds.x; t < bounds.y; t += delta) {
            if (accColor.a > 0.98) break;

            bool shouldRender = true;
            if (sdfClipEnabled && sdfClipCount >= 3) {
                // Transform local position to world space for polygon test
                vec3 worldP = (modelMatrix * vec4(p, 1.0)).xyz;
                bool isInside = isInsideClippingPolygon(worldP);
                shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
            }

            if (shouldRender) {
                float d = Trilinear ? trilinearSample(p + 0.5) : bilinearSample(p + 0.5);

                if (d > rangeMin && d < rangeMax) {
                    vec3 gradientColor = temperatureColor(d);
                    vec3 N = normal(p + 0.5);
                    vec3 L = normalize(vec3(1.0, 1.0, 1.0));
                    float diff = max(dot(N, L), 0.3);
                    gradientColor *= diff;
                    float alpha = 0.08 * (1.0 + d * 0.5);
                    accColor.rgb += gradientColor * alpha * (1.0 - accColor.a);
                    accColor.a += alpha * (1.0 - accColor.a);
                }
            }
            p += rayDir * delta;
        }
        if (accColor.a < 0.01) discard;
        color = accColor;
    }
}
