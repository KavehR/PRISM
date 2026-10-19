/**
 * servers.js - The servers this install offers in the Remote Data panel
 * (data/servers.json): per protocol id (erddap, opendap, thredds, wms, wfs,
 * wcs, sos, cmems, rest) the servers of its server menu, {id, name, url,
 * status, credentialServiceId} — status 'ok' (answers cross-origin),
 * 'unknown' (untested here), 'auth' (asks for sign-in) — a REST server also
 * lists its endpoints with their query fields and query presets; and the
 * hosts api/cors-proxy.php may reach (proxyHosts, read by the proxy). A URL
 * without a scheme is a path on this install (its proxy) and resolves
 * against the data root. Read once; without the file no server is listed
 * (Custom URL still works) and the proxy refuses every host.
 *
 * @license MIT
 */
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('Servers');

export const SERVERS_FORMAT = 'prism-servers/v1';
const SERVERS_FILE = 'data/servers.json';

let reading = null;

function serverFile() {
    reading ??= readServerFile();
    return reading;
}

async function readServerFile() {
    try {
        const res = await fetch(dataUrl(SERVERS_FILE));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const file = await res.json();
        if (file.format !== SERVERS_FORMAT) throw new Error(`not ${SERVERS_FORMAT}`);
        return file;
    } catch (err) {
        log.warn(`${SERVERS_FILE} not read (${err.message}): no servers listed`);
        return { servers: {} };
    }
}

/**
 * @param {string} protocol - A protocol id of the Remote Data panel
 * @returns {Promise<Object[]>} Its listed servers: URLs absolute, sign-in ones marked 🔒
 */
export async function presetServers(protocol) {
    const list = (await serverFile()).servers?.[protocol];
    return (Array.isArray(list) ? list : [])
        .filter((s) => typeof s?.url === 'string')
        .map((s) => ({
            ...s,
            name: s.status === 'auth' ? `${s.name} 🔒` : s.name,
            url: /^[a-z][a-z\d+.-]*:/i.test(s.url) ? s.url : dataUrl(s.url),
        }));
}
