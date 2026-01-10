/**
 * Spherical Volume Rendering - Fragment Shader
 *
 * GPU-accelerated spherical shell raycasting with:
 * - Inner/outer radius boundaries
 * - ISO-surface and MIP rendering modes
 * - SDF-based polygon clipping
 * - Multi-light shading for uniform coverage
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
uniform float rangeMin;
uniform float rangeMax;
uniform float steps;
uniform float innerRadius;
uniform float outerRadius;
uniform int raycastMode;  // 0 = ISO-surface, 1 = MIP
uniform float lightIntensity;
uniform float ambientLight;
uniform bool Trilinear;

// ============================================================================
// UNIFORMS - Clipping
// ============================================================================
uniform float clippingValues[6];
uniform float rotationValues[3];

// SDF Clipping
uniform bool sdfClipEnabled;
uniform int sdfClipMode;
uniform vec3 sdfClipVertices[256];
uniform int sdfClipCount;
uniform vec3 sdfClipPlaneNormal;
uniform vec3 sdfClipPlanePoint;
uniform float sdfClipDepthMin;
uniform float sdfClipDepthMax;
uniform vec3 sdfCameraPosition;

// Simple clipping plane
uniform bool simpleClipEnabled;
uniform vec3 simpleClipPlaneNormal;
uniform float simpleClipPlaneConstant;

// ============================================================================
// CONSTANTS
// ============================================================================
const float PI = 3.14159265359;
const float EARTH_RADIUS = 6371.0;
const float MAX_DEPTH = 2815.5;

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
// SPHERE INTERSECTION
// ============================================================================
vec2 intersectSphere(vec3 origin, vec3 direction, float radius) {
    float a = dot(direction, direction);
    float b = 2.0 * dot(origin, direction);
    float c = dot(origin, origin) - radius * radius;
    float discriminant = b * b - 4.0 * a * c;
    if (discriminant < 0.0) return vec2(-1.0, -1.0);
    float sqrtDisc = sqrt(discriminant);
    float t1 = (-b - sqrtDisc) / (2.0 * a);
    float t2 = (-b + sqrtDisc) / (2.0 * a);
    return vec2(t1, t2);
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

// ============================================================================
// SAMPLING FUNCTIONS
// ============================================================================
float sampleSphericalBilinear(vec3 pos) {
    float r = length(pos);
    if (r < innerRadius || r > outerRadius) return 0.0;

    float depthKm = (outerRadius - r) * EARTH_RADIUS;
    float z = clamp(depthKm / MAX_DEPTH, 0.0, 1.0);

    float lon = atan(pos.x, pos.z);
    float lat = asin(clamp(pos.y / r, -1.0, 1.0));

    float x = (lon + PI) / (2.0 * PI);
    float y = 0.5 - (lat / PI);

    vec3 texCoord = vec3(x, y, z);
    vec3 center = vec3(0.5, 0.5, 0.5);
    vec3 tc = texCoord - center;

    tc = rotateZ(tc, PI * rotationValues[2]);
    tc = rotateY(tc, PI * rotationValues[1]);
    tc = rotateX(tc, PI * rotationValues[0]);
    tc += center;

    if (tc.x < clippingValues[0] || tc.y < clippingValues[1] || tc.z < clippingValues[2] ||
        tc.x > clippingValues[3] || tc.y > clippingValues[4] || tc.z > clippingValues[5]) {
        return 0.0;
    }

    return texture(map, vec3(x, y, z)).r;
}

float sampleSphericalTrilinear(vec3 pos) {
    float r = length(pos);
    if (r < innerRadius || r > outerRadius) return 0.0;

    float depthKm = (outerRadius - r) * EARTH_RADIUS;
    float z = clamp(depthKm / MAX_DEPTH, 0.0, 1.0);

    float lon = atan(pos.x, pos.z);
    float lat = asin(clamp(pos.y / r, -1.0, 1.0));

    float x = (lon + PI) / (2.0 * PI);
    float y = 0.5 - (lat / PI);

    vec3 texCoord = vec3(x, y, z);
    vec3 center = vec3(0.5, 0.5, 0.5);
    vec3 tc = texCoord - center;

    tc = rotateZ(tc, PI * rotationValues[2]);
    tc = rotateY(tc, PI * rotationValues[1]);
    tc = rotateX(tc, PI * rotationValues[0]);
    tc += center;

    if (tc.x < clippingValues[0] || tc.y < clippingValues[1] || tc.z < clippingValues[2] ||
        tc.x > clippingValues[3] || tc.y > clippingValues[4] || tc.z > clippingValues[5]) {
        return 0.0;
    }

    vec3 coord = vec3(x, y, z);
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

float sampleSpherical(vec3 pos) {
    return Trilinear ? sampleSphericalTrilinear(pos) : sampleSphericalBilinear(pos);
}

vec3 calculateNormal(vec3 pos) {
    float eps = 0.02;

    float dx = sampleSpherical(pos + vec3(eps, 0.0, 0.0)) - sampleSpherical(pos - vec3(eps, 0.0, 0.0));
    float dy = sampleSpherical(pos + vec3(0.0, eps, 0.0)) - sampleSpherical(pos - vec3(0.0, eps, 0.0));
    float dz = sampleSpherical(pos + vec3(0.0, 0.0, eps)) - sampleSpherical(pos - vec3(0.0, 0.0, eps));

    vec3 grad = vec3(dx, dy, dz);
    float gradLen = length(grad);

    if (gradLen < 0.001) {
        return normalize(pos);
    }

    vec3 gradNormal = grad / gradLen;
    vec3 radialNormal = normalize(pos);
    return normalize(mix(radialNormal, gradNormal, 0.7));
}

vec3 temperatureColor(float t) {
    return texture(gradientMap, vec2(t, 0.5)).rgb;
}

// ============================================================================
// MAIN
// ============================================================================
void main() {
    vec3 rayDir = normalize(vDirection);
    vec2 outerHit = intersectSphere(vOrigin, rayDir, outerRadius);
    vec2 innerHit = intersectSphere(vOrigin, rayDir, innerRadius);

    if (outerHit.x > outerHit.y || outerHit.y < 0.0) discard;

    // Simple clipping plane test
    if (simpleClipEnabled) {
        float d1 = dot(vOrigin, simpleClipPlaneNormal) + simpleClipPlaneConstant;
        vec3 endPoint = vOrigin + outerHit.y * rayDir;
        float d2 = dot(endPoint, simpleClipPlaneNormal) + simpleClipPlaneConstant;
        if (d1 < 0.0 && d2 < 0.0) discard;
    }

    // Initialize SDF clipping
    if (sdfClipEnabled && sdfClipCount >= 3) {
        initClipping();
    }

    // Determine ray segments
    float seg1Start = max(outerHit.x, 0.0);
    float seg1End = outerHit.y;
    float seg2Start = -1.0;
    float seg2End = -1.0;

    bool hitsInnerSphere = (innerHit.x >= 0.0 && innerHit.x <= outerHit.y);

    if (hitsInnerSphere) {
        seg1End = innerHit.x;
        seg2Start = innerHit.y;
        seg2End = outerHit.y;

        if (seg1Start >= seg1End) seg1Start = seg1End = -1.0;
        if (seg2Start >= seg2End || seg2Start < 0.0) seg2Start = seg2End = -1.0;
    }

    if (seg1Start < 0.0 && seg2Start < 0.0) discard;

    float totalDistance = 0.0;
    if (seg1Start >= 0.0) totalDistance += (seg1End - seg1Start);
    if (seg2Start >= 0.0) totalDistance += (seg2End - seg2Start);
    float delta = totalDistance / steps;

    // Compute ray-clipping intersection
    vec2 clipRegion = vec2(-1.0);
    if (sdfClipEnabled && sdfClipCount >= 3) {
        clipRegion = rayClipIntersection(vOrigin, rayDir, vec2(max(seg1Start, 0.0), max(seg2End, seg1End)));
    }

    if (raycastMode == 0) {
        // ISO-SURFACE mode
        vec4 accColor = vec4(0.0);
        float firstHitDepth = -1.0;

        // March through first segment
        if (seg1Start >= 0.0) {
            for (float t = seg1Start; t < seg1End; t += delta) {
                vec3 pos = vOrigin + t * rayDir;

                bool shouldRender = true;
                if (clipRegion.x >= 0.0 && t >= clipRegion.x && t <= clipRegion.y) {
                    bool isInside = isInsideClippingPolygon(pos);
                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                } else if (sdfClipMode == 1) {
                    shouldRender = false;
                }

                if (shouldRender) {
                    float value = sampleSpherical(pos);

                    if (value > rangeMin && value < rangeMax) {
                        if (firstHitDepth < 0.0) firstHitDepth = t;

                        float distFromFirstHit = abs(t - firstHitDepth);
                        if (distFromFirstHit < delta * 3.0) {
                            vec3 gradientColor = temperatureColor(value);
                            vec3 normal = calculateNormal(pos);

                            vec3 light1 = normalize(vec3(1.0, 1.0, 1.0));
                            vec3 light2 = normalize(vec3(-1.0, 1.0, -1.0));
                            vec3 light3 = normalize(vec3(0.0, -1.0, 1.0));

                            float diff1 = max(dot(normal, light1), 0.0) * 0.3;
                            float diff2 = max(dot(normal, light2), 0.0) * 0.2;
                            float diff3 = max(dot(normal, light3), 0.0) * 0.2;

                            float diffuse = (diff1 + diff2 + diff3) * lightIntensity + ambientLight * 1.2;

                            vec3 litColor = gradientColor * diffuse;
                            float alpha = 0.4;

                            accColor.rgb += litColor * alpha * (1.0 - accColor.a);
                            accColor.a += alpha * (1.0 - accColor.a);

                            if (accColor.a > 0.95) break;
                        } else if (accColor.a > 0.1) {
                            break;
                        }
                    }
                }
            }
        }

        // March through second segment
        if (seg2Start >= 0.0 && accColor.a < 0.95) {
            for (float t = seg2Start; t < seg2End; t += delta) {
                vec3 pos = vOrigin + t * rayDir;

                bool shouldRender = true;
                if (clipRegion.x >= 0.0 && t >= clipRegion.x && t <= clipRegion.y) {
                    bool isInside = isInsideClippingPolygon(pos);
                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                } else if (sdfClipMode == 1) {
                    shouldRender = false;
                }

                if (shouldRender) {
                    float value = sampleSpherical(pos);

                    if (value > rangeMin && value < rangeMax) {
                        if (firstHitDepth < 0.0) firstHitDepth = t;

                        float distFromFirstHit = abs(t - firstHitDepth);
                        if (distFromFirstHit < delta * 3.0) {
                            vec3 gradientColor = temperatureColor(value);
                            vec3 normal = calculateNormal(pos);

                            vec3 light1 = normalize(vec3(1.0, 1.0, 1.0));
                            vec3 light2 = normalize(vec3(-1.0, 1.0, -1.0));
                            vec3 light3 = normalize(vec3(0.0, -1.0, 1.0));

                            float diff1 = max(dot(normal, light1), 0.0) * 0.3;
                            float diff2 = max(dot(normal, light2), 0.0) * 0.2;
                            float diff3 = max(dot(normal, light3), 0.0) * 0.2;

                            float diffuse = (diff1 + diff2 + diff3) * lightIntensity + ambientLight * 1.2;

                            vec3 litColor = gradientColor * diffuse;
                            float alpha = 0.4;

                            accColor.rgb += litColor * alpha * (1.0 - accColor.a);
                            accColor.a += alpha * (1.0 - accColor.a);

                            if (accColor.a > 0.95) break;
                        } else if (accColor.a > 0.1) {
                            break;
                        }
                    }
                }
            }
        }

        if (accColor.a < 0.1) discard;
        color = vec4(accColor.rgb, 1.0);

    } else {
        // MIP mode
        vec4 accColor = vec4(0.0);

        if (seg1Start >= 0.0) {
            for (float t = seg1Start; t < seg1End; t += delta) {
                if (accColor.a > 0.98) break;
                vec3 pos = vOrigin + t * rayDir;

                bool shouldRender = true;
                if (clipRegion.x >= 0.0 && t >= clipRegion.x && t <= clipRegion.y) {
                    bool isInside = isInsideClippingPolygon(pos);
                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                } else if (sdfClipMode == 1) {
                    shouldRender = false;
                }

                if (shouldRender) {
                    float value = sampleSpherical(pos);

                    if (value > rangeMin && value < rangeMax) {
                        vec3 gradientColor = temperatureColor(value);
                        vec3 normal = calculateNormal(pos);
                        vec3 lightDir = normalize(vec3(1.0, 1.0, 1.0));
                        float diff = max(dot(normal, lightDir), 0.3);
                        gradientColor *= diff * lightIntensity;

                        float depth = (outerRadius - length(pos)) / (outerRadius - innerRadius);
                        float alpha = 0.08 * (1.0 + value * 0.5) * (0.5 + depth);

                        accColor.rgb += gradientColor * alpha * (1.0 - accColor.a);
                        accColor.a += alpha * (1.0 - accColor.a);
                    }
                }
            }
        }

        if (seg2Start >= 0.0 && accColor.a < 0.98) {
            for (float t = seg2Start; t < seg2End; t += delta) {
                if (accColor.a > 0.98) break;
                vec3 pos = vOrigin + t * rayDir;

                bool shouldRender = true;
                if (clipRegion.x >= 0.0 && t >= clipRegion.x && t <= clipRegion.y) {
                    bool isInside = isInsideClippingPolygon(pos);
                    shouldRender = (sdfClipMode == 0) ? !isInside : isInside;
                } else if (sdfClipMode == 1) {
                    shouldRender = false;
                }

                if (shouldRender) {
                    float value = sampleSpherical(pos);

                    if (value > rangeMin && value < rangeMax) {
                        vec3 gradientColor = temperatureColor(value);
                        vec3 normal = calculateNormal(pos);
                        vec3 lightDir = normalize(vec3(1.0, 1.0, 1.0));
                        float diff = max(dot(normal, lightDir), 0.3);
                        gradientColor *= diff * lightIntensity;

                        float depth = (outerRadius - length(pos)) / (outerRadius - innerRadius);
                        float alpha = 0.08 * (1.0 + value * 0.5) * (0.5 + depth);

                        accColor.rgb += gradientColor * alpha * (1.0 - accColor.a);
                        accColor.a += alpha * (1.0 - accColor.a);
                    }
                }
            }
        }

        if (accColor.a < 0.01) discard;
        color = accColor;
    }
}
