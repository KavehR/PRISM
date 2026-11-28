/**
 * terrainShading.js - The GLSL the terrain's atlas materials share: on the plane and the globe's Visible Patch
 * (DEMTileRenderer's atlas material) and on the globe's Quadtree (GlobeQuadtree.js). The tile atlas's uniforms and
 * height lookup, the draped tiles', the plane's light, and the atlas fragment shader's declarations and its colour
 * and lighting (the ramp or the debug land / water colours, the draped tiles or picture over it, Lighting Mode with
 * the globe's Sun, the shading models, ambient occlusion, contours, opacity): one copy, so the two structures cannot
 * drift apart (Kaveh 2026-11-20, "Globe Quadtree": "Shared shading").
 *
 * @license MIT
 */
import * as THREE from 'three';
import { PICTURE_SCALE_GLSL, pictureScaleUniforms } from '../pictureScale.js';

/**
 * The GPU tile atlas's uniforms and its height lookup (sampleAtlas: tile map, packed slot, parent
 * fallback), shared by the atlas vertex shader and the mesh height bake (bakeHeights).
 */
export const ATLAS_UNIFORMS_GLSL = `
            precision highp sampler2DArray;

            // Atlas-specific
            // One sampler per atlas array texture.  GLSL ES 3.00 cannot
            // index an array of samplers dynamically, so the slot decode
            // picks between them with an explicit branch chain.
            uniform sampler2DArray tileAtlas0;
            uniform sampler2DArray tileAtlas1;
            uniform sampler2DArray tileAtlas2;
            uniform sampler2DArray tileAtlas3;
            uniform sampler2DArray tileAtlas4;
            uniform sampler2DArray tileAtlas5;
            uniform float atlasLayersPerTex;
            uniform vec2 visibleTileCount;   // (tilesX, tilesY) as float
            uniform vec2 tileOrigin;         // (startX, startY) as float
            // Tile indirection map (RGBA32F, one texel per visible tile):
            //   r = atlas layer (-1 = absent)
            //   g = parent atlas layer for LOD fallback (-1 = none)
            //   b = zoom levels up to that parent
            // Was three uniform int[256] arrays, which capped the atlas at
            // 256 visible tiles; a texture has no such bound.
            uniform highp sampler2D tileMap;
            // Tiles per atlas layer side (1 = one tile per layer).
            uniform float atlasPackSide;
            uniform vec2 mosaicOrigin;
            uniform float tileSize;

            // Y-wrap uniforms (continuous latitude scrolling)
            uniform float wrapY;           // >0.5 enables Y wrapping
            uniform float dataOffsetY;     // start of data in mosaic Y pixels
            uniform float dataHeight;      // data height in mosaic Y pixels
            uniform float wrapDataTilesY;  // dataTilesY (full period for mod grid)
`;

export const ATLAS_SAMPLE_GLSL = `
            // Resolve a packed atlas slot: layer = slot / slotsPerLayer,
            // quadrant = slot % slotsPerLayer.  UV is clamped to the tile's
            // own texel centres so linear filtering cannot bleed across a
            // quadrant boundary into an unrelated tile — this reproduces the
            // per-layer ClampToEdge behaviour of the unpacked layout exactly.
            float sampleAtlasSlot(int slot, vec2 uv) {
                int ps = int(atlasPackSide);
                int spl = ps * ps;
                int layer = slot / spl;
                int q = slot - layer * spl;
                vec2 qOff = vec2(float(q - (q / ps) * ps), float(q / ps));
                float ht = 0.5 / tileSize;
                vec2 puv = (clamp(uv, ht, 1.0 - ht) + qOff) / atlasPackSide;

                // Layers are split across several array textures so no single
                // GL resource exceeds the driver's byte ceiling.
                int lpt = int(atlasLayersPerTex);
                int ti = layer / lpt;
                vec3 c = vec3(puv, float(layer - ti * lpt));
                // One return: Direct3D's compiler took early ones for a path without a value (Firefox shows its warnings)
                float height;
                if (ti == 0) height = texture(tileAtlas0, c).r;
                else if (ti == 1) height = texture(tileAtlas1, c).r;
                else if (ti == 2) height = texture(tileAtlas2, c).r;
                else if (ti == 3) height = texture(tileAtlas3, c).r;
                else if (ti == 4) height = texture(tileAtlas4, c).r;
                else height = texture(tileAtlas5, c).r;
                return height;
            }

            float sampleAtlas(vec2 mosaic) {
                // Y wrap: canonicalize mosaic.y into data range before
                // any tile/UV computation.  Handles both sub-tile padding
                // (z0/z1) and cross-edge tile wrapping (z2+).
                if (wrapY > 0.5) {
                    mosaic.y = dataOffsetY + mod(mosaic.y - dataOffsetY, dataHeight);
                }

                int gx = int(floor(mosaic.x / tileSize)) - int(tileOrigin.x);
                int gy;
                if (wrapY > 0.5) {
                    // Viewport-anchored modular grid.
                    // tileOrigin.y = anchorTileY (first canonical tile in view).
                    // Modulus = wrapDataTilesY (full data-tile period) — any
                    // tilesY consecutive canonical tiles map to distinct gy
                    // values because tilesY <= dataTilesY.
                    int canonTileY = int(floor(mosaic.y / tileSize));
                    int wdty = int(wrapDataTilesY);
                    gy = ((canonTileY - int(tileOrigin.y)) % wdty + wdty) % wdty;
                } else {
                    gy = int(floor(mosaic.y / tileSize)) - int(tileOrigin.y);
                }

                if (gx < 0 || gx >= int(visibleTileCount.x) ||
                    gy < 0 || gy >= int(visibleTileCount.y))
                    return 0.0;
                vec4 tmEntry = texelFetch(tileMap, ivec2(gx, gy), 0);

                int layer = int(tmEntry.r);
                vec2 localUV = fract(mosaic / tileSize);

                if (layer >= 0) {
                    return sampleAtlasSlot(layer, localUV);
                }

                // LOD: sample parent tile at sub-quadrant UV
                int parentLayer = int(tmEntry.g);
                if (parentLayer < 0) return mean;

                int zd = int(tmEntry.b);
                int scale = 1 << zd;
                int childTX = int(tileOrigin.x) + gx;
                // Parent quadrant must use the canonical source tileY,
                // not the mod-reduced grid position.
                int childTY;
                if (wrapY > 0.5) {
                    childTY = int(floor(mosaic.y / tileSize));
                } else {
                    childTY = int(tileOrigin.y) + gy;
                }
                // Bitwise AND gives correct positive modulo for power-of-2
                // (GLSL int division truncates toward zero — wrong for negatives)
                int qx = childTX & (scale - 1);
                int qy = childTY & (scale - 1);

                vec2 parentUV = (localUV + vec2(float(qx), float(qy))) / float(scale);
                return sampleAtlasSlot(parentLayer, parentUV);
            }
`;

/**
 * Draped layers read tile by tile (setDrapeTiles; src/layers/DrapeTiles.js), on the plane drawn from the atlas
 * and on the globe: their tiles in one array texture, a map per layer of its tiles' slots (r), else its nearest
 * parent's (g) and the levels up to it (b).
 */
export const DRAPE_UNIFORMS_GLSL = `
            uniform highp sampler2DArray drapeAtlas;
            uniform highp sampler2D drapeMap;
            uniform int drapeCount;
            uniform vec4 drapeAffine;    // the overlay grid at the finest layer's level: cx, sx, cy, sy (of the plane's mosaic pixel, of the globe's longitude and latitude)
            uniform vec4 drapeBox[4];    // per layer: its first column and row, its columns and rows (its level)
            uniform vec4 drapeLayer[4];  // per layer: its first row in the map, its scale from the finest level, opacity, on land only (1)
            uniform vec2 drapeRecolour[4]; // per layer: recoloured on another ramp (pictureScale.js: its scale, its slot)
            uniform float drapeKeepsGround; // 1: a transparent bottom layer, the gradient stays under it
            // The fragment's ground for the layers drawn on land only (Kaveh 2026-11-24, "On land only": drapeLayer w,
            // the quadtree's qtDrapeLayer w): 1 at or above sea level, 0 under it; set before the drape is read
            float drapeLand = 1.0;
${PICTURE_SCALE_GLSL}
`;

/**
 * The draped layers over a colour, bottom to top, given the overlay grid's coordinate at the finest layer's
 * level (columns within the world) and its gradients (from a coordinate without jumps: their mipmap level).
 */
export const DRAPE_TILES_GLSL = `
            // The draped layers over base, bottom to top (DrapeTiles.js): each layer's cell at its level, its
            // tile or its nearest parent's quarter, mipmapped from the continuous coordinate's gradients (no
            // seam at tile edges), its colours premultiplied, at its opacity. cover: how much they covered.
            vec3 drapeTiles(vec3 base, vec2 g, vec2 gdx, vec2 gdy, out float cover) {
                vec3 color = base;
                cover = 0.0;
                for (int i = 0; i < 4; i++) {
                    if (i >= drapeCount) break;
                    vec4 box = drapeBox[i];
                    vec4 info = drapeLayer[i];
                    vec2 p = g * info.y;
                    vec2 cell = floor(p);
                    ivec2 m = ivec2(cell - box.xy);
                    if (m.x < 0 || m.y < 0 || m.x >= int(box.z) || m.y >= int(box.w)) continue;
                    vec4 entry = texelFetch(drapeMap, ivec2(m.x, m.y + int(info.x)), 0);
                    float slot = entry.r;
                    vec2 uv = p - cell;
                    float k = info.y;
                    if (slot < 0.0) {
                        if (entry.g < 0.0) continue;
                        // The parent's quarter this cell covers (power-of-two AND: columns past 180 deg too)
                        int s = 1 << int(entry.b);
                        ivec2 ci = ivec2(cell);
                        uv = (uv + vec2(float(ci.x & (s - 1)), float(ci.y & (s - 1)))) / float(s);
                        k /= float(s);
                        slot = entry.g;
                    }
                    // Its colours, or recoloured on another ramp (Kaveh 2026-11-28, "Server Bitmap")
                    vec4 c = pictureRecolourPremultiplied(
                        textureGrad(drapeAtlas, vec3(uv, slot), gdx * k, gdy * k), drapeRecolour[i]);
                    // Its opacity; a layer on land only, none under sea level
                    float a = info.z * (info.w > 0.5 ? drapeLand : 1.0);
                    color = color * (1.0 - c.a * a) + c.rgb * a;
                    cover = max(cover, c.a * a);
                }
                return color;
            }
`;

/**
 * The plane's light from its Light Azimuth and Elevation (x east, y north, z up: the mesh's own axes), in the
 * camera's frame: through the mesh's axes without their scale (a thousandth across, 1 up), which through
 * modelViewMatrix tipped the light overhead and lost its azimuth (Kaveh 2026-11-16, Lighting Mode "Sun"). Both
 * plane fragment shaders (CPU and atlas).
 */
export const PLANE_LIGHT_GLSL = `
            uniform mat4 modelMatrix;

            // Planar: plane lies in XY, Z = elevation (up)
            vec3 dirFromAzEl(float az, float el) {
                float a = radians(az);
                float e = radians(el);
                return normalize(vec3(sin(a)*cos(e), cos(a)*cos(e), sin(e)));
            }

            // A direction of the plane's (east, north, up) in the camera's frame
            vec3 planeToView(vec3 local) {
                mat3 m = mat3(modelMatrix);
                vec3 world = normalize(m[0]) * local.x + normalize(m[1]) * local.y + normalize(m[2]) * local.z;
                return normalize(mat3(viewMatrix) * world);
            }
`;

/**
 * The draped tiles' uniforms (setDrapeTiles): the plane's atlas material's and the globe's, alike; with the pictures'
 * recolouring (pictureScale.js: the shared textures, the tiles' layers' and the one picture's rc).
 */
export function drapeUniforms() {
    return {
        drapeAtlas: { value: null },
        drapeMap: { value: null },
        drapeCount: { value: 0 },
        drapeAffine: { value: new THREE.Vector4(0, 1, 0, 1) },
        drapeBox: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        drapeLayer: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        drapeRecolour: { value: Array.from({ length: 4 }, () => new THREE.Vector2()) },
        drapeKeepsGround: { value: 0.0 },
        overlayRecolour: { value: new THREE.Vector2() },
        ...pictureScaleUniforms(),
    };
}

/**
 * The atlas fragment shader's declarations, everything before its main(): its uniforms, inputs and output, the
 * per-fragment atlas lookup, the draped tiles and the plane's light. A main() follows, declaring what the colour
 * statements read (fragElev, fragRawElev, fragElevGrad, overlayColor, and what its drape call reads: drapeG, drapeGdx,
 * drapeGdy for TERRAIN_COLOUR_GLSL) and ending with them (terrainColourGlsl).
 */
export const TERRAIN_FRAGMENT_HEAD_GLSL = `
            precision highp float;
            precision highp sampler2DArray;

            uniform mat4 modelViewMatrix;
            uniform float planeSize;
            uniform sampler2D rampTexture;
            uniform float opacity;
            uniform float debugLandWater;
            uniform float viewportClipEnabled;
            uniform vec2 viewportClipMin;
            uniform vec2 viewportClipMax;
            uniform float circularClipEnabled;
            uniform vec2 circularClipCenter;
            uniform float circularClipRadius;
            uniform float contourEnabled;
            uniform float contourInterval;
            uniform float contourMajorInterval;
            uniform vec3 contourColor;
            uniform float contourOpacity;
            uniform float contourWidth;
            uniform float contourMajorWidth;
            uniform float clippingValues[6];

            // WMS overlay texture (drape-on-terrain mode)
            uniform sampler2D overlayTexture;
            uniform float overlayOpacity;
            uniform vec4 overlayBounds;  // vec4(west, south, east, north) of composite canvas
            uniform vec4 meshGeoBounds;  // vec4(west, south, east, north) of DEM mesh coverage
            uniform vec2 overlayPanOffset; // mosaic drift since last composite
            uniform float overlayKeepsGround; // 1: the gradient stays under the overlay (a picture)
            uniform vec2 overlayRecolour; // the picture recoloured on another ramp (pictureScale.js: its scale, its slot)

            // Draped layers read tile by tile (DrapeTiles.js)
${DRAPE_UNIFORMS_GLSL}
            // Per-fragment sampling uniforms
            // One sampler per atlas array texture.  GLSL ES 3.00 cannot
            // index an array of samplers dynamically, so the slot decode
            // picks between them with an explicit branch chain.
            uniform sampler2DArray tileAtlas0;
            uniform sampler2DArray tileAtlas1;
            uniform sampler2DArray tileAtlas2;
            uniform sampler2DArray tileAtlas3;
            uniform sampler2DArray tileAtlas4;
            uniform sampler2DArray tileAtlas5;
            uniform float atlasLayersPerTex;
            uniform vec2 visibleTileCount;
            uniform vec2 tileOrigin;
            // Tile indirection map (RGBA32F, one texel per visible tile):
            //   r = atlas layer (-1 = absent)
            //   g = parent atlas layer for LOD fallback (-1 = none)
            //   b = zoom levels up to that parent
            // Was three uniform int[256] arrays, which capped the atlas at
            // 256 visible tiles; a texture has no such bound.
            uniform highp sampler2D tileMap;
            // Tiles per atlas layer side (1 = one tile per layer).
            uniform float atlasPackSide;
            uniform vec2 mosaicOrigin;
            uniform float tileSize;
            uniform float wrapY;
            uniform float dataOffsetY;
            uniform float dataHeight;
            uniform float wrapDataTilesY;
            uniform float mean;
            uniform float stdDev;
            uniform float stdDev_mult;
            uniform float normMin;
            uniform float normMax;
            uniform int samplingMode;
            uniform float debugRampStops;

            // Shading — 0=unlit 1=lambert 2=phong 3=blinn-phong 4=anisotropic
            uniform int shadingModel;
            uniform float uAmbient;
            uniform float uDiffuseIntensity;
            uniform float uSpecularIntensity;
            uniform vec3 uSpecularColor;
            uniform float uShininess;
            uniform float uGlossiness;
            uniform float uFresnelBoost;
            uniform float uRoughness;
            uniform float uAnisotropy;
            uniform float uAnisoRotation;
            uniform float uAoIntensity;
            uniform float uLightAzimuth;
            uniform float uLightElevation;
            // 1: Azimuth and Elevation in the camera's frame (Lighting Mode "From Camera")
            uniform float uLightFromCamera;
            // The globe's patch (globePatch): 1 on the sphere; its Sun in the globe's frame
            uniform float uGlobe;
            uniform vec3 uSunDirection;

            in vec2 vUv;
            in float vElevation;
            in float vRawElevation;
            in float vElevGrad;
            in vec3 vNormal;
            in vec3 vWorldPosition;
            in vec3 vViewPosition;
            in float vAO;
            in float vSlopeFactor;

            layout(location = 0) out vec4 fragColor;

            // Atlas sampling (duplicated from vertex shader for per-fragment path)
            // Resolve a packed atlas slot: layer = slot / slotsPerLayer,
            // quadrant = slot % slotsPerLayer.  UV is clamped to the tile's
            // own texel centres so linear filtering cannot bleed across a
            // quadrant boundary into an unrelated tile — this reproduces the
            // per-layer ClampToEdge behaviour of the unpacked layout exactly.
            float sampleAtlasSlot(int slot, vec2 uv) {
                int ps = int(atlasPackSide);
                int spl = ps * ps;
                int layer = slot / spl;
                int q = slot - layer * spl;
                vec2 qOff = vec2(float(q - (q / ps) * ps), float(q / ps));
                float ht = 0.5 / tileSize;
                vec2 puv = (clamp(uv, ht, 1.0 - ht) + qOff) / atlasPackSide;

                // Layers are split across several array textures so no single
                // GL resource exceeds the driver's byte ceiling.
                int lpt = int(atlasLayersPerTex);
                int ti = layer / lpt;
                vec3 c = vec3(puv, float(layer - ti * lpt));
                // One return: Direct3D's compiler took early ones for a path without a value (Firefox shows its warnings)
                float height;
                if (ti == 0) height = texture(tileAtlas0, c).r;
                else if (ti == 1) height = texture(tileAtlas1, c).r;
                else if (ti == 2) height = texture(tileAtlas2, c).r;
                else if (ti == 3) height = texture(tileAtlas3, c).r;
                else if (ti == 4) height = texture(tileAtlas4, c).r;
                else height = texture(tileAtlas5, c).r;
                return height;
            }

            float sampleAtlasFrag(vec2 mosaic) {
                if (wrapY > 0.5) {
                    mosaic.y = dataOffsetY + mod(mosaic.y - dataOffsetY, dataHeight);
                }
                int gx = int(floor(mosaic.x / tileSize)) - int(tileOrigin.x);
                int gy;
                if (wrapY > 0.5) {
                    int canonTileY = int(floor(mosaic.y / tileSize));
                    int wdty = int(wrapDataTilesY);
                    gy = ((canonTileY - int(tileOrigin.y)) % wdty + wdty) % wdty;
                } else {
                    gy = int(floor(mosaic.y / tileSize)) - int(tileOrigin.y);
                }
                if (gx < 0 || gx >= int(visibleTileCount.x) ||
                    gy < 0 || gy >= int(visibleTileCount.y))
                    return 0.0;
                vec4 tmEntry = texelFetch(tileMap, ivec2(gx, gy), 0);
                int layer = int(tmEntry.r);
                vec2 localUV = fract(mosaic / tileSize);
                if (layer >= 0) return sampleAtlasSlot(layer, localUV);
                int parentLayer = int(tmEntry.g);
                if (parentLayer < 0) return mean;
                int zd = int(tmEntry.b);
                int scale = 1 << zd;
                int childTX = int(tileOrigin.x) + gx;
                int childTY;
                if (wrapY > 0.5) {
                    childTY = int(floor(mosaic.y / tileSize));
                } else {
                    childTY = int(tileOrigin.y) + gy;
                }
                int qx = childTX & (scale - 1);
                int qy = childTY & (scale - 1);
                vec2 parentUV = (localUV + vec2(float(qx), float(qy))) / float(scale);
                return sampleAtlasSlot(parentLayer, parentUV);
            }
${DRAPE_TILES_GLSL}
${PLANE_LIGHT_GLSL}
`;

/**
 * The atlas fragment's colour and lighting, statements of its main() from the base colour to the output: the ramp
 * (or the debug land / water colours) at fragElev, the draped tiles over it or the picture (overlayColor), the light
 * (Lighting Mode: From Camera, the plane's Sun, the globe's uSunDirection; Lambert, Phong, Blinn-Phong, anisotropic),
 * ambient occlusion (vAO), contours (fragRawElev, fragElevGrad) and opacity.
 * @param {string} drape - The draped tiles' colour over color.rgb, setting drapeCover: the plane's drapeTiles at
 *   drapeG; the globe's Quadtree its own per-point levels (GlobeQuadtree.js)
 * @returns {string}
 */
export function terrainColourGlsl(drape) {
    return `                // Base DEM color: gradient ramp or debug land/water
                vec4 color;
                if (debugLandWater > 0.5) {
                    if (fragRawElev > 0.0) {
                        float landIntensity = clamp(fragRawElev / 3000.0, 0.0, 1.0);
                        color = vec4(1.0, landIntensity * 0.7, 0.0, 1.0);
                    } else {
                        float waterDepth = clamp(-fragRawElev / 5000.0, 0.0, 1.0);
                        color = vec4(0.0, 0.3 + (1.0 - waterDepth) * 0.4, 0.7 + (1.0 - waterDepth) * 0.3, 1.0);
                    }
                } else {
                    float rampU = fragElev;
                    if (debugRampStops > 0.5) {
                        rampU = (0.5 + fragElev * (debugRampStops - 1.0)) / debugRampStops;
                    }
                    color = texture(rampTexture, vec2(rampU, 0.5));
                }
                float drapeCover = 0.0;
                if (drapeCount > 0) {
                    // Draped tiles: black under an opaque bottom layer (as its picture's ground), the
                    // gradient under a transparent one
                    if (drapeKeepsGround < 0.5) color.rgb = vec3(0.0);
                    drapeLand = fragRawElev >= 0.0 ? 1.0 : 0.0;
                    color.rgb = ${drape};
                    if (drapeCover > 0.01) color.a = 1.0;
                } else {
                    // When overlay is active, suppress gradient to black so the
                    // DEM surface keeps specularity but shows only the overlay color.
                    // A picture keeps the terrain's colours around it and under its clear pixels.
                    if (overlayOpacity > 0.0 && overlayKeepsGround < 0.5) {
                        color.rgb = vec3(0.0);
                    }
                    // Blend WMS overlay on top using overlayOpacity (its colours, or recoloured on another ramp)
                    if (overlayColor.a > 0.01) {
                        float oa = overlayColor.a * overlayOpacity;
                        color = vec4(mix(color.rgb, pictureRecolour(overlayColor.rgb, overlayRecolour), oa), 1.0);
                    }
                }

                // Lighting — user-controlled via shading dropdown.
                if (shadingModel > 0) {
                    vec3 N = normalize(vNormal);
                    vec3 localLight = dirFromAzEl(uLightAzimuth, uLightElevation);
                    // From the camera: the same direction in the camera's frame (Azimuth on screen, Elevation
                    // from the screen towards it); the Sun: in the plane's (east, north, up), its mesh's axes
                    // On the globe's patch the Sun comes from the data viewport centre's sky, in the globe's frame
                    vec3 L = uLightFromCamera > 0.5
                        ? localLight
                        : uGlobe > 0.5 ? normalize(mat3(viewMatrix) * uSunDirection) : planeToView(localLight);
                    vec3 V = normalize(-vViewPosition);
                    float NdL = max(dot(N, L), 0.0);
                    float diff = NdL;
                    vec3 specTerm = vec3(0.0);

                    if (shadingModel == 1) {
                        diff = NdL;
                    } else if (shadingModel == 2) {
                        // Phong: reflection vector specular
                        vec3 R = reflect(-L, N);
                        float RdV = max(dot(R, V), 0.0);
                        float spec = pow(RdV, uShininess);
                        float specNorm = (uShininess + 2.0) / (2.0 * 3.14159);
                        specTerm = uSpecularColor * uSpecularIntensity * spec * specNorm * NdL;
                    } else if (shadingModel == 3) {
                        // Blinn-Phong: half-vector with Schlick Fresnel
                        vec3 H = normalize(L + V);
                        float NdH = max(dot(N, H), 0.0);
                        float exponent = exp2(uGlossiness * 10.0 + 1.0);
                        float spec = pow(NdH, exponent);
                        float specNorm = (exponent + 2.0) / 8.0;
                        float LdH = max(dot(L, H), 0.0);
                        float F0 = uFresnelBoost;
                        float fresnel = F0 + (1.0 - F0) * pow(1.0 - LdH, 5.0);
                        specTerm = uSpecularColor * uSpecularIntensity * spec * specNorm * fresnel * NdL;
                    } else if (shadingModel == 4) {
                        // Anisotropic: Ward model
                        vec3 H = normalize(L + V);
                        float NdH = max(dot(N, H), 0.0);
                        float rotRad = radians(uAnisoRotation);
                        // On the globe's patch: from the point's own east and north
                        vec3 gUp = normalize(vWorldPosition);
                        vec3 gEast = normalize(vec3(gUp.z, 0.0, -gUp.x) + vec3(1e-6, 0.0, 0.0));
                        vec3 T = uGlobe > 0.5
                            ? normalize(mat3(viewMatrix) * (gEast * cos(rotRad) + cross(gUp, gEast) * sin(rotRad)))
                            : normalize(mat3(modelViewMatrix) * vec3(cos(rotRad), sin(rotRad), 0.0));
                        vec3 B = cross(N, T);
                        float TdH = dot(T, H);
                        float BdH = dot(B, H);
                        float alphaT = uRoughness * (1.0 - uAnisotropy * 0.9);
                        float alphaB = uRoughness;
                        float exponent = -((TdH * TdH) / (alphaT * alphaT) + (BdH * BdH) / (alphaB * alphaB)) / max(NdH * NdH, 0.001);
                        float ward = exp(exponent) / (4.0 * 3.14159 * alphaT * alphaB * sqrt(max(NdL * max(dot(N, V), 0.0), 0.001)));
                        specTerm = uSpecularColor * uSpecularIntensity * ward * NdL;
                    }

                    float ao = 1.0 - vAO * uAoIntensity;
                    float diffLight = (uAmbient + diff * uDiffuseIntensity) * ao;
                    color.rgb = color.rgb * clamp(diffLight, 0.0, 1.5) + specTerm * ao;
                }

                // Contour lines — skipped when overlay active (a picture or draped tiles).
                if (contourEnabled > 0.5 && overlayColor.a <= 0.01 && drapeCover <= 0.01) {
                    float elev = fragRawElev;
                    float dElev = fragElevGrad;
                    float minorDist = abs(mod(elev + contourInterval * 0.5, contourInterval) - contourInterval * 0.5);
                    float minorLine = 1.0 - smoothstep(0.0, dElev * contourWidth, minorDist);
                    float majorDist = abs(mod(elev + contourMajorInterval * 0.5, contourMajorInterval) - contourMajorInterval * 0.5);
                    float majorLine = 1.0 - smoothstep(0.0, dElev * contourMajorWidth, majorDist);
                    float contourMask = max(minorLine * 0.5, majorLine);
                    color.rgb = mix(color.rgb, contourColor, contourMask * contourOpacity);
                }

                fragColor = vec4(color.rgb, color.a * opacity);`;
}

/** The plane's and the globe's Visible Patch's colour and lighting: the draped tiles at the mosaic's grid coordinate */
export const TERRAIN_COLOUR_GLSL = terrainColourGlsl('drapeTiles(color.rgb, drapeG, drapeGdx, drapeGdy, drapeCover)');
