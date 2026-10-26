/**
 * MetaCube's readers' requests to outside services (NCBI, OBIS, GBIF, KEGG
 * through PRISM's proxy): JSON or text; a service saying it is busy (HTTP
 * 429, 503) asked again after a wait (5, 10, 20, then 40 s); a stop
 * (AbortSignal) heard while waiting.
 */

/** @returns {Promise<any>} The answer's JSON */
export async function getJson(url, signal, source) {
    return (await get(url, signal, source)).json();
}

/** @returns {Promise<string>} The answer's text */
export async function getText(url, signal, source) {
    return (await get(url, signal, source)).text();
}

async function get(url, signal, source) {
    for (let wait = 5000; ; wait *= 2) {
        const res = await fetch(url, { signal });
        if (res.ok) return res;
        if ((res.status !== 429 && res.status !== 503) || wait > 40000)
            throw new Error(`${source}: HTTP ${res.status}`);
        await pause(wait, signal);
    }
}

/** A wait, cut short by a stop */
export function pause(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                reject(signal.reason);
            },
            { once: true }
        );
    });
}
