/**
 * The gradient editor in a spin-off (step 5 piece 6, Kaveh's "Always,
 * hidden"): the page makes it at start, hidden even when it holds no dataset
 * with a colour ramp, and Windows > Gradient Editor opens it; File > New
 * Project puts it back on the default ramp, tied to no dataset.
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

const bundleEntry = (key, name) =>
    JSON.parse(fs.readFileSync(new URL(`../../data/bundles/${key}.json`, import.meta.url))).entries.find(
        (e) => e.name === name
    );

/** A spin-off's boot: the coastline overview alone (no colour ramp) */
const SPINOFF_BOOT = {
    format: 'prism-boot/v1',
    modes: {
        minimal: {
            label: 'Probe spin-off',
            entries: [{ ...bundleEntry('coastlines', 'Coastlines'), id: 'probe-coast' }],
            select: 'probe-coast',
            spinoff: { sections: {} },
        },
    },
};

test('a spin-off without a colour ramp still has the gradient editor, hidden; Windows opens it', async ({ page }) => {
    await page.route('**/data/autoload.json', (route) => route.fulfill({ json: SPINOFF_BOOT }));
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            !!APP.datasetEventRouter &&
            projectManager.activeDatasetId === 'probe-coast' &&
            !document.querySelector('.prism-splash'),
        null,
        { timeout: 120000 }
    );
    const r = await page.evaluate(() => {
        const box = document.getElementById('gradient-editor-container');
        const made = { editor: !!APP.gradientManager, hidden: box.style.display };
        document.querySelector('.prism-menubar [data-action="window:gradient"]').click();
        return { ...made, opened: box.style.display };
    });
    expect(r).toEqual({ editor: true, hidden: 'none', opened: 'flex' });
});

test('File > New Project puts the editor back on the default ramp, tied to no dataset', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () =>
            typeof APP !== 'undefined' &&
            !!APP.datasetEventRouter &&
            !!APP.terrainDem?.() &&
            !document.querySelector('.prism-splash'),
        null,
        { timeout: 120000 }
    );
    const r = await page.evaluate(() => {
        // GEBCO selected: the editor holds its ramp
        const gebco = projectManager.getAllDatasets().find((d) => d.dataSpec === 'dem');
        projectManager.setActiveDataset(gebco.id);
        const before = { mode: APP.activeGradientMode, dem: !!APP.activeDEMRenderer };
        projectManager.isDirty = false;
        projectManager.newProject();
        return {
            before,
            after: {
                mode: APP.activeGradientMode,
                dem: APP.activeDEMRenderer,
                volume: APP._activeVolumeDataset ?? null,
                defaultRamp: APP.grapick.getValue() === APP.defaultVolumeGradient,
            },
        };
    });
    expect(r.before).toEqual({ mode: 'dem', dem: true });
    expect(r.after).toEqual({ mode: 'volume', dem: null, volume: null, defaultRamp: true });
});
