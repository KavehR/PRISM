/**
 * trackProfiles.js - Import profiles of tracks tables: what a family of
 * files says by convention — which column holds what, the units of its
 * altitudes and speeds, how its times are written, which positions are known
 * artefacts, the altitude range, the Outliner group and the words for its
 * individuals. Profiles are data
 * (data/import-profiles/<key>.json, listed by index.json); a table without
 * one is read neutrally (NEUTRAL_TRACK_PROFILE).
 *
 * @license MIT
 */
import { dataUrl } from '../../utils/appUrls.js';

export const PROFILE_FORMAT = 'prism-import-profile/v1';
const PROFILES_PATH = 'data/import-profiles/';

/** Profile roles → the tracks loader's column keys. */
export const ROLE_KEYS = Object.freeze({
    group: 'dataset',
    individual: 'deviceId',
    time: 'datetime',
    latitude: 'latitude',
    longitude: 'longitude',
    altitude: 'altitude',
    speed: 'speed',
    direction: 'direction',
});

/**
 * No rules: columns only as detected or bound, no units known, times without
 * a zone read as UTC, no excluded areas, no altitude range; folders by group
 * only when a group column is bound.
 */
export const NEUTRAL_TRACK_PROFILE = Object.freeze({
    format: PROFILE_FORMAT,
    key: 'neutral',
    label: 'Neutral',
    type: 'tracks',
    columns: Object.freeze({}),
    time: Object.freeze({ zone: 'UTC' }),
    exclude: Object.freeze([]),
    altitude: null,
    group: 'Imported Tracks',
    words: Object.freeze({
        group: 'Group',
        groups: 'Groups',
        individual: 'Individual',
        individuals: 'Individuals',
        icon: '✈', // ✈
    }),
});

/** The profile older files and pages, which name none, were read with. */
export const OLDER_TRACK_PROFILE = 'hms-seabirds';

/**
 * @param {Object} profile
 * @returns {Object} Its columns as the loader keys them (dataset, deviceId, datetime, …)
 */
export function profileColumns(profile) {
    const out = {};
    for (const [role, column] of Object.entries(profile?.columns || {})) {
        if (ROLE_KEYS[role] && column) out[ROLE_KEYS[role]] = column;
    }
    return out;
}

/**
 * @param {Object|string|null} profile - A profile, a key under data/import-profiles/, or none (neutral)
 * @returns {Promise<Object>} The profile
 */
export async function resolveTrackProfile(profile) {
    if (!profile || profile === NEUTRAL_TRACK_PROFILE.key) return NEUTRAL_TRACK_PROFILE;
    if (typeof profile === 'object') return profile;
    const res = await fetch(dataUrl(`${PROFILES_PATH}${profile}.json`));
    if (!res.ok) throw new Error(`Import profile ${profile}: HTTP ${res.status}`);
    const read = await res.json();
    if (read.format !== PROFILE_FORMAT) throw new Error(`Import profile ${profile} is not ${PROFILE_FORMAT}`);
    return { key: profile, ...read };
}

/** @returns {Promise<Object[]>} The tracks profiles the import dialog offers, neutral first */
export async function listTrackProfiles() {
    const res = await fetch(dataUrl(`${PROFILES_PATH}index.json`)).catch(() => null);
    const index = res?.ok ? await res.json() : { profiles: [] };
    const listed = await Promise.all((index.profiles || []).map((key) => resolveTrackProfile(key).catch(() => null)));
    return [NEUTRAL_TRACK_PROFILE, ...listed.filter((p) => p?.type === 'tracks')];
}
