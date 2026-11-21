/**
 * Reusable page.evaluate helpers for PRISM tests.
 */

/**
 * Start-up over (APP.booted): its final selection made. prismPage hands a
 * test over once the bundled datasets are in, while start-up still runs; a
 * test that selects something and checks later waits for this first, else
 * start-up's own selection may replace its.
 */
export async function startupOver(page) {
    await page.waitForFunction(() => APP.booted === true, null, { timeout: 120000 });
}

/**
 * The globe's Acceleration Structure for this page's DEMs (Visualization
 * Controls › Projection): the tests of the Visible Patch choose it, the
 * Quadtree being the default from its phase 4 (Kaveh 2026-11-21). Where the
 * row is not built (no DEM selected yet), through the engine's setter.
 * @param {import('@playwright/test').Page} page
 * @param {'patch'|'quadtree'} structure
 */
export async function useGlobeStructure(page, structure) {
    await page.evaluate(async (s) => {
        const select = APP.controlPanel?.controls?.get('Acceleration Structure')?.element;
        if (select) {
            select.value = s;
            select.dispatchEvent(new Event('change'));
            return;
        }
        const { setGlobeStructure } = await import('./src/layers/DemLayer.js');
        setGlobeStructure(APP, s);
    }, structure);
}

/**
 * Activate a bundled dataset by its source key (e.g. 'uup07'; see
 * tests/helpers/bundled.mjs).
 */
export async function activateDataset(page, key) {
    return page.evaluate((k) => {
        const id = bundledId(k);
        if (!id) return false;
        projectManager.setActiveDataset(id);
        return true;
    }, key);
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
                return Array.from(el.querySelectorAll('.prism-control-label')).map((l) => l.textContent.trim());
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
        return all.map((d) => ({ name: d.name, spec: d.dataSpec, id: d.id }));
    });
}

/**
 * Get projection dropdown options.
 */
export async function getProjectionOptions(page) {
    return page.evaluate(() => {
        const c = APP.controlPanel.controls.get('Projection');
        return c?.element ? Array.from(c.element.options).map((o) => o.value) : [];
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
