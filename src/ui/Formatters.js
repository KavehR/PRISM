/**
 * Formatters.js - Shared value formatting functions for control UI
 *
 * Used by ControlFactory (main app controls) and SpinoffPanel (spin-off controls).
 * Keyed by unit string from dataset control schemas.
 *
 * @license MIT
 */

export const FORMATTERS = {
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
 * they see (e.g. "50" for 50%) instead of the raw 0..1 range.
 * Return null/NaN if the input can't be parsed.
 */
export const DISPLAY_PARSERS = {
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
 * @param {{ min: number, max: number }|null} [valueRange] - The dataset's own value range: 0..1 maps onto it
 * @returns {Function|null} Formatter function (value → display string)
 */
export function resolveFormatter(unit, step, valueRange) {
    // When a valueRange is provided, map normalized [0,1] → physical units
    if (valueRange && Number.isFinite(valueRange.min) && Number.isFinite(valueRange.max)) {
        const vMin = valueRange.min;
        const vRange = valueRange.max - valueRange.min;
        const suffix = unit ? ' ' + unit : '';
        return (v) => (vMin + v * vRange).toFixed(1) + suffix;
    }
    if (!unit) return null;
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
    if (valueRange && Number.isFinite(valueRange.min) && Number.isFinite(valueRange.max)) {
        const vMin = valueRange.min;
        const vRange = valueRange.max - valueRange.min;
        return (str) => {
            const num = parseFloat(String(str).replace(/[^\d.\-]/g, ''));
            return isNaN(num) ? null : (num - vMin) / vRange;
        };
    }
    if (!unit) return null;
    return DISPLAY_PARSERS[unit] || null;
}
