/**
 * CredentialManager.js — Browser-side credential store for authenticated
 * remote protocols (CMEMS, private ERDDAP / THREDDS, future OAuth services).
 *
 * Storage strategy:
 *   - sessionStorage by default — wiped when the tab closes.
 *   - localStorage when the caller sets `persist: true`. Opt-in only, and
 *     the CredentialDialog surfaces a clear warning when the user enables
 *     it. Scope = per-origin per-browser-profile; credentials do NOT roam.
 *
 * Security posture:
 *   - Secrets are NEVER logged, never echoed in toasts / status lines, and
 *     never serialized into .prism project files.
 *   - The Authorization header is the only transport — secrets never ride
 *     in URL query strings (proxies/logs would capture them).
 *
 * Prompt deduplication:
 *   - A single in-flight `promptForCredentials(serviceId, ...)` gates all
 *     concurrent callers for that serviceId; everyone awaits the same
 *     Promise and the user sees exactly one dialog.
 *
 * @license MIT
 */

import { eventBus } from './EventBus.js';

const KEY_PREFIX = 'prism:credentials:';

/** Resolve a sessionStorage / localStorage slot, robust to private-mode throws. */
function _safeStorage(persist) {
    try {
        return persist ? window.localStorage : window.sessionStorage;
    } catch {
        return null;
    }
}

function _key(serviceId) {
    return KEY_PREFIX + serviceId;
}

function _readSlot(store, serviceId) {
    if (!store) return null;
    try {
        const raw = store.getItem(_key(serviceId));
        if (!raw) return null;
        const obj = JSON.parse(raw);
        if (!obj || typeof obj.username !== 'string' || typeof obj.secret !== 'string') {
            return null;
        }
        return obj;
    } catch {
        return null;
    }
}

export class CredentialManager {
    constructor() {
        // In-flight prompt promises keyed by serviceId. Resolved by
        // `_resolvePendingPrompt` when the dialog returns (or rejects
        // via cancel → null).
        this._pending = new Map();
        // Resolver callbacks (provided at prompt-registration time so the
        // caller supplies the dialog). Same keying as `_pending`.
        this._resolvers = new Map();
    }

    /**
     * Look up stored credentials. Checks sessionStorage first (hot path),
     * then localStorage. Returns null when both are empty.
     * @param {string} serviceId
     * @returns {{username: string, secret: string} | null}
     */
    getCredentials(serviceId) {
        if (!serviceId) return null;
        const s = _readSlot(_safeStorage(false), serviceId);
        if (s) return { username: s.username, secret: s.secret };
        const l = _readSlot(_safeStorage(true), serviceId);
        if (l) return { username: l.username, secret: l.secret };
        return null;
    }

    /**
     * Store credentials. `persist:true` → localStorage (survives tab close);
     * otherwise sessionStorage. A prior record in the OTHER store is cleared
     * so switching persistence modes doesn't leave a stale copy behind.
     * @param {string} serviceId
     * @param {{username: string, secret: string, persist?: boolean}} param1
     */
    setCredentials(serviceId, { username, secret, persist = false } = {}) {
        if (!serviceId) throw new Error('CredentialManager.setCredentials: serviceId required');
        if (typeof username !== 'string' || typeof secret !== 'string') {
            throw new Error('CredentialManager.setCredentials: username + secret must be strings');
        }
        const payload = JSON.stringify({ username, secret, storedAt: Date.now() });
        const target = _safeStorage(persist);
        const other = _safeStorage(!persist);
        try {
            target?.setItem(_key(serviceId), payload);
            other?.removeItem(_key(serviceId));
        } catch {
            // Quota exceeded / private mode — downgrade silently. The
            // service will re-prompt on next use.
            return;
        }
        eventBus.emit('credentials:changed', { serviceId, present: true });
    }

    /**
     * Remove stored credentials for a service (both stores). No-op when
     * nothing was stored — still emits the event so subscribers refresh.
     * @param {string} serviceId
     */
    clearCredentials(serviceId) {
        if (!serviceId) return;
        try {
            _safeStorage(false)?.removeItem(_key(serviceId));
            _safeStorage(true)?.removeItem(_key(serviceId));
        } catch {}
        eventBus.emit('credentials:changed', { serviceId, present: false });
    }

    /** @returns {boolean} */
    hasCredentials(serviceId) {
        return this.getCredentials(serviceId) !== null;
    }

    /**
     * Request a credential prompt. The caller supplies a dialog runner
     * (`runDialog`) that must return `Promise<{username, secret, persist} | null>`.
     * Concurrent calls for the same serviceId share the first in-flight
     * Promise — the user sees exactly one dialog.
     *
     * On success, credentials are written via `setCredentials` and returned
     * in the shape `{username, secret}`. On cancel, returns null.
     *
     * @param {string} serviceId
     * @param {() => Promise<{username: string, secret: string, persist?: boolean} | null>} runDialog
     * @returns {Promise<{username: string, secret: string} | null>}
     */
    async promptForCredentials(serviceId, runDialog) {
        if (!serviceId) throw new Error('CredentialManager.promptForCredentials: serviceId required');
        if (typeof runDialog !== 'function') {
            throw new Error('CredentialManager.promptForCredentials: runDialog must be a function');
        }
        const existing = this._pending.get(serviceId);
        if (existing) return existing;

        const promise = (async () => {
            try {
                const result = await runDialog();
                if (!result) return null;
                this.setCredentials(serviceId, {
                    username: result.username,
                    secret: result.secret,
                    persist: !!result.persist,
                });
                return { username: result.username, secret: result.secret };
            } finally {
                this._pending.delete(serviceId);
            }
        })();

        this._pending.set(serviceId, promise);
        return promise;
    }

    /**
     * Build an `Authorization: Basic <b64>` header value for a service, or
     * null when no credentials are stored. Convenience for adapter/fetch
     * wrappers — secret still never reaches URL strings.
     * @param {string} serviceId
     * @returns {string | null}
     */
    buildBasicAuthHeader(serviceId) {
        const c = this.getCredentials(serviceId);
        if (!c) return null;
        const raw = `${c.username}:${c.secret}`;
        try {
            // btoa accepts only Latin-1; encodeURIComponent → escape handles
            // unicode secrets without throwing.
            return 'Basic ' + btoa(unescape(encodeURIComponent(raw)));
        } catch {
            return 'Basic ' + btoa(raw);
        }
    }
}

export const credentialManager = new CredentialManager();
export default credentialManager;
