/**
 * Reusable page.evaluate helpers for PRISM tests.
 */

/**
 * Activate a dataset by its APP ID field name (e.g. 'volumeDatasetId').
 */
export async function activateDataset(page, appIdField) {
    return page.evaluate((field) => {
        const id = APP[field];
        if (!id) return false;
        projectManager.setActiveDataset(id);
        return true;
    }, appIdField);
}

/**
 * Get all visible folder titles in the control panel.
 */
export async function getVisibleFolders(page) {
    return page.evaluate(() => {
        const folders = document.querySelectorAll('.prism-folder-title');
        const titles = [];
        for (const f of folders) {
            const el = f.closest('.prism-panel-folder');
            if (el && el.style.display !== 'none') titles.push(f.textContent.trim());
        }
        return titles;
    });
}

/**
 * Get control labels within a specific folder.
 */
export async function getControlLabelsInFolder(page, folderTitle) {
    return page.evaluate((title) => {
        const folders = document.querySelectorAll('.prism-folder-title');
        for (const f of folders) {
            if (f.textContent.trim() === title) {
                const el = f.closest('.prism-panel-folder');
                if (!el) return [];
                return Array.from(el.querySelectorAll('.prism-control-label'))
                    .map(l => l.textContent.trim());
            }
        }
        return [];
    }, folderTitle);
}

/**
 * Check if a folder exists and is visible.
 */
export async function folderVisible(page, title) {
    return page.evaluate((t) => {
        const folders = document.querySelectorAll('.prism-folder-title');
        for (const f of folders) {
            if (f.textContent.trim() === t) {
                const el = f.closest('.prism-panel-folder');
                return el && el.style.display !== 'none';
            }
        }
        return false;
    }, title);
}

/**
 * Get all datasets from ProjectManager.
 */
export async function getAllDatasets(page) {
    return page.evaluate(() => {
        const all = projectManager.getAllDatasets();
        return all.map(d => ({ name: d.name, spec: d.dataSpec, id: d.id }));
    });
}

/**
 * Get projection dropdown options.
 */
export async function getProjectionOptions(page) {
    return page.evaluate(() => {
        const c = APP.controlPanel.controls.get('Projection');
        return c?.element ? Array.from(c.element.options).map(o => o.value) : [];
    });
}

/**
 * Get clipping checkbox state.
 */
export async function getClippingCheckboxState(page) {
    return page.evaluate(() => {
        const f = APP.controlPanel.getFolder('Geographic Clipping');
        return f?._headerCheckbox ? f._headerCheckbox.checked : null;
    });
}
