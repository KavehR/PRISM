/**
 * What MetaCube's readers keep a week in the browser (IndexedDB, one
 * database each): a species' records, KEGG's genome list and tables.
 * Without IndexedDB (a private window, blocked site data) nothing is kept
 * and they are fetched each time.
 */

const KEEP_MS = 7 * 24 * 3600 * 1000; // a week, like KEGG maps
const STORE = 'kept';

/**
 * A value kept within the week, else fetched and kept.
 * @param {string} db - The reader's database
 * @param {string|number} key
 * @param {() => Promise<any>} fetchValue
 */
export async function keptOr(db, key, fetchValue) {
    const kept = await readKept(db, key);
    if (kept !== undefined) return kept;
    const value = await fetchValue();
    await keep(db, key, value);
    return value;
}

/** @returns {Promise<any>} The value kept within the week, undefined when none */
export async function readKept(db, key) {
    const base = await openKept(db);
    if (!base) return undefined;
    return new Promise((resolve) => {
        const done = (value) => {
            resolve(value);
            base.close();
        };
        try {
            const req = base.transaction(STORE).objectStore(STORE).get(key);
            req.onsuccess = () => {
                const kept = req.result;
                done(kept && Date.now() - kept.at < KEEP_MS ? kept.value : undefined);
            };
            req.onerror = () => done(undefined);
        } catch {
            done(undefined);
        }
    });
}

/** Keep a value for the week */
export async function keep(db, key, value) {
    const base = await openKept(db);
    if (!base) return;
    await new Promise((resolve) => {
        try {
            const tx = base.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put({ at: Date.now(), value }, key);
            tx.oncomplete = tx.onerror = tx.onabort = resolve;
        } catch {
            resolve();
        }
    });
    base.close();
}

function openKept(db) {
    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(db, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}
