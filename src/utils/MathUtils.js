/**
 * @module MathUtils
 * @description Mathematical utilities for scientific visualization
 *
 * Provides common math operations for:
 * - Interpolation (linear, bilinear, trilinear, smooth)
 * - Value mapping and clamping
 * - Statistical calculations
 * - Color space conversions
 * - Array operations on typed arrays
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Typed arrays: Optimized for Float32Array/Int32Array
 *   - GPU-friendly: Functions match GLSL equivalents
 *   - Precision: Uses appropriate epsilon for comparisons
 *   - Performance: Avoids object allocation in hot paths
 *
 * @example
 * import { lerp, clamp, map, smoothstep } from './MathUtils.js';
 *
 * // Linear interpolation
 * const value = lerp(0, 100, 0.5); // 50
 *
 * // Clamp to range
 * const clamped = clamp(150, 0, 100); // 100
 *
 * // Map from one range to another
 * const mapped = map(50, 0, 100, 0, 1); // 0.5
 *
 * // Smooth interpolation
 * const smooth = smoothstep(0.3, 0.7, 0.5); // ~0.5
 *
 * @license MIT
 */

// ============================================================================
// CONSTANTS
// ============================================================================

/**
 * Mathematical constants
 */
export const PI = Math.PI;
export const TWO_PI = Math.PI * 2;
export const HALF_PI = Math.PI / 2;
export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;
export const EPSILON = 1e-10;
export const FLOAT_EPSILON = 1.19209290e-7; // Float32 epsilon

// ============================================================================
// BASIC OPERATIONS
// ============================================================================

/**
 * Clamp value between min and max
 * @param {number} value - Value to clamp
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value
 * @returns {number} Clamped value
 */
export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/**
 * Linear interpolation between two values
 * @param {number} a - Start value
 * @param {number} b - End value
 * @param {number} t - Interpolation factor (0-1)
 * @returns {number} Interpolated value
 */
export function lerp(a, b, t) {
    return a + (b - a) * t;
}

/**
 * Inverse linear interpolation - find t given value
 * @param {number} a - Start value
 * @param {number} b - End value
 * @param {number} value - Value to find t for
 * @returns {number} Interpolation factor (may be outside 0-1)
 */
export function inverseLerp(a, b, value) {
    const range = b - a;
    if (Math.abs(range) < EPSILON) return 0;
    return (value - a) / range;
}

/**
 * Map value from one range to another
 * @param {number} value - Input value
 * @param {number} inMin - Input range minimum
 * @param {number} inMax - Input range maximum
 * @param {number} outMin - Output range minimum
 * @param {number} outMax - Output range maximum
 * @returns {number} Mapped value
 */
export function map(value, inMin, inMax, outMin, outMax) {
    return lerp(outMin, outMax, inverseLerp(inMin, inMax, value));
}

/**
 * Map and clamp value from one range to another
 * @param {number} value - Input value
 * @param {number} inMin - Input range minimum
 * @param {number} inMax - Input range maximum
 * @param {number} outMin - Output range minimum
 * @param {number} outMax - Output range maximum
 * @returns {number} Mapped and clamped value
 */
export function mapClamped(value, inMin, inMax, outMin, outMax) {
    const t = clamp(inverseLerp(inMin, inMax, value), 0, 1);
    return lerp(outMin, outMax, t);
}

/**
 * Smooth step interpolation (GLSL smoothstep equivalent)
 * @param {number} edge0 - Lower edge
 * @param {number} edge1 - Upper edge
 * @param {number} x - Input value
 * @returns {number} Smoothed value (0-1)
 */
export function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

/**
 * Smoother step (Ken Perlin's improved version)
 * @param {number} edge0 - Lower edge
 * @param {number} edge1 - Upper edge
 * @param {number} x - Input value
 * @returns {number} Smoothed value (0-1)
 */
export function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Wrap value to range [min, max)
 * @param {number} value - Value to wrap
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value
 * @returns {number} Wrapped value
 */
export function wrap(value, min, max) {
    const range = max - min;
    if (range <= 0) return min;
    let result = ((value - min) % range);
    if (result < 0) result += range;
    return result + min;
}

/**
 * Fractional part of a number
 * @param {number} x - Input value
 * @returns {number} Fractional part
 */
export function fract(x) {
    return x - Math.floor(x);
}

/**
 * Sign of a number (-1, 0, or 1)
 * @param {number} x - Input value
 * @returns {number} Sign
 */
export function sign(x) {
    if (x > 0) return 1;
    if (x < 0) return -1;
    return 0;
}

/**
 * Step function (GLSL step equivalent)
 * @param {number} edge - Edge value
 * @param {number} x - Input value
 * @returns {number} 0 if x < edge, 1 otherwise
 */
export function step(edge, x) {
    return x < edge ? 0 : 1;
}

// ============================================================================
// ANGLE OPERATIONS
// ============================================================================

/**
 * Convert degrees to radians
 * @param {number} degrees - Angle in degrees
 * @returns {number} Angle in radians
 */
export function toRadians(degrees) {
    return degrees * DEG_TO_RAD;
}

/**
 * Convert radians to degrees
 * @param {number} radians - Angle in radians
 * @returns {number} Angle in degrees
 */
export function toDegrees(radians) {
    return radians * RAD_TO_DEG;
}

/**
 * Normalize angle to range [-PI, PI]
 * @param {number} angle - Angle in radians
 * @returns {number} Normalized angle
 */
export function normalizeAngle(angle) {
    return wrap(angle + PI, 0, TWO_PI) - PI;
}

/**
 * Linear interpolation between angles (shortest path)
 * @param {number} a - Start angle in radians
 * @param {number} b - End angle in radians
 * @param {number} t - Interpolation factor (0-1)
 * @returns {number} Interpolated angle
 */
export function lerpAngle(a, b, t) {
    let diff = normalizeAngle(b - a);
    return a + diff * t;
}

// ============================================================================
// INTERPOLATION (MULTI-DIMENSIONAL)
// ============================================================================

/**
 * Bilinear interpolation
 * @param {number} q00 - Value at (0,0)
 * @param {number} q10 - Value at (1,0)
 * @param {number} q01 - Value at (0,1)
 * @param {number} q11 - Value at (1,1)
 * @param {number} tx - X interpolation factor (0-1)
 * @param {number} ty - Y interpolation factor (0-1)
 * @returns {number} Interpolated value
 */
export function bilerp(q00, q10, q01, q11, tx, ty) {
    const x1 = lerp(q00, q10, tx);
    const x2 = lerp(q01, q11, tx);
    return lerp(x1, x2, ty);
}

/**
 * Trilinear interpolation
 * @param {number} c000 - Value at (0,0,0)
 * @param {number} c100 - Value at (1,0,0)
 * @param {number} c010 - Value at (0,1,0)
 * @param {number} c110 - Value at (1,1,0)
 * @param {number} c001 - Value at (0,0,1)
 * @param {number} c101 - Value at (1,0,1)
 * @param {number} c011 - Value at (0,1,1)
 * @param {number} c111 - Value at (1,1,1)
 * @param {number} tx - X interpolation factor (0-1)
 * @param {number} ty - Y interpolation factor (0-1)
 * @param {number} tz - Z interpolation factor (0-1)
 * @returns {number} Interpolated value
 */
export function trilerp(c000, c100, c010, c110, c001, c101, c011, c111, tx, ty, tz) {
    const z0 = bilerp(c000, c100, c010, c110, tx, ty);
    const z1 = bilerp(c001, c101, c011, c111, tx, ty);
    return lerp(z0, z1, tz);
}

/**
 * Cubic Hermite interpolation (for smooth curves)
 * @param {number} p0 - Point before start
 * @param {number} p1 - Start point
 * @param {number} p2 - End point
 * @param {number} p3 - Point after end
 * @param {number} t - Interpolation factor (0-1)
 * @returns {number} Interpolated value
 */
export function cubicInterpolate(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;

    return 0.5 * (
        (2 * p1) +
        (-p0 + p2) * t +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
}

// ============================================================================
// STATISTICS
// ============================================================================

/**
 * Calculate minimum value in array
 * @param {ArrayLike<number>} arr - Input array
 * @param {number} [fillValue=NaN] - Value to ignore
 * @returns {number} Minimum value
 */
export function arrayMin(arr, fillValue = NaN) {
    let min = Infinity;
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== fillValue && !isNaN(v) && v < min) {
            min = v;
        }
    }
    return min === Infinity ? NaN : min;
}

/**
 * Calculate maximum value in array
 * @param {ArrayLike<number>} arr - Input array
 * @param {number} [fillValue=NaN] - Value to ignore
 * @returns {number} Maximum value
 */
export function arrayMax(arr, fillValue = NaN) {
    let max = -Infinity;
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== fillValue && !isNaN(v) && v > max) {
            max = v;
        }
    }
    return max === -Infinity ? NaN : max;
}

/**
 * Calculate min and max in single pass
 * @param {ArrayLike<number>} arr - Input array
 * @param {number} [fillValue=NaN] - Value to ignore
 * @returns {{min: number, max: number}} Min and max values
 */
export function arrayMinMax(arr, fillValue = NaN) {
    let min = Infinity;
    let max = -Infinity;

    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== fillValue && !isNaN(v)) {
            if (v < min) min = v;
            if (v > max) max = v;
        }
    }

    return {
        min: min === Infinity ? NaN : min,
        max: max === -Infinity ? NaN : max
    };
}

/**
 * Calculate mean of array
 * @param {ArrayLike<number>} arr - Input array
 * @param {number} [fillValue=NaN] - Value to ignore
 * @returns {number} Mean value
 */
export function arrayMean(arr, fillValue = NaN) {
    let sum = 0;
    let count = 0;

    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== fillValue && !isNaN(v)) {
            sum += v;
            count++;
        }
    }

    return count > 0 ? sum / count : NaN;
}

/**
 * Calculate standard deviation of array
 * @param {ArrayLike<number>} arr - Input array
 * @param {number} [fillValue=NaN] - Value to ignore
 * @returns {number} Standard deviation
 */
export function arrayStdDev(arr, fillValue = NaN) {
    const mean = arrayMean(arr, fillValue);
    if (isNaN(mean)) return NaN;

    let sumSquares = 0;
    let count = 0;

    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== fillValue && !isNaN(v)) {
            const diff = v - mean;
            sumSquares += diff * diff;
            count++;
        }
    }

    return count > 1 ? Math.sqrt(sumSquares / (count - 1)) : 0;
}

/**
 * Calculate percentile of array
 * @param {ArrayLike<number>} arr - Input array
 * @param {number} percentile - Percentile (0-100)
 * @param {number} [fillValue=NaN] - Value to ignore
 * @returns {number} Percentile value
 */
export function arrayPercentile(arr, percentile, fillValue = NaN) {
    // Filter valid values
    const valid = [];
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v !== fillValue && !isNaN(v)) {
            valid.push(v);
        }
    }

    if (valid.length === 0) return NaN;

    // Sort
    valid.sort((a, b) => a - b);

    // Calculate percentile index
    const k = (percentile / 100) * (valid.length - 1);
    const f = Math.floor(k);
    const c = Math.ceil(k);

    if (f === c) return valid[f];

    return lerp(valid[f], valid[c], k - f);
}

// ============================================================================
// COLOR UTILITIES
// ============================================================================

/**
 * Convert HSL to RGB
 * @param {number} h - Hue (0-1)
 * @param {number} s - Saturation (0-1)
 * @param {number} l - Lightness (0-1)
 * @returns {{r: number, g: number, b: number}} RGB values (0-1)
 */
export function hslToRgb(h, s, l) {
    let r, g, b;

    if (s === 0) {
        r = g = b = l;
    } else {
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1/6) return p + (q - p) * 6 * t;
            if (t < 1/2) return q;
            if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
            return p;
        };

        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;

        r = hue2rgb(p, q, h + 1/3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1/3);
    }

    return { r, g, b };
}

/**
 * Convert RGB to HSL
 * @param {number} r - Red (0-1)
 * @param {number} g - Green (0-1)
 * @param {number} b - Blue (0-1)
 * @returns {{h: number, s: number, l: number}} HSL values (0-1)
 */
export function rgbToHsl(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h, s;
    const l = (max + min) / 2;

    if (max === min) {
        h = s = 0;
    } else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

        switch (max) {
            case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
            case g: h = ((b - r) / d + 2) / 6; break;
            case b: h = ((r - g) / d + 4) / 6; break;
        }
    }

    return { h, s, l };
}

/**
 * Lerp between two colors in RGB space
 * @param {Object} c1 - First color {r, g, b}
 * @param {Object} c2 - Second color {r, g, b}
 * @param {number} t - Interpolation factor (0-1)
 * @returns {{r: number, g: number, b: number}} Interpolated color
 */
export function lerpColor(c1, c2, t) {
    return {
        r: lerp(c1.r, c2.r, t),
        g: lerp(c1.g, c2.g, t),
        b: lerp(c1.b, c2.b, t)
    };
}

// ============================================================================
// COMPARISON
// ============================================================================

/**
 * Check if two numbers are approximately equal
 * @param {number} a - First number
 * @param {number} b - Second number
 * @param {number} [epsilon=EPSILON] - Tolerance
 * @returns {boolean} True if approximately equal
 */
export function approxEqual(a, b, epsilon = EPSILON) {
    return Math.abs(a - b) < epsilon;
}

/**
 * Check if number is approximately zero
 * @param {number} value - Value to check
 * @param {number} [epsilon=EPSILON] - Tolerance
 * @returns {boolean} True if approximately zero
 */
export function approxZero(value, epsilon = EPSILON) {
    return Math.abs(value) < epsilon;
}

/**
 * Check if value is power of two
 * @param {number} value - Value to check
 * @returns {boolean} True if power of two
 */
export function isPowerOfTwo(value) {
    return (value & (value - 1)) === 0 && value > 0;
}

/**
 * Get next power of two >= value
 * @param {number} value - Input value
 * @returns {number} Next power of two
 */
export function nextPowerOfTwo(value) {
    value--;
    value |= value >> 1;
    value |= value >> 2;
    value |= value >> 4;
    value |= value >> 8;
    value |= value >> 16;
    return value + 1;
}

// ============================================================================
// 3D INDEX UTILITIES
// ============================================================================

/**
 * Convert 3D indices to flat array index
 * @param {number} x - X index
 * @param {number} y - Y index
 * @param {number} z - Z index
 * @param {number} sizeX - X dimension size
 * @param {number} sizeY - Y dimension size
 * @returns {number} Flat array index
 */
export function index3Dto1D(x, y, z, sizeX, sizeY) {
    return x + y * sizeX + z * sizeX * sizeY;
}

/**
 * Convert flat array index to 3D indices
 * @param {number} index - Flat array index
 * @param {number} sizeX - X dimension size
 * @param {number} sizeY - Y dimension size
 * @returns {{x: number, y: number, z: number}} 3D indices
 */
export function index1Dto3D(index, sizeX, sizeY) {
    const z = Math.floor(index / (sizeX * sizeY));
    const remainder = index % (sizeX * sizeY);
    const y = Math.floor(remainder / sizeX);
    const x = remainder % sizeX;
    return { x, y, z };
}

export default {
    // Constants
    PI, TWO_PI, HALF_PI, DEG_TO_RAD, RAD_TO_DEG, EPSILON,
    // Basic
    clamp, lerp, inverseLerp, map, mapClamped, smoothstep, smootherstep,
    wrap, fract, sign, step,
    // Angles
    toRadians, toDegrees, normalizeAngle, lerpAngle,
    // Interpolation
    bilerp, trilerp, cubicInterpolate,
    // Statistics
    arrayMin, arrayMax, arrayMinMax, arrayMean, arrayStdDev, arrayPercentile,
    // Color
    hslToRgb, rgbToHsl, lerpColor,
    // Comparison
    approxEqual, approxZero, isPowerOfTwo, nextPowerOfTwo,
    // 3D indexing
    index3Dto1D, index1Dto3D
};
