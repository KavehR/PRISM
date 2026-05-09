/**
 * Formatters.js - Shared value formatting functions for control UI
 *
 * Used by ControlFactory (main app controls) and SpinoffPanel (spin-off controls).
 * Keyed by unit string from dataset control schemas.
 *
 * @license MIT
 */

export const FORMATTERS = {
    K: (v) => {
        const kelvin = -400 + v * 800;
        return `${kelvin > 0 ? '+' : ''}${Math.round(kelvin)}K`;
    },
    '\u00b0': (v) => v.toFixed(2) + '\u00b0',
    '\u00b0N': (v) => v.toFixed(2) + '\u00b0N',
    '\u00b0E': (v) => v.toFixed(2) + '\u00b0E',
    x: (v) => v.toFixed(1) + 'x',
    km: (v) => v.toFixed(0) + ' km',
    m: (v) => v.toFixed(1) + ' m',
    '%': (v) => (v * 100).toFixed(0) + '%',
    deg: (v) => Math.round(v) + '\u00b0',
};

/**
 * Inverse parsers: display-string → raw slider value.
 * Used by the slider click-to-edit path so users type values in the units
 * they see (e.g. "0" for 0K, "50" for 50%) instead of the raw 0..1 range.
 * Return null/NaN if the input can't be parsed.
 */
export const DISPLAY_PARSERS = {
    K: (str) => {
        const num = parseFloat(String(str).replace(/[+K\s]/gi, ''));
        return isNaN(num) ? null : (num + 400) / 800;
    },
    '%': (str) => {
        const num = parseFloat(String(str).replace(/[%\s]/g, ''));
        return isNaN(num) ? null : num / 100;
    },
};

/**
 * Strip the unit suffix/prefix from a formatted display string so it can be
 * shown inside the edit input field as a plain number (e.g. "+15K" -> "15").
 * Unknown units fall back to a best-effort numeric extraction.
 */
export function stripFormattedDisplay(formatted) {
    if (formatted == null) return '';
    const match = String(formatted).match(/-?\d+(?:\.\d+)?/);
    return match ? match[0] : '';
}

/**
 * Resolve a formatter from unit string.
 * @param {string|null} unit - Unit identifier from control schema
 * @param {number} [step] - Step value to infer decimal places for unknown units
 * @returns {Function|null} Formatter function (value → display string)
 */
export function resolveFormatter(unit, step, valueRange) {
    if (!unit) return null;
    // When a valueRange is provided, map normalized [0,1] → physical units
    if (valueRange && Number.isFinite(valueRange.min) && Number.isFinite(valueRange.max)) {
        const vMin = valueRange.min;
        const vRange = valueRange.max - valueRange.min;
        return (v) => {
            const phys = vMin + v * vRange;
            return phys.toFixed(1) + ' ' + unit;
        };
    }
    if (FORMATTERS[unit]) return FORMATTERS[unit];
    return (v) => {
        const decimals = step ? step.toString().split('.')[1]?.length || 0 : 2;
        return v.toFixed(decimals) + ' ' + unit;
    };
}

/**
 * Resolve a display parser for a given unit (returns null if no inverse exists).
 * @param {string|null} unit - Unit identifier from control schema
 * @param {{ min: number, max: number }|null} [valueRange] - Physical value range for dynamic formatters
 * @returns {Function|null} Parser function (str → raw value)
 */
export function resolveDisplayParser(unit, valueRange) {
    if (!unit) return null;
    if (valueRange && Number.isFinite(valueRange.min) && Number.isFinite(valueRange.max)) {
        const vMin = valueRange.min;
        const vRange = valueRange.max - valueRange.min;
        return (str) => {
            const num = parseFloat(String(str).replace(/[^\d.\-]/g, ''));
            return isNaN(num) ? null : (num - vMin) / vRange;
        };
    }
    return DISPLAY_PARSERS[unit] || null;
}
