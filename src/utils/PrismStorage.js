/**
 * PrismStorage.js — Key-value store with fallback cascade.
 *
 * Wraps the Web Storage API in a try/catch cascade:
 *   localStorage  → sessionStorage  → in-memory Map
 *
 * Browser privacy defaults (Firefox "strict", Safari ITP, custom cookie rules)
 * throw SecurityError/QuotaExceededError on localStorage access. Sessions
 * storage is usually subject to the same rules. This module keeps the
 * API functional inside the tab even when both web stores are blocked.
 *
 * Writes fan out to every available layer so a later read picks the most
 * durable layer that succeeded. Reads walk the cascade in durability order.
 *
 * Usage:
 *   import { prismStorage } from './utils/PrismStorage.js';
 *   prismStorage.setItem('prism-dock-layout', JSON.stringify(state));
 *   const raw = prismStorage.getItem('prism-dock-layout');
 */

const _memory = new Map();

function _withLocal(fn) {
    try {
        return { ok: true, value: fn(localStorage) };
    } catch {
        return { ok: false };
    }
}
function _withSession(fn) {
    try {
        return { ok: true, value: fn(sessionStorage) };
    } catch {
        return { ok: false };
    }
}

export const prismStorage = {
    /**
     * Write a key to every available layer.
     * @param {string} key
     * @param {string} value
     * @returns {'localStorage'|'sessionStorage'|'memory'} the most durable layer that accepted the write
     */
    setItem(key, value) {
        const v = String(value);
        let tier = 'memory';
        if (_withLocal((s) => s.setItem(key, v)).ok) tier = 'localStorage';
        else if (_withSession((s) => s.setItem(key, v)).ok) tier = 'sessionStorage';
        _memory.set(key, v);
        return tier;
    },

    /**
     * Read a key from the most durable layer that has it.
     * @param {string} key
     * @returns {string|null}
     */
    getItem(key) {
        const l = _withLocal((s) => s.getItem(key));
        if (l.ok && typeof l.value === 'string') return l.value;
        const ss = _withSession((s) => s.getItem(key));
        if (ss.ok && typeof ss.value === 'string') return ss.value;
        return _memory.has(key) ? _memory.get(key) : null;
    },

    /**
     * Remove a key from every layer.
     * @param {string} key
     */
    removeItem(key) {
        _withLocal((s) => s.removeItem(key));
        _withSession((s) => s.removeItem(key));
        _memory.delete(key);
    },
};
