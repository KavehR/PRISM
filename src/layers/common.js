/**
 * common.js - Dataset readings shared by the layer implementations.
 */

/** @returns {{west, east, south, north}} The dataset's geographic bounds (world when unknown) */
export function datasetBBox(dataset) {
    const b = dataset.dataMetadata?.bounds || {};
    return {
        west: b.lon?.[0] ?? -180,
        east: b.lon?.[1] ?? 180,
        south: b.lat?.[0] ?? -90,
        north: b.lat?.[1] ?? 90,
    };
}

/** @returns {number} The dataset's opacity, or the type's default */
export function datasetOpacity(dataset, fallback) {
    const v = dataset.visualization?.opacity;
    return Number.isFinite(v) ? v : fallback;
}
