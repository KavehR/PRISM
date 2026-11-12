/**
 * The Names layers' rows (Kaveh 2026-11-10): Countries, Capitals and Cities
 * from data/PlaceLabels/places.json, and nine families of the 90 GEBCO
 * generic terms in data/UnderseaFeatures/features.json, every name in exactly
 * one family (tests/unit/names.spec.mjs). A row shows its names in its colour.
 */

export const PLACES_FILE = 'data/PlaceLabels/places.json';
export const SEAFLOOR_FILE = 'data/UnderseaFeatures/features.json';

/** Places: the file's kinds, one row each. */
export const PLACE_KINDS = Object.freeze([
    Object.freeze({ id: 'country', label: 'Countries', icon: '◆', color: '#eef3f8' }),
    Object.freeze({ id: 'capital', label: 'Capitals', icon: '★', color: '#ffffff' }),
    Object.freeze({ id: 'city', label: 'Cities', icon: '●', color: '#d9dee8' }),
]);

/** Seafloor features: the GEBCO generic terms of each family. */
export const SEAFLOOR_FAMILIES = Object.freeze([
    Object.freeze({
        id: 'seamounts',
        label: 'Seamounts & guyots',
        color: '#ffd166',
        terms: [
            'Seamount',
            'Seamounts',
            'Seamount Chain',
            'Seamount Province',
            'Seamount Group',
            'Guyot',
            'Guyots',
            'Tablemount',
            'Peak',
            'Cap',
            'Caldera',
            'Calderas',
            'Cone',
        ],
    }),
    Object.freeze({
        id: 'ridges',
        label: 'Ridges & fracture zones',
        color: '#8fe39a',
        terms: [
            'Ridge',
            'Ridges',
            'Fracture Zone',
            'Fracture Zone System',
            'Fracture Zone Province',
            'Rise',
            'Spur',
            'Rift',
            'Escarpment',
            'Scarp',
        ],
    }),
    Object.freeze({
        id: 'canyons',
        label: 'Canyons & channels',
        color: '#5fd6ff',
        terms: [
            'Canyon',
            'Canyons',
            'Canyon Province',
            'Valley',
            'Valleys',
            'Sea Valley',
            'Sea Valleys',
            'Channel',
            'Seachannel',
            'Sea Channel',
            'Gap',
            'Passage',
            'Pass',
            'Fan',
            'Levee',
        ],
    }),
    Object.freeze({
        id: 'hills',
        label: 'Hills & knolls',
        color: '#c9e265',
        terms: ['Hill', 'Hills', 'Hill Province', 'Knoll', 'Knolls'],
    }),
    Object.freeze({
        id: 'mud-volcanoes',
        label: 'Mud volcanoes & seeps',
        color: '#ff9a5c',
        terms: [
            'Mud Volcano',
            'Fluid Emission',
            'Vent',
            'Pockmark Area',
            'Seep',
            'Pingos',
            'Mound',
            'Mounds',
            'Salt Dome Province',
        ],
    }),
    Object.freeze({
        id: 'banks',
        label: 'Banks, shoals & reefs',
        color: '#ff8fb8',
        terms: ['Bank', 'Banks', 'Shoal', 'Shoals', 'Reef', 'Reefs', 'Bars', 'Sand Ridge Province', 'Ground'],
    }),
    Object.freeze({
        id: 'basins',
        label: 'Basins & plains',
        color: '#8fb4ff',
        terms: ['Basin', 'Abyssal Plain', 'Plain', 'Basin and Ridge Province', 'Seabight'],
    }),
    Object.freeze({
        id: 'trenches',
        label: 'Trenches & troughs',
        color: '#b49cff',
        terms: ['Trench', 'Trough', 'Deep', 'Deeps', 'Hole', 'Depression'],
    }),
    Object.freeze({
        id: 'plateaus',
        label: 'Plateaus, shelves & slopes',
        color: '#cfd8e3',
        terms: [
            'Plateau',
            'Terrace',
            'Shelf',
            'Slope',
            'Continental Slope',
            'Borderland',
            'Apron',
            'Promontory',
            'Lobe',
            'Province',
            'Field',
            'Discordance',
            'Re-entrant',
            'Sill',
            'Saddle',
            'Finger',
            'UNKNOWN',
            'Unknown',
        ],
    }),
]);

/** The seafloor rows' Outliner icon. */
export const SEAFLOOR_ICON = '▲';

/**
 * @param {string} term - A GEBCO generic term
 * @returns {string|null} The id of its family, null when none has it
 */
export function familyOfTerm(term) {
    return SEAFLOOR_FAMILIES.find((f) => f.terms.includes(term))?.id ?? null;
}

/**
 * What a Names dataset shows: its data source names the file (`path`) and the
 * row (`show`: a place kind or a family id).
 * @param {{path: string, show: string}} dataSource
 * @returns {{file: string, show: string, label: string, color: string, icon: string}|null}
 *   Null when the file or the row is unknown
 */
export function rowOf(dataSource) {
    const { path: file, show } = dataSource || {};
    if (file === PLACES_FILE) {
        const kind = PLACE_KINDS.find((k) => k.id === show);
        return kind ? { file, show, label: kind.label, color: kind.color, icon: kind.icon } : null;
    }
    if (file === SEAFLOOR_FILE) {
        const family = SEAFLOOR_FAMILIES.find((f) => f.id === show);
        return family ? { file, show, label: family.label, color: family.color, icon: SEAFLOOR_ICON } : null;
    }
    return null;
}
