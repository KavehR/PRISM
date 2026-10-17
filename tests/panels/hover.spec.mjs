/**
 * The hover in the app (src/app/Hover.js, step 5 piece 4b): the pointer over
 * the selected DEM reads its surface point — the status bar's position and
 * depth, the cursor label, the disc on the surface, its Raw Data row — and
 * leaving the view clears them; an Orbit Mode change gives the new orbit the
 * hover's pivot (the DEM plane among its targets).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

test.setTimeout(180000);

test.beforeEach(async ({ page }) => {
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
});

/** What the DEM hover shows: the status readout, the cursor label, the disc, the last Raw Data row asked for */
const readings = (page) =>
    page.evaluate(() => {
        const label = [...document.querySelectorAll('body > div')].find((d) =>
            /^Lat -?[\d.]+°Lon /.test(d.textContent)
        );
        const disc = APP.scene.children.find(
            (o) => o.isMesh && o.geometry?.type === 'CircleGeometry' && o.renderOrder === 9999
        );
        return {
            status: document.getElementById('status-geo').style.display !== 'none',
            word: document.getElementById('status-depth-label').textContent,
            depth: document.getElementById('status-depth').textContent,
            label: label?.style.display === 'block' ? label.textContent : null,
            disc: !!disc?.visible,
            row: window.__rows?.at(-1) ?? null,
        };
    });

test('the pointer over the selected DEM reads its surface point; leaving the view clears it', async ({ page }) => {
    const gebco = await page.evaluate(() => {
        // The Raw Data rows the hover asks for
        const panel = APP.rawDataPanel;
        const hovered = panel.hovered.bind(panel);
        panel.hovered = (item) => {
            (window.__rows ??= []).push(item);
            return hovered(item);
        };
        return projectManager.activeDatasetId;
    });
    const c = await page.evaluate(() => {
        const r = APP.renderer.domElement.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    // The tiles under the pointer may still be loading: hover until it reads
    await expect
        .poll(
            async () => {
                await page.mouse.move(c.x + 1, c.y);
                await page.mouse.move(c.x, c.y);
                return (await readings(page)).status;
            },
            { timeout: 60000 }
        )
        .toBe(true);
    const over = await readings(page);
    expect(over.word).toBe('Depth');
    expect(over.depth).toMatch(/^-?\d+\.\d m$/);
    expect(over.label).toMatch(/^Lat -?\d+\.\d{4}°Lon -?\d+\.\d{4}°Depth -?\d+\.\d m$/);
    expect(over.label.endsWith(over.depth)).toBe(true);
    expect(over.disc).toBe(true);
    expect(over.row.datasetId).toBe(gebco);
    expect(Number.isInteger(over.row.key) && over.row.key >= 0 && over.row.key < 256 * 256).toBe(true);

    // Off the view (onto the menu bar)
    await page.mouse.move(5, 5);
    const away = await readings(page);
    expect(away).toMatchObject({ status: false, label: null, disc: false, row: null });
});

test("an Orbit Mode change gives the new orbit the hover's pivot", async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const select = APP.controlPanel.controls.get('Orbit Mode').element;
        select.value = 'Auto-Center';
        select.dispatchEvent(new Event('change'));
        const orbit = APP.controls;
        const targets = orbit.getRaycastTargets?.() ?? [];
        return {
            focus: orbit.focusMode,
            groundPlane: orbit.pivotOnGroundPlane,
            dem: targets.includes(APP.terrainDem().planeMesh),
            floor: !APP._gridFloor || targets.includes(APP._gridFloor),
            // No volume in this boot: no voxel to pivot on, the orbit target kept
            pivot: orbit.findPivot(APP.camera, new THREE.Vector2(0, 0)),
            converging: orbit._convActive,
        };
    });
    expect(r).toEqual({
        focus: 'auto-center',
        groundPlane: true,
        dem: true,
        floor: true,
        pivot: null,
        converging: false,
    });
});
