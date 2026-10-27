/**
 * A species' picture for its points' tooltips (mc-geo-markers.js): its
 * English Wikipedia page's picture when Wikimedia Commons holds it (a free
 * picture: its author and licence read there, shown with it); none for a
 * species without a page, a disambiguation page, or a picture Commons does
 * not hold. Kept a week by name (mc-kept.js). Both sites answer browsers
 * directly, an unknown name included (no failed request in the console).
 */
import { getJson } from './mc-fetch.js';
import { keptOr } from './mc-kept.js';

const WIKIPEDIA = 'https://en.wikipedia.org/w/api.php';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const KEPT = 'metacube-pictures';
const WIDTH = 330; // the picture's width asked for, in pixels

/**
 * @param {string} name - The species' scientific name
 * @returns {Promise<{url: string, page: string, credit: string, licence: string, source: string}|null>}
 */
export function speciesPicture(name, signal) {
    return keptOr(KEPT, name, async () => {
        // Its page (redirects followed), whether a disambiguation page, its free picture (Wikipedia's default)
        const wiki = await getJson(
            `${WIKIPEDIA}?action=query&format=json&formatversion=2&origin=*&redirects=1` +
                `&prop=pageimages%7Cpageprops&ppprop=disambiguation&piprop=thumbnail%7Cname&pithumbsize=${WIDTH}` +
                `&titles=${encodeURIComponent(name)}`,
            signal,
            'Wikipedia'
        );
        const page = wiki.query?.pages?.[0];
        if (!page || page.missing || 'disambiguation' in (page.pageprops || {})) return null;
        if (!page.pageimage || !page.thumbnail?.source) return null;
        const info = await getJson(
            `${COMMONS}?action=query&format=json&origin=*&prop=imageinfo&iiprop=extmetadata%7Curl` +
                `&titles=${encodeURIComponent(`File:${page.pageimage}`)}`,
            signal,
            'Wikimedia Commons'
        );
        // Not on Commons (a file of Wikipedia's own): none
        const imageInfo = Object.values(info.query?.pages || {})[0]?.imageinfo?.[0];
        if (!imageInfo) return null;
        const meta = imageInfo.extmetadata || {};
        return {
            url: page.thumbnail.source,
            page: imageInfo.descriptionurl || '',
            credit: textOf(meta.Artist?.value) || textOf(meta.Credit?.value),
            licence: textOf(meta.LicenseShortName?.value),
            source: 'Wikimedia Commons',
        };
    });
}

/** The text of Commons' HTML fields ("<div class="fn value">Hans Hillewaert</div>") */
function textOf(html) {
    if (!html) return '';
    return new DOMParser().parseFromString(html, 'text/html').body.textContent.replace(/\s+/g, ' ').trim();
}
