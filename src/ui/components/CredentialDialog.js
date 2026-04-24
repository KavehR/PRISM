/**
 * CredentialDialog.js — Promise-based credential prompt modal.
 *
 * Shape mirrors PrismDialog (same overlay/content/button CSS classes, ESC
 * cancels) but adds Username + Secret + "Remember for this browser" inputs.
 * Returns `Promise<{username, secret, persist} | null>` — the CredentialManager
 * is the caller that decides what to do with the result (typically: store it
 * and hand it back to the adapter).
 *
 * @license MIT
 */

export class CredentialDialog {
    /**
     * @param {Object} opts
     * @param {string} [opts.title='Sign in']
     * @param {string} [opts.message]
     * @param {string} [opts.serviceId]         — passed through unchanged, for telemetry hooks
     * @param {string} [opts.usernameLabel='Username']
     * @param {string} [opts.secretLabel='Password']
     * @returns {Promise<{username: string, secret: string, persist: boolean} | null>}
     */
    static show({ title, message, usernameLabel, secretLabel } = {}) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'prism-dialog-overlay';

            const box = document.createElement('div');
            box.className = 'prism-dialog-content';

            const titleEl = document.createElement('div');
            titleEl.className = 'prism-dialog-title';
            titleEl.textContent = title || 'Sign in';
            box.appendChild(titleEl);

            if (message) {
                const msgEl = document.createElement('div');
                msgEl.className = 'prism-dialog-message';
                msgEl.textContent = message;
                box.appendChild(msgEl);
            }

            // ── Username row ──
            const userRow = document.createElement('div');
            userRow.className = 'prism-cred-row';
            const userLabel = document.createElement('label');
            userLabel.className = 'prism-cred-label';
            userLabel.textContent = usernameLabel || 'Username';
            const userInput = document.createElement('input');
            userInput.type = 'text';
            userInput.className = 'prism-cred-input';
            userInput.autocomplete = 'username';
            userInput.spellcheck = false;
            userRow.appendChild(userLabel);
            userRow.appendChild(userInput);
            box.appendChild(userRow);

            // ── Secret row ──
            const secRow = document.createElement('div');
            secRow.className = 'prism-cred-row';
            const secLabel = document.createElement('label');
            secLabel.className = 'prism-cred-label';
            secLabel.textContent = secretLabel || 'Password';
            const secInput = document.createElement('input');
            secInput.type = 'password';
            secInput.className = 'prism-cred-input';
            secInput.autocomplete = 'current-password';
            secRow.appendChild(secLabel);
            secRow.appendChild(secInput);
            box.appendChild(secRow);

            // ── Persist checkbox ──
            const persistRow = document.createElement('div');
            persistRow.className = 'prism-cred-row prism-cred-persist';
            const persistInput = document.createElement('input');
            persistInput.type = 'checkbox';
            persistInput.id = 'prism-cred-persist';
            const persistLabel = document.createElement('label');
            persistLabel.setAttribute('for', 'prism-cred-persist');
            persistLabel.textContent = 'Remember for this browser';
            persistLabel.style.color = '#ccc';
            persistLabel.style.fontSize = '13px';
            persistLabel.style.marginLeft = '6px';
            persistLabel.style.cursor = 'pointer';
            persistRow.appendChild(persistInput);
            persistRow.appendChild(persistLabel);
            box.appendChild(persistRow);

            const warn = document.createElement('div');
            warn.className = 'prism-cred-warning';
            warn.textContent =
                'Storing credentials in browser storage exposes them to any ' +
                'JavaScript on this page. Leave unchecked on shared computers.';
            warn.style.display = 'none';
            box.appendChild(warn);
            persistInput.addEventListener('change', () => {
                warn.style.display = persistInput.checked ? 'block' : 'none';
            });

            // ── Buttons ──
            const btnRow = document.createElement('div');
            btnRow.className = 'prism-dialog-buttons';
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'prism-dialog-btn';
            cancelBtn.textContent = 'Cancel';
            const okBtn = document.createElement('button');
            okBtn.className = 'prism-dialog-btn primary';
            okBtn.textContent = 'Sign in';
            btnRow.appendChild(cancelBtn);
            btnRow.appendChild(okBtn);
            box.appendChild(btnRow);

            overlay.appendChild(box);

            const close = (value) => {
                overlay.remove();
                document.removeEventListener('keydown', onKey);
                resolve(value);
            };
            const submit = () => {
                const username = userInput.value.trim();
                const secret = secInput.value;
                if (!username || !secret) {
                    // Don't resolve; highlight whichever field is empty.
                    if (!username) userInput.focus();
                    else secInput.focus();
                    return;
                }
                close({ username, secret, persist: persistInput.checked });
            };
            const onKey = (e) => {
                if (e.key === 'Escape') close(null);
                else if (e.key === 'Enter' && (e.target === userInput || e.target === secInput)) {
                    submit();
                }
            };
            document.addEventListener('keydown', onKey);
            okBtn.addEventListener('click', submit);
            cancelBtn.addEventListener('click', () => close(null));

            document.body.appendChild(overlay);
            _ensureStyles();
            userInput.focus();
        });
    }
}

/**
 * Inject the credential-row + warning CSS once per page. Kept local so
 * PrismDialog consumers don't have to know about these classes.
 */
function _ensureStyles() {
    if (document.getElementById('prism-credential-dialog-styles')) return;
    const style = document.createElement('style');
    style.id = 'prism-credential-dialog-styles';
    style.textContent = `
        .prism-cred-row {
            display: flex; flex-direction: column; gap: 4px;
            margin-bottom: 12px;
        }
        .prism-cred-row.prism-cred-persist {
            flex-direction: row; align-items: center; gap: 0;
        }
        .prism-cred-label {
            color: #ccc; font-size: 11px; text-transform: uppercase;
            letter-spacing: 0.5px;
        }
        .prism-cred-input {
            background: #0f0f20; border: 1px solid #2a2a45; border-radius: 4px;
            padding: 7px 10px; font-size: 13px; color: #e0e0e0;
            font-family: 'Consolas', 'Monaco', monospace;
            outline: none; transition: border-color 0.15s;
        }
        .prism-cred-input:focus { border-color: #4fc3f7; }
        .prism-cred-warning {
            color: #ffb74d; font-size: 11px; line-height: 1.45;
            padding: 8px 10px; margin-bottom: 14px;
            background: rgba(255, 183, 77, 0.08);
            border: 1px solid rgba(255, 183, 77, 0.3);
            border-radius: 4px;
        }
    `;
    document.head.appendChild(style);
}

export default CredentialDialog;
