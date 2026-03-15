/**
 * Known error patterns to filter from console error assertions.
 * Each entry: { pattern: RegExp, reason: string }
 */
export const KNOWN_ERRORS = [
    {
        pattern: /decompressed buffer/,
        reason: 'lz4Worker VGG tile decompression — intermittent, does not break rendering'
    },
    {
        pattern: /ResizeObserver loop/,
        reason: 'Browser internal warning, harmless'
    },
    {
        pattern: /favicon\.ico.*404/,
        reason: 'No favicon configured'
    },
];

/**
 * Filter out known errors from an error list.
 * @param {string[]} errors
 * @returns {string[]} Unexpected errors only
 */
export function filterKnownErrors(errors) {
    return errors.filter(e =>
        !KNOWN_ERRORS.some(known => known.pattern.test(e))
    );
}
