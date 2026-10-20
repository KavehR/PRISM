/**
 * WcsDescribeParser.js — OGC WCS 2.x DescribeCoverage XML, read for what an
 * import needs:
 *
 *   { latLon, axes: { lat, lon }, spacing: { lat, lon } }
 *
 *   latLon   — the coverage is in latitude/longitude (EPSG:4326 or CRS84):
 *              GetCoverage asks no output CRS (some servers refuse CRS84)
 *   axes     — its own names for those axes, as SUBSET=<name>(…) takes them
 *              (Lat/Long on GeoServer, Lat/Lon on Rasdaman)
 *   spacing  — degrees per cell along each, from the grid's offset vectors:
 *              the grid's own axes need not follow the CRS's order
 *              (GeoServer names them i j)
 *
 * A coverage with more than these two axes (a time axis) or in a projected
 * CRS comes back { latLon: false }; an answer that is no description, null.
 *
 * @license MIT
 */

const LAT_LON_CRS = /EPSG\/0\/4326$|OGC\/1\.3\/CRS84$|EPSG:{1,2}4326$|CRS84$/i;

/**
 * @param {string} xmlText
 * @returns {{latLon: boolean, axes?: {lat: string, lon: string}, spacing?: {lat: number|null, lon: number|null}}|null}
 */
export function parseCoverageGrid(xmlText) {
    if (typeof xmlText !== 'string' || !xmlText.trim()) return null;
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return null;
    const envelope = doc.getElementsByTagNameNS('*', 'Envelope')[0];
    if (!envelope) return null;
    const labels = (envelope.getAttribute('axisLabels') || '').trim().split(/\s+/);
    const lat = labels.findIndex((l) => /^lat/i.test(l));
    const lon = labels.findIndex((l) => /^lon/i.test(l));
    if (labels.length !== 2 || lat < 0 || lon < 0) return { latLon: false };
    const offsets = [...doc.getElementsByTagNameNS('*', 'offsetVector')].map((el) =>
        el.textContent.trim().split(/\s+/).map(Number)
    );
    const spacing = (k) => Math.max(0, ...offsets.map((v) => Math.abs(v[k]) || 0)) || null;
    return {
        latLon: LAT_LON_CRS.test(envelope.getAttribute('srsName') || ''),
        axes: { lat: labels[lat], lon: labels[lon] },
        spacing: { lat: spacing(lat), lon: spacing(lon) },
    };
}
