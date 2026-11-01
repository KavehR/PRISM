/**
 * profile.js - The deployment profile (data/profile.json): what this PRISM
 * calls itself and how it signs — name, organisation, version, the
 * expansion of its name, signing, copyright, logos, the link of its About
 * box — and the spin-off defaults (title, credits, publish folder). Read
 * once; a deployment without the file shows the name alone.
 *
 * @license MIT
 */
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('Profile');

export const PROFILE_FORMAT = 'prism-profile/v1';
const PROFILE_FILE = 'data/profile.json';

/** What shows without a profile file: the name and the app's own logos. */
export const NEUTRAL_PROFILE = Object.freeze({
    name: 'PRISM',
    organisation: '',
    version: '',
    expansion: Object.freeze([]),
    signing: Object.freeze([]),
    copyright: '',
    logo: Object.freeze({
        splash: 'logo/prism_logo_animated.mp4',
        splashType: 'video',
        menu: 'logo/prism_logo_64x64.png',
    }),
    poweredBy: null,
    spinoff: Object.freeze({ title: 'PRISM Spin-off', credits: '', publishFolder: 'programs' }),
});

let reading = null;

/** @returns {Promise<Object>} The profile: the file's values over the neutral ones */
export function loadProfile() {
    reading ??= readProfile();
    return reading;
}

async function readProfile() {
    try {
        const res = await fetch(dataUrl(PROFILE_FILE));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const file = await res.json();
        if (file.format !== PROFILE_FORMAT) throw new Error(`not ${PROFILE_FORMAT}`);
        return completeProfile(file);
    } catch (err) {
        log.warn(`${PROFILE_FILE} not read (${err.message}): neutral profile`);
        return NEUTRAL_PROFILE;
    }
}

/** @returns {Object} The profile with every field: its values over the neutral ones (logos and spin-off defaults too) */
export function completeProfile(profile) {
    return {
        ...NEUTRAL_PROFILE,
        ...profile,
        logo: { ...NEUTRAL_PROFILE.logo, ...profile?.logo },
        spinoff: { ...NEUTRAL_PROFILE.spinoff, ...profile?.spinoff },
    };
}

/** "PRISM v1.0.0" (no version: the name alone) */
export function nameAndVersion(profile) {
    return profile.version ? `${profile.name} v${profile.version}` : profile.name;
}

/** The tab title: the name and its expansion. */
export function tabTitle(profile) {
    return [profile.name, profile.expansion.join(' ')].filter(Boolean).join(' - ');
}

/** The About box: paragraphs of lines — name and version, expansion, signing, copyright (a line or lines). */
export function aboutParagraphs(profile) {
    return [[nameAndVersion(profile)], profile.expansion, profile.signing, [profile.copyright].flat()].filter((lines) =>
        lines.some(Boolean)
    );
}

/** A spin-off's title: its own (Create Spin-off's About title), else the profile's spin-off default. */
export function spinoffTitle(profile, about) {
    return about?.title || profile.spinoff.title;
}

/**
 * A spin-off's About box: paragraphs of lines — its title, its credits (else
 * the name and version with the expansion), signing, copyright, what powers it.
 */
export function spinoffAboutParagraphs(profile, about) {
    const signed = [nameAndVersion(profile), profile.expansion.join(' ')].filter(Boolean).join(' — ');
    const link = profile.poweredBy;
    return [
        [spinoffTitle(profile, about)],
        [about?.credits || signed],
        profile.signing,
        [profile.copyright].flat(),
        [link?.url ? `Powered by ${link.label || profile.name}` : ''],
    ].filter((lines) => lines.some(Boolean));
}
