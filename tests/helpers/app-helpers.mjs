/**
 * Reusable page.evaluate helpers for PRISM tests.
 */

/**
 * The About box shown (AboutSplash.js, the start's splash over the page): its lines as the old alert gave them (a
 * paragraph's lines one per line, paragraphs a blank line apart) and its logo's source.
 */
export async function aboutSplash(page) {
    await page.waitForSelector('.prism-about-splash.visible', { timeout: 10000 });
    return page.evaluate(() => {
        const el = document.querySelector('.prism-about-splash');
        return {
            text: [...el.querySelectorAll('.prism-about-lines')].map((p) => p.innerText).join('\n\n'),
            logo: el.querySelector('.prism-splash-logo')?.getAttribute('src') ?? null,
        };
    });
}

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
 * A projection's Acceleration Structure for this page's DEMs (Visualization
 * Controls › Projection: the row acts on the projection shown, each its own
 * choice, Kaveh 2026-11-20 phase 5): on that projection, as the user picks it
 * in the row; on the other one (or where the row is not built), through the
 * setters the row calls.
 * @param {import('@playwright/test').Page} page
 * @param {'patch'|'quadtree'} structure
 * @param {'planar'|'spherical'} mode
 */
export async function useStructure(page, structure, mode) {
    await page.evaluate(
        async ({ s, m }) => {
            const select = APP.controlPanel?.controls?.get('Acceleration Structure')?.element;
            if (select && (APP.currentProjection ?? 'planar') === m) {
                select.value = s;
                select.dispatchEvent(new Event('change'));
                return;
            }
            // (the row shows that projection's choice once it is shown: app.setProjection)
            const { setStructure } = await import('./src/layers/DemLayer.js');
            setStructure(APP, s, m);
        },
        { s: structure, m: mode }
    );
}

/**
 * The globe's Acceleration Structure: the tests of the Visible Patch choose it, the Quadtree being the globe's
 * default from its phase 4 (Kaveh 2026-11-21); asked on the plane too (the row there sets the plane's own).
 * @param {import('@playwright/test').Page} page
 * @param {'patch'|'quadtree'} structure
 */
export async function useGlobeStructure(page, structure) {
    await useStructure(page, structure, 'spherical');
}

/**
 * The plane's Acceleration Structure (Kaveh 2026-11-20, phase 5, "Quadtree on the plane too"): the Quadtree laid flat
 * (the plane's default from 2026-11-22) or its one-level window ('patch').
 * @param {import('@playwright/test').Page} page
 * @param {'patch'|'quadtree'} structure
 */
export async function usePlaneStructure(page, structure) {
    await useStructure(page, structure, 'planar');
}

/**
 * The plane's one-level window from the start, for the tests of that engine (the plane's Quadtree being the default
 * from 2026-11-22): set on the shared DEM engine as soon as the page has its layers, so a page the test boots makes its
 * DEMs with it (the engine is made on first use); on a page booted already, switched at once.
 * @param {import('@playwright/test').Page} page
 */
export async function usePlaneWindow(page) {
    await page.waitForFunction(() => typeof APP !== 'undefined' && !!APP.layers && !!APP.renderer, null, {
        timeout: 60000,
    });
    await usePlaneStructure(page, 'patch');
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
