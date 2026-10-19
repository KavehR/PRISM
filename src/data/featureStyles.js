/**
 * featureStyles.js - Styles of vector-feature layers, as data: style files
 * (data/styles/<key>.json, listed by index.json), each a set of styles keyed
 * by layer name — colour, line width, point size, fill, decoration along the
 * lines (FGDC geological symbology: tick, tooth, half-arrow, chevron-out,
 * chevron-in, spread), label, legend description, and for an earthquake
 * layer (`seismicity`) the fields of its quakes' depth, magnitude and time —
 * with the legend categories they show in and the set's credits. A layer
 * takes the style whose key matches its name (styleKey); the legend shows
 * every listed file.
 *
 * @license MIT
 */
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('FeatureStyles');

export const STYLE_FORMAT = 'prism-style/v1';
export const STYLES_INDEX_FORMAT = 'prism-styles/v1';
const STYLES_PATH = 'data/styles/';

/** A layer name as style files key it: accents and punctuation folded to '_' (TA_Failles_Décrochantes → TA_Failles_Decrochantes). */
export function styleKey(name) {
    return String(name || '')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-zA-Z0-9_]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
}

let reading = null;

/**
 * @returns {Promise<Object[]>} The listed style files, read once:
 *   {key, label, credits, categories: [{title, styles: [key]}], styles: {key: style}}
 */
export function styleFiles() {
    reading ??= readStyleFiles().catch((err) => {
        log.warn(`Style files did not load (${err.message}) — layers keep the neutral look`);
        reading = null;
        return [];
    });
    return reading;
}

async function readStyleFiles() {
    const index = await readJson(`${STYLES_PATH}index.json`);
    if (index.format !== STYLES_INDEX_FORMAT) throw new Error(`index.json is not ${STYLES_INDEX_FORMAT}`);
    const files = [];
    for (const key of index.styles || []) {
        try {
            const file = await readJson(`${STYLES_PATH}${key}.json`);
            if (file.format !== STYLE_FORMAT) throw new Error(`not ${STYLE_FORMAT}`);
            files.push({ key, categories: [], styles: {}, ...file });
        } catch (err) {
            log.warn(`Style file ${key} skipped: ${err.message}`);
            // Lost (a request among many): the next reader reads them again
            reading = null;
        }
    }
    return files;
}

async function readJson(path) {
    const res = await fetch(dataUrl(path));
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
}

/**
 * The fields an earthquake layer's features hold their depth, magnitude and
 * time in, as its style names them (`seismicity`); a point's third
 * coordinate is its depth first.
 * @param {Object} style
 * @returns {{depth?: string, magnitude?: string, time?: string}}
 */
export function quakeFields(style) {
    return style?.seismicity && typeof style.seismicity === 'object' ? style.seismicity : {};
}

/**
 * @param {string} name - A layer's name
 * @returns {Promise<Object|null>} A copy of the first listed style keyed by that name, or null
 */
export async function featureStyle(name) {
    const key = styleKey(name);
    for (const file of await styleFiles()) {
        if (file.styles[key]) return { ...file.styles[key] };
    }
    return null;
}
