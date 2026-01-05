/**
 * SDF-Based Polygon Clipping for Volume Rendering
 *
 * Provides GPU-accelerated clipping using signed distance fields.
 * Optimized for 60 FPS with:
 * - Cached plane basis (computed once per fragment)
 * - Bounding box culling (fast rejection)
 * - Ray-prism intersection (skip non-clipped regions)
 *
 * @license MIT
 */

// ============================================================================
// UNIFORMS (must be declared in main shader)
// ============================================================================
// uniform bool sdfClipEnabled;
// uniform int sdfClipMode;              // 0 = subtract, 1 = add
// uniform vec3 sdfClipVertices[256];
// uniform int sdfClipCount;
// uniform vec3 sdfClipPlaneNormal;
// uniform vec3 sdfClipPlanePoint;
// uniform float sdfClipDepthMin;
// uniform float sdfClipDepthMax;
// uniform vec3 sdfCameraPosition;

// Simple clipping plane (for 2-vertex mode)
// uniform bool simpleClipEnabled;
// uniform vec3 simpleClipPlaneNormal;
// uniform float simpleClipPlaneConstant;

// ============================================================================
// CACHED VALUES (computed once per fragment)
// ============================================================================
vec3 g_perpDir1;
vec3 g_perpDir2;
vec3 g_clipBBoxMin;
vec3 g_clipBBoxMax;
vec2 g_polygonCentroid2D;
bool g_clippingInitialized = false;

// ============================================================================
// INITIALIZATION
// ============================================================================

/**
 * Initialize clipping system - call once at start of main()
 */
void initClipping(
    bool sdfClipEnabled,
    int sdfClipCount,
    vec3 sdfClipPlaneNormal,
    vec3 sdfClipPlanePoint,
    vec3 sdfClipVertices[256],
    float sdfClipDepthMax
) {
    if (g_clippingInitialized || !sdfClipEnabled || sdfClipCount < 3) return;
    g_clippingInitialized = true;

    // Create 2D coordinate system on plane (ONCE, not per sample!)
    vec3 arbitrary = abs(sdfClipPlaneNormal.x) > 0.9
        ? vec3(0.0, 1.0, 0.0)
        : vec3(1.0, 0.0, 0.0);
    g_perpDir1 = normalize(cross(sdfClipPlaneNormal, arbitrary));
    g_perpDir2 = normalize(cross(sdfClipPlaneNormal, g_perpDir1));

    // Compute 2D centroid of polygon for epsilon bias
    g_polygonCentroid2D = vec2(0.0);
    for (int i = 0; i < sdfClipCount; i++) {
        vec3 relativeVertex = sdfClipVertices[i] - sdfClipPlanePoint;
        float x = dot(relativeVertex, g_perpDir1);
        float y = dot(relativeVertex, g_perpDir2);
        g_polygonCentroid2D += vec2(x, y);
    }
    g_polygonCentroid2D /= float(sdfClipCount);

    // Compute bounding box (ONCE, not per sample!)
    g_clipBBoxMin = vec3(1e10);
    g_clipBBoxMax = vec3(-1e10);
    for (int i = 0; i < sdfClipCount; i++) {
        g_clipBBoxMin = min(g_clipBBoxMin, sdfClipVertices[i]);
        g_clipBBoxMax = max(g_clipBBoxMax, sdfClipVertices[i]);
    }

    // Extend bbox to capture all samples from camera to back plane
    vec3 backwardExtension = sdfClipPlaneNormal * -10.0;
    vec3 forwardExtension = sdfClipPlaneNormal * sdfClipDepthMax;

    g_clipBBoxMin = min(g_clipBBoxMin, g_clipBBoxMin + backwardExtension);
    g_clipBBoxMin = min(g_clipBBoxMin, g_clipBBoxMin + forwardExtension);
    g_clipBBoxMax = max(g_clipBBoxMax, g_clipBBoxMax + backwardExtension);
    g_clipBBoxMax = max(g_clipBBoxMax, g_clipBBoxMax + forwardExtension);
}

// ============================================================================
// POINT-IN-POLYGON TEST
// ============================================================================

/**
 * Test if a world point is inside the clipping polygon
 * Uses winding number algorithm with epsilon bias for precision
 */
bool isInsideClippingPolygon(
    vec3 worldPoint,
    vec3 sdfClipPlaneNormal,
    vec3 sdfClipPlanePoint,
    vec3 sdfClipVertices[256],
    int sdfClipCount,
    float sdfClipDepthMax
) {
    // Early out: depth test (cheapest - 1 dot product)
    float depth = dot(worldPoint - sdfClipPlanePoint, sdfClipPlaneNormal);
    if (depth > sdfClipDepthMax) return false;

    // Project to 2D using CACHED basis
    vec3 relativePoint = worldPoint - sdfClipPlanePoint;
    float px = dot(relativePoint, g_perpDir1);
    float py = dot(relativePoint, g_perpDir2);

    // Epsilon bias: pull test point toward centroid for boundary precision
    const float EPSILON_BIAS = 0.15;
    vec2 testPoint = vec2(px, py);
    vec2 toCentroid = g_polygonCentroid2D - testPoint;
    testPoint += toCentroid * EPSILON_BIAS;
    px = testPoint.x;
    py = testPoint.y;

    // Winding number test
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

// ============================================================================
// RAY-BBOX INTERSECTION
// ============================================================================

/**
 * Compute ray intersection with clipping bounding box
 * Returns (tEnter, tExit) or (-1, -1) if no intersection
 */
vec2 rayClipIntersection(vec3 rayOrigin, vec3 rayDir, vec2 rayBounds) {
    vec3 invDir = 1.0 / rayDir;
    vec3 tmin_tmp = (g_clipBBoxMin - rayOrigin) * invDir;
    vec3 tmax_tmp = (g_clipBBoxMax - rayOrigin) * invDir;
    vec3 tmin = min(tmin_tmp, tmax_tmp);
    vec3 tmax = max(tmin_tmp, tmax_tmp);
    float tEnter = max(max(tmin.x, tmin.y), tmin.z);
    float tExit = min(min(tmax.x, tmax.y), tmax.z);

    if (tEnter > tExit || tExit < rayBounds.x || tEnter > rayBounds.y) {
        return vec2(-1.0);
    }
    return vec2(max(tEnter, rayBounds.x), min(tExit, rayBounds.y));
}
