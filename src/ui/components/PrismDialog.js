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
     * @returns {Promise<any>} Resolves with the clicked button's value (ESC → null)
     */
    static show({ title, message, buttons }) {
        return new Promise((resolve) => {
            // Overlay
            const overlay = document.createElement('div');
            overlay.className = 'prism-dialog-overlay';

            // Content box
            const box = document.createElement('div');
            box.className = 'prism-dialog-content';

            // Title
            const titleEl = document.createElement('div');
            titleEl.className = 'prism-dialog-title';
            titleEl.textContent = title;
            box.appendChild(titleEl);

            // Message
            const msgEl = document.createElement('div');
            msgEl.className = 'prism-dialog-message';
            msgEl.textContent = message;
            box.appendChild(msgEl);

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
