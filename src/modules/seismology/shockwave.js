/**
 * shockwave.js - An earthquake's P-wave shell in a volume: the GLSL piece
 * the volume shaders include (one copy, flat and globe), the uniforms it
 * reads, and the quakes it draws — those the timeline has just revealed,
 * packed for the shader in the volume's own texture frame.
 */
import * as THREE from 'three';
import { depthToTexFrac } from '../../utils/depthMapping.js';

/** How long a shell lives, as a share of the quakes' time span: 1/3 opaque, 2/3 fading out */
const PULSE = 0.09;
/** Quakes a volume draws at once */
const MAX_QUAKES = 8;

/**
 * The volume effect's GLSL: `seismicShockwave(color, coord)` whitens a
 * sample a shell passes through. Reads the volume (`map`) and PI.
 */
export const SHOCKWAVE_GLSL = /* glsl */ `
            uniform sampler2D quakeMap;  // Nx1 RGBA Float32: u, v, w, packed(mag+freshness)
            uniform int quakeCount;
            uniform float quakeRadius;   // max propagation extent (texel units)
            uniform int quakeMode;       // 0 = radial, 1 = PREM, 2 = tomographic
            uniform float quakeLatExag;  // lateral distortion multiplier (tomo mode)
            uniform int quakeStrict;     // 0 = pedagogical, 1 = physically strict

            // PREM P-wave velocity approximation (Dziewonski & Anderson 1981).
            // depthFrac: texture z-fraction [0,1], 0=~5km, 1=~2815km.
            // Returns velocity in km/s. Captures Moho jump + 660 discontinuity.
            float premVelocity(float f) {
                float base = 8.1 + f * 5.6; // linear ramp 8.1→13.7
                float moho = mix(6.8, base, smoothstep(0.0, 0.03, f));
                return moho + smoothstep(0.18, 0.25, f) * 0.5; // 660 step
            }

            // Expanding P-wave shell: physically-motivated wavefront visualization.
            // The shell expands outward from the hypocenter over time (driven by
            // freshness), with shape governed by velocity structure:
            //   Mode 0 — Radial: isotropic spherical shell.
            //   Mode 1 — PREM: egg-shaped (faster downward, 6.8→13.7 km/s).
            //   Mode 2 — Tomographic: PREM + lateral warping from UU-P07 anomalies.
            // Opacity: fully opaque white for the first half of propagation,
            // then fades out linearly. Shell exits the volume naturally.
            vec4 quakeFlash(vec3 coord) {
                if (quakeCount <= 0) return vec4(0.0);
                vec3 texSz = vec3(textureSize(map, 0));
                float maxR = quakeRadius * (quakeMode > 0 ? 2.5 : 1.0);
                float intensityAcc = 0.0;
                for (int i = 0; i < quakeCount; i++) {
                    vec4 q = texelFetch(quakeMap, ivec2(i, 0), 0);
                    vec3 dv = (coord - q.xyz) * texSz;
                    vec3 adv = abs(dv);
                    if (adv.x > maxR || adv.y > maxR || adv.z > maxR) continue;

                    // Unpack: magnitude = integer part, freshness = fractional × 10
                    float mag = floor(q.w);
                    float freshness = clamp(fract(q.w) * 10.0, 0.0, 1.0);
                    if (freshness < 0.01) continue;

                    // Shell radius expands as freshness decays (1→0)
                    float shellR = (1.0 - freshness) * quakeRadius;
                    if (shellR < 0.3) continue; // too small to see

                    // Compute effective distance based on mode
                    float dist;
                    float thickMult = 1.0; // velocity-dependent thickness
                    if (quakeMode == 0) {
                        dist = length(dv);
                    } else {
                        // PREM: stretch vertically by velocity ratio
                        float vQ = premVelocity(q.z);
                        float vMid = premVelocity((q.z + coord.z) * 0.5);
                        float depthStretch = vMid / vQ;
                        float effRxy = 1.0;
                        float effRz = depthStretch;
                        thickMult = sqrt(depthStretch); // longer λ in faster media
                        if (quakeMode == 2) {
                            // Tomographic: lateral warping from volume data
                            vec3 mid = clamp((q.xyz + coord) * 0.5, 0.002, 0.998);
                            float volVal = texture(map, mid).r;
                            float latFactor = 1.0 + (0.5 - volVal) * quakeLatExag;
                            effRxy *= clamp(latFactor, 0.3, 3.0);
                        }
                        vec3 nDv = vec3(dv.x / effRxy, dv.y / effRxy, dv.z / effRz);
                        dist = length(nDv);
                    }

                    // Shell profile: Gaussian envelope with wave-train stripes.
                    // Physically represents the wave packet nature of a seismic
                    // pulse — multiple oscillation crests within a finite envelope.
                    float halfThick = max(shellR * 0.14, 0.6) * thickMult;
                    float envelope = exp(-pow((dist - shellR) / halfThick, 2.0));
                    if (envelope < 0.01) continue;
                    // Cosine modulation: ~4 concentric wavefronts within envelope
                    float wavePhase = (dist - shellR) / halfThick * 4.0 * PI;
                    float waves = 0.55 + 0.45 * cos(wavePhase);
                    float ring = envelope * waves;

                    // Smooth exit at volume boundaries (no hard cutoff)
                    float edge = min(
                        min(coord.x, 1.0 - coord.x),
                        min(min(coord.y, 1.0 - coord.y), min(coord.z, 1.0 - coord.z))
                    ) * 6.0;
                    edge = clamp(edge, 0.0, 1.0);

                    float fade, magScale;
                    if (quakeStrict == 0) {
                        // Pedagogical: fully opaque for first 2/3, then fade.
                        // Magnitude floor raised so small quakes stay visible.
                        fade = smoothstep(0.0, 0.67, freshness);
                        magScale = max((mag - 3.0) / 6.0, 0.4);
                    } else {
                        // Physically strict: geometric spreading (1/r decay),
                        // real magnitude scaling, earlier fade (first half opaque).
                        float spreading = 1.0 / (1.0 + shellR * 0.12);
                        fade = smoothstep(0.0, 0.5, freshness) * spreading;
                        magScale = (mag - 3.0) / 6.0;
                    }
                    float intensity = ring * fade * edge * magScale;
                    intensityAcc += intensity;
                }
                float totalI = clamp(intensityAcc, 0.0, 1.0);
                return vec4(vec3(1.0), totalI);
            }

            // A sample under the shells: an opaque white mask (pedagogical) or a
            // 70% white blend (strict)
            vec3 seismicShockwave(vec3 color, vec3 coord) {
                vec4 flash = quakeFlash(coord);
                if (quakeStrict == 0) return flash.a > 0.1 ? vec3(1.0) : color;
                return flash.a > 0.01 ? mix(color, vec3(1.0), flash.a * 0.7) : color;
            }
`;

/** A volume's own shockwave uniforms (its quakes and the shells' settings) */
export function shockwaveUniforms() {
    return {
        quakeMap: { value: null },
        quakeCount: { value: 0 },
        quakeRadius: { value: 50.0 },
        quakeMode: { value: 0 },
        quakeLatExag: { value: 15.0 },
        quakeStrict: { value: 0 },
    };
}

/** Free a volume's quake texture */
export function disposeShockwave(uniforms) {
    uniforms.quakeMap?.value?.dispose?.();
}

/**
 * The quakes the timeline has just revealed inside a volume, newest first,
 * packed 4 floats each: u, v, w in the volume's texture frame (row 0 north,
 * w by its depth levels), then magnitude (integer part) + freshness × 0.1.
 * @param {{lon, lat, depthKm, mag, timeNorm}[]} catalog - The quakes, in time order
 * @param {number} threshold - The reveal threshold (0..1 over the quakes' times)
 * @param {{lonMin, lonMax, latMin, latMax, levelsKm: number[]}} frame - The volume's texture frame
 * @param {number} [maxCount]
 * @returns {{data: Float32Array, count: number}}
 */
export function activeQuakes(catalog, threshold, frame, maxCount = MAX_QUAKES) {
    const data = new Float32Array(maxCount * 4);
    if (!catalog?.length || !frame?.levelsKm?.length) return { data, count: 0 };
    const lonRange = frame.lonMax - frame.lonMin;
    const latRange = frame.latMax - frame.latMin;
    let count = 0;
    // Most recent arrivals first (the catalog is in time order)
    for (let i = catalog.length - 1; i >= 0 && count < maxCount; i--) {
        const q = catalog[i];
        const age = threshold - q.timeNorm;
        if (age < 0) continue; // not yet arrived
        if (age > PULSE) break; // past the pulse; every earlier one is older
        const u = (q.lon - frame.lonMin) / lonRange;
        const v = (frame.latMax - q.lat) / latRange;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue; // outside the volume
        const off = count * 4;
        data[off] = u;
        data[off + 1] = v;
        data[off + 2] = depthToTexFrac(q.depthKm, frame.levelsKm);
        data[off + 3] = Math.floor(Math.min(q.mag, 9)) + (1 - age / PULSE) * 0.1;
        count++;
    }
    return { data, count };
}

/** A volume's quakes into its uniforms (its quake texture made once per size) */
export function setQuakes(uniforms, data, count) {
    uniforms.quakeCount.value = count;
    if (count <= 0) return;
    let tex = uniforms.quakeMap.value;
    const width = data.length / 4;
    if (!tex || tex.image.width !== width) {
        tex?.dispose();
        tex = new THREE.DataTexture(data.slice(), width, 1, THREE.RGBAFormat, THREE.FloatType);
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        uniforms.quakeMap.value = tex;
    }
    tex.image.data.set(data);
    tex.needsUpdate = true;
}

/**
 * The shells' settings into a volume's uniforms.
 * @param {Object} uniforms
 * @param {{mode: number, radius: number, latExag: number, strict: boolean}} settings
 */
export function applySettings(uniforms, settings) {
    uniforms.quakeMode.value = settings.mode;
    uniforms.quakeRadius.value = settings.radius;
    uniforms.quakeLatExag.value = settings.latExag;
    uniforms.quakeStrict.value = settings.strict ? 1 : 0;
}
