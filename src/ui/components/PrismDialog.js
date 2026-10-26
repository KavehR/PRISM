/**
 * PrismDialog.js — Promise-based reusable modal dialog
 *
 * Usage:
 *   const result = await PrismDialog.show({
 *       title: 'Confirm Action',
 *       message: 'Are you sure?',
 *       buttons: [
 *           { label: 'Yes', value: 'yes', primary: true },
 *           { label: 'Cancel', value: null },
 *       ],
 *   });
 */

export class PrismDialog {
    /**
     * Show a modal dialog with N buttons.
     * @param {Object} opts
     * @param {string} opts.title
     * @param {string} opts.message
     * @param {Array<{label: string, value: any, primary?: boolean}>} opts.buttons
     * @param {string} [opts.variant] - 'error' | 'warning' | undefined (default)
     * @param {string} [opts.details] - Optional preformatted text block (query URL, stack trace)
     * @param {string} [opts.detailsHTML] - Optional HTML body (e.g. an ERDDAP error page).
     *   Rendered inside a sandboxed iframe with `srcdoc`, no `allow-scripts`, so
     *   script/form execution is blocked. Takes priority over `details` when both
     *   are provided (details is still appended below as a plain-text block —
     *   useful for showing the failing query URL alongside the HTML body).
     * @param {HTMLElement} [opts.body] - Optional live content under the message (e.g. the Plugin Manager's checkboxes)
     * @returns {Promise<any>} Resolves with the clicked button's value (ESC → null)
     */
    static show({ title, message, buttons, variant, details, detailsHTML, rawHtml, body }) {
        return new Promise((resolve) => {
            // Overlay
            const overlay = document.createElement('div');
            overlay.className = 'prism-dialog-overlay';

            // Content box
            const box = document.createElement('div');
            box.className = 'prism-dialog-content' + (variant ? ' ' + variant : '');

            // Title
            const titleEl = document.createElement('div');
            titleEl.className = 'prism-dialog-title';
            titleEl.textContent = title;
            box.appendChild(titleEl);

            // Message
            const msgEl = document.createElement('div');
            msgEl.className = 'prism-dialog-message';
            if (rawHtml) {
                msgEl.innerHTML = message;
            } else {
                msgEl.textContent = message;
            }
            box.appendChild(msgEl);

            // Optional HTML details block (e.g., ERDDAP error page) — rendered
            // inside a sandboxed iframe so inline scripts/forms cannot execute.
            if (detailsHTML) {
                const frame = document.createElement('iframe');
                frame.className = 'prism-dialog-details-html';
                frame.setAttribute('sandbox', ''); // Empty sandbox attr = maximum restriction
                frame.setAttribute('srcdoc', detailsHTML);
                frame.setAttribute('title', 'Error response body');
                box.appendChild(frame);
            }

            // Optional preformatted details block (e.g., failing query URL + response body)
            if (details) {
                const detailsEl = document.createElement('pre');
                detailsEl.className = 'prism-dialog-details';
                detailsEl.textContent = details;
                box.appendChild(detailsEl);
            }

            if (body) box.appendChild(body);

            // Buttons
            const btnRow = document.createElement('div');
            btnRow.className = 'prism-dialog-buttons';
            for (const btn of buttons) {
                const el = document.createElement('button');
                el.className = 'prism-dialog-btn' + (btn.primary ? ' primary' : '');
                el.textContent = btn.label;
                el.addEventListener('click', () => close(btn.value));
                btnRow.appendChild(el);
            }
            box.appendChild(btnRow);
            overlay.appendChild(box);

            function close(value) {
                overlay.remove();
                document.removeEventListener('keydown', onKey);
                resolve(value);
            }

            function onKey(e) {
                if (e.key === 'Escape') close(null);
            }
            document.addEventListener('keydown', onKey);

            document.body.appendChild(overlay);
            // Focus first primary button (or first button)
            const firstBtn = btnRow.querySelector('.primary') || btnRow.querySelector('button');
            if (firstBtn) firstBtn.focus();
        });
    }

    /**
     * Pastel-red error dialog for streaming / HTTP / JSON failures.
     * @param {string} title - e.g. 'ERDDAP Stream Error'
     * @param {string} message - human-readable summary
     * @param {string | {text?: string, html?: string}} [details] -
     *   Either a preformatted text block (legacy string form) or a rich object:
     *     - `text` → preformatted `<pre>` block (query URL, stack trace, etc.)
     *     - `html` → sandboxed iframe showing the server's HTML error page
     *   Both fields may be supplied — the iframe renders first, then the text
     *   block below it.
     */
    static showError(title, message, details) {
        let textBlock, htmlBlock;
        if (details && typeof details === 'object') {
            textBlock = details.text;
            htmlBlock = details.html;
        } else if (typeof details === 'string') {
            textBlock = details;
        }
        return PrismDialog.show({
            title,
            message,
            details: textBlock,
            detailsHTML: htmlBlock,
            variant: 'error',
            buttons: [{ label: 'Close', value: null, primary: true }],
        });
    }

    /**
     * Light-orange warning dialog for input validation rejections.
     * @param {string} title - e.g. 'Value Out of Range'
     * @param {string} message - why the value was rejected
     */
    static showWarning(title, message) {
        return PrismDialog.show({
            title,
            message,
            variant: 'warning',
            buttons: [{ label: 'OK', value: null, primary: true }],
        });
    }

    /** Preset: 3rd dataset tries to join curtain mode */
    static showThirdDatasetDialog(nameA, nameB) {
        return PrismDialog.show({
            title: 'Curtain Mode: Maximum Reached',
            message: 'Curtain mode supports 2 datasets. Replace one to add the new dataset.',
            buttons: [
                { label: `Replace ${nameA}`, value: 'replaceA' },
                { label: `Replace ${nameB}`, value: 'replaceB' },
                { label: 'Cancel', value: null },
            ],
        });
    }

    /** Preset: reference dataset deactivating curtain */
    static showDeactivationDialog() {
        return PrismDialog.show({
            title: 'Curtain Mode: Reference Deactivating',
            message: 'The reference dataset is leaving curtain mode. What should happen to the paired dataset?',
            buttons: [
                { label: 'Clean Break (both off)', value: 'cleanBreak', primary: true },
                { label: 'Cascade (other becomes standalone)', value: 'cascade' },
            ],
        });
    }
}
