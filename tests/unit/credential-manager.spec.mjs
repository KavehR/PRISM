/**
 * Unit tests for CredentialManager.
 *
 * Exercises store/retrieve lifecycle across sessionStorage + localStorage,
 * clear, hasCredentials, prompt deduplication, event emission, and the
 * Basic auth header builder. All tests run against the real browser
 * storage via the PRISM fixture so storage-quota / private-mode throws
 * behave correctly.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

async function resetStorage(page) {
    await page.evaluate(() => {
        for (const key of Object.keys(window.sessionStorage || {})) {
            if (key.startsWith('prism:credentials:')) sessionStorage.removeItem(key);
        }
        for (const key of Object.keys(window.localStorage || {})) {
            if (key.startsWith('prism:credentials:')) localStorage.removeItem(key);
        }
    });
}

test.describe('CredentialManager', () => {
    test.beforeEach(async ({ prismPage: page }) => {
        await resetStorage(page);
    });

    test('set/get round-trips through sessionStorage by default', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            credentialManager.setCredentials('svc-a', { username: 'alice', secret: 's3cret' });
            const sessionRaw = sessionStorage.getItem('prism:credentials:svc-a');
            const localRaw = localStorage.getItem('prism:credentials:svc-a');
            const got = credentialManager.getCredentials('svc-a');
            return { got, sessionRaw, localRaw };
        });
        expect(result.got).toEqual({ username: 'alice', secret: 's3cret' });
        expect(result.sessionRaw).toBeTruthy();
        expect(result.localRaw).toBeFalsy();
    });

    test('persist:true routes to localStorage and clears the session slot', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            credentialManager.setCredentials('svc-b', { username: 'bob', secret: 'pw' });
            credentialManager.setCredentials('svc-b', { username: 'bob', secret: 'pw', persist: true });
            return {
                session: sessionStorage.getItem('prism:credentials:svc-b'),
                local: localStorage.getItem('prism:credentials:svc-b'),
                has: credentialManager.hasCredentials('svc-b'),
            };
        });
        expect(result.session).toBeNull();
        expect(result.local).toBeTruthy();
        expect(result.has).toBe(true);
    });

    test('clearCredentials wipes both stores and emits change event', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            const { eventBus } = await import('./src/utils/EventBus.js');
            credentialManager.setCredentials('svc-c', { username: 'x', secret: 'y', persist: true });
            const seen = [];
            const off = eventBus.on('credentials:changed', (p) => seen.push(p));
            credentialManager.clearCredentials('svc-c');
            off();
            return {
                session: sessionStorage.getItem('prism:credentials:svc-c'),
                local: localStorage.getItem('prism:credentials:svc-c'),
                has: credentialManager.hasCredentials('svc-c'),
                seen,
            };
        });
        expect(result.session).toBeNull();
        expect(result.local).toBeNull();
        expect(result.has).toBe(false);
        expect(result.seen.length).toBeGreaterThanOrEqual(1);
        expect(result.seen.at(-1)).toEqual({ serviceId: 'svc-c', present: false });
    });

    test('getCredentials returns null when nothing is stored', async ({ prismPage: page }) => {
        const got = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            return credentialManager.getCredentials('svc-missing');
        });
        expect(got).toBeNull();
    });

    test('promptForCredentials dedupes concurrent calls', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            let dialogCount = 0;
            let resolveDialog;
            const runDialog = () =>
                new Promise((res) => {
                    dialogCount++;
                    resolveDialog = res;
                });
            const p1 = credentialManager.promptForCredentials('svc-dedupe', runDialog);
            const p2 = credentialManager.promptForCredentials('svc-dedupe', runDialog);
            resolveDialog({ username: 'alice', secret: 'pw', persist: false });
            const [r1, r2] = await Promise.all([p1, p2]);
            return {
                dialogCount,
                same: r1.username === r2.username && r1.secret === r2.secret,
                creds: r1,
            };
        });
        expect(result.dialogCount).toBe(1);
        expect(result.same).toBe(true);
        expect(result.creds).toEqual({ username: 'alice', secret: 'pw' });
    });

    test('promptForCredentials resolves null when the dialog cancels', async ({ prismPage: page }) => {
        const result = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            const got = await credentialManager.promptForCredentials('svc-cancel', async () => null);
            const stored = credentialManager.hasCredentials('svc-cancel');
            return { got, stored };
        });
        expect(result.got).toBeNull();
        expect(result.stored).toBe(false);
    });

    test('buildBasicAuthHeader encodes username:secret to Basic b64', async ({ prismPage: page }) => {
        const header = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            credentialManager.setCredentials('svc-b64', { username: 'user', secret: 'pw' });
            return credentialManager.buildBasicAuthHeader('svc-b64');
        });
        // btoa('user:pw') === 'dXNlcjpwdw=='
        expect(header).toBe('Basic dXNlcjpwdw==');
    });

    test('buildBasicAuthHeader returns null when no credentials stored', async ({ prismPage: page }) => {
        const header = await page.evaluate(async () => {
            const { credentialManager } = await import('./src/utils/CredentialManager.js');
            return credentialManager.buildBasicAuthHeader('svc-none');
        });
        expect(header).toBeNull();
    });
});
