/**
 * Camera Transition Tests — Operation Stabilize Camera
 *
 * Detects abrupt camera "jumps" (instant teleportation) across all known
 * camera mutation paths. Each test captures camera state before and after
 * an action, asserting that transitions are smooth (not instant) or that
 * the camera remains stationary when it should.
 *
 * Jump detection method: for animated transitions, we check that the camera
 * has NOT completed >90% of its journey within 50ms (~3 frames). Instant
 * teleports will show 100% completion; smooth animations will show <50%.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { activateDataset } from '../helpers/app-helpers.mjs';

// ── Helpers ──────────────────────────────────────────────────────────────

/** Get camera position, orbit target, and up vector */
async function getCameraState(page) {
    return page.evaluate(() => ({
        position: {
            x: APP.camera.position.x,
            y: APP.camera.position.y,
            z: APP.camera.position.z,
        },
        target: {
            x: APP.controls.target.x,
            y: APP.controls.target.y,
            z: APP.controls.target.z,
        },
        up: {
            x: APP.camera.up.x,
            y: APP.camera.up.y,
            z: APP.camera.up.z,
        },
    }));
}

/** Euclidean distance between two {x,y,z} points */
function dist3(a, b) {
    return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
}

/**
 * Assert a camera transition is animated, not instant.
 *
 * Captures state synchronously right after the action (before any rAF tick).
 * If the camera has already reached the final position, it's an instant jump.
 * An animated transition leaves the camera near its starting position until rAF ticks advance it.
 *
 * @param {string} label - description for error messages
 * @param {object} immediate - camera state captured immediately after action (same JS tick)
 * @param {object} final_ - camera state after animation completes
 * @param {object} before - camera state before the action
 * @param {string} field - 'position' or 'target'
 */
function assertAnimated(label, immediate, final_, before, field = 'position') {
    const totalDelta = dist3(before[field], final_[field]);
    if (totalDelta < 0.01) return; // no significant movement — skip

    // How far did the camera move from "before" in the same JS tick as the action?
    const immediateDelta = dist3(before[field], immediate[field]);
    const ratio = immediateDelta / totalDelta;

    // If animated: camera should be at ≤20% progress (still near start, no rAF tick yet)
    // If instant: camera is at 100% (fully at target)
    expect(ratio, `${label}: ${field} jumped ${(ratio * 100).toFixed(0)}% in same tick — no animation`).toBeLessThan(
        0.2
    );
}

/**
 * Assert a transition seen mid-way: shortly after the action (`early`) the
 * camera has not reached its final state yet; an instant jump already has.
 *
 * @param {string} label - description for error messages
 * @param {object} before - camera state before the action
 * @param {object} early - camera state shortly after the action
 * @param {object} final_ - camera state after the animation completes
 * @param {string} field - 'position' or 'target'
 */
function assertSmooth(label, before, early, final_, field = 'position') {
    const totalDelta = dist3(before[field], final_[field]);
    if (totalDelta < 0.01) return; // no significant movement — skip
    const remaining = dist3(early[field], final_[field]) / totalDelta;
    expect(remaining, `${label}: ${field} already at its target — no animation`).toBeGreaterThan(0.05);
}

/**
 * Perform an action and capture camera state immediately (same JS tick) plus after completion.
 * Returns { immediate, final_ }
 */
async function actionAndCapture(page, actionCode) {
    const immediate = await page.evaluate((code) => {
        // Execute the action
        new Function(code)();
        // Capture state synchronously — no rAF has fired yet
        return {
            position: { x: APP.camera.position.x, y: APP.camera.position.y, z: APP.camera.position.z },
            target: { x: APP.controls.target.x, y: APP.controls.target.y, z: APP.controls.target.z },
            up: { x: APP.camera.up.x, y: APP.camera.up.y, z: APP.camera.up.z },
        };
    }, actionCode);
    // Wait for animation to complete
    await page.waitForTimeout(800);
    const final_ = await getCameraState(page);
    return { immediate, final_ };
}

/** Switch camera view via APP.switchCameraView (exposed on APP object) */
async function setCameraView(page, view) {
    await page.evaluate((v) => APP.switchCameraView(v), view);
}

/** Toggle orthographic mode via control panel change event */
async function setOrthoMode(page, enabled) {
    await page.evaluate((e) => {
        const ctrl = APP.controlPanel.controls.get('Orthographic');
        if (ctrl?.element) {
            ctrl.element.checked = e;
            ctrl.element.dispatchEvent(new Event('change'));
        }
    }, enabled);
}

/** Switch projection via control panel change event */
async function setProjection(page, mode) {
    await page.evaluate((m) => {
        const ctrl = APP.controlPanel.controls.get('Projection');
        if (ctrl?.element) {
            ctrl.element.value = m;
            ctrl.element.dispatchEvent(new Event('change'));
        }
    }, mode);
}

// ── A. Camera should NOT change ──────────────────────────────────────────

test.describe('Camera Stability — No-Move Actions', () => {
    test('volume visibility toggle does not move camera', async ({ prismPage: page }) => {
        const before = await getCameraState(page);

        await page.evaluate(() => {
            const ds = projectManager.getDataset(projectManager.volumeDatasetId);
            if (ds) ds.setVisible(false);
        });
        await page.waitForTimeout(100);
        const afterHide = await getCameraState(page);

        expect(dist3(before.position, afterHide.position), 'camera position moved on visibility hide').toBeLessThan(
            0.001
        );
        expect(dist3(before.target, afterHide.target), 'orbit target moved on visibility hide').toBeLessThan(0.001);

        // Restore visibility
        await page.evaluate(() => {
            const ds = projectManager.getDataset(projectManager.volumeDatasetId);
            if (ds) ds.setVisible(true);
        });
        await page.waitForTimeout(100);
        const afterShow = await getCameraState(page);

        expect(dist3(before.position, afterShow.position), 'camera position moved on visibility show').toBeLessThan(
            0.001
        );
        expect(dist3(before.target, afterShow.target), 'orbit target moved on visibility show').toBeLessThan(0.001);
    });

    test('DEM visibility toggle does not move camera', async ({ prismPage: page }) => {
        const before = await getCameraState(page);

        await page.evaluate(() => {
            const ds = projectManager.getDataset(projectManager.gebcoDatasetId);
            if (ds) ds.setVisible(false);
        });
        await page.waitForTimeout(100);
        const after = await getCameraState(page);

        expect(dist3(before.position, after.position), 'camera moved on DEM hide').toBeLessThan(0.001);
        expect(dist3(before.target, after.target), 'orbit target moved on DEM hide').toBeLessThan(0.001);

        // Restore
        await page.evaluate(() => {
            const ds = projectManager.getDataset(projectManager.gebcoDatasetId);
            if (ds) ds.setVisible(true);
        });
    });

    test('tracking visibility toggle does not move camera', async ({ prismPage: page }) => {
        const before = await getCameraState(page);

        await page.evaluate(() => {
            const ds = projectManager.getDataset(projectManager.trackingDatasetId);
            if (ds) ds.setVisible(false);
        });
        await page.waitForTimeout(100);
        const after = await getCameraState(page);

        expect(dist3(before.position, after.position), 'camera moved on tracking hide').toBeLessThan(0.001);
        expect(dist3(before.target, after.target), 'orbit target moved on tracking hide').toBeLessThan(0.001);

        // Restore
        await page.evaluate(() => {
            const ds = projectManager.getDataset(projectManager.trackingDatasetId);
            if (ds) ds.setVisible(true);
        });
    });

    test('group eye cascade does not move camera', async ({ prismPage: page }) => {
        const before = await getCameraState(page);

        // Toggle all TS stations off via group dataset visibility
        await page.evaluate(() => {
            const all = projectManager.getAllDatasets();
            const tsDatasets = all.filter((d) => d.dataSpec === 'ts_water_column');
            for (const ds of tsDatasets) ds.setVisible(false);
        });
        await page.waitForTimeout(150);
        const afterOff = await getCameraState(page);

        expect(dist3(before.position, afterOff.position), 'camera moved on group cascade off').toBeLessThan(0.001);
        expect(dist3(before.target, afterOff.target), 'orbit target moved on group cascade off').toBeLessThan(0.001);

        // Restore
        await page.evaluate(() => {
            const all = projectManager.getAllDatasets();
            const tsDatasets = all.filter((d) => d.dataSpec === 'ts_water_column');
            for (const ds of tsDatasets) ds.setVisible(true);
        });
        await page.waitForTimeout(100);
        const afterOn = await getCameraState(page);

        expect(dist3(before.position, afterOn.position), 'camera moved on group cascade on').toBeLessThan(0.001);
    });
});

// ── B. Camera Transitions Should Be Smooth ───────────────────────────────

test.describe('Camera Transitions — Smooth, Not Instant', () => {
    test('camera view switch persp → top is animated', async ({ prismPage: page }) => {
        await setCameraView(page, 'persp');
        await page.waitForTimeout(600);
        const before = await getCameraState(page);

        const { immediate, final_ } = await actionAndCapture(page, `APP.switchCameraView('top')`);
        assertAnimated('persp→top', immediate, final_, before, 'position');
    });

    test('camera view switch top → persp is animated', async ({ prismPage: page }) => {
        await setCameraView(page, 'top');
        await page.waitForTimeout(600);
        const before = await getCameraState(page);

        const { immediate, final_ } = await actionAndCapture(page, `APP.switchCameraView('persp')`);
        assertAnimated('top→persp', immediate, final_, before, 'position');
    });

    test('camera view switch persp → front is animated', async ({ prismPage: page }) => {
        await setCameraView(page, 'persp');
        await page.waitForTimeout(600);
        const before = await getCameraState(page);

        const { immediate, final_ } = await actionAndCapture(page, `APP.switchCameraView('front')`);
        assertAnimated('persp→front', immediate, final_, before, 'position');
    });

    test('camera view switch persp → left is animated', async ({ prismPage: page }) => {
        await setCameraView(page, 'persp');
        await page.waitForTimeout(600);
        const before = await getCameraState(page);

        const { immediate, final_ } = await actionAndCapture(page, `APP.switchCameraView('left')`);
        assertAnimated('persp→left', immediate, final_, before, 'position');
    });

    test('camera view switch between ortho presets is animated', async ({ prismPage: page }) => {
        await setCameraView(page, 'top');
        await page.waitForTimeout(600);
        const before = await getCameraState(page);

        const { immediate, final_ } = await actionAndCapture(page, `APP.switchCameraView('front')`);
        assertAnimated('top→front', immediate, final_, before, 'position');
    });

    test('dataset activation does NOT move camera (only Go-to-layer moves it)', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(500);
        const before = await getCameraState(page);

        // Switch active dataset — camera must stay put
        await page.evaluate(() => projectManager.setActiveDataset(projectManager.trackingDatasetId));
        await page.waitForTimeout(500);
        const after = await getCameraState(page);

        expect(dist3(before.position, after.position), 'camera position moved on dataset activation').toBeLessThan(
            0.001
        );
        expect(dist3(before.target, after.target), 'orbit target moved on dataset activation').toBeLessThan(0.001);
    });

    test('Go to layer frames camera smoothly', async ({ prismPage: page }) => {
        await activateDataset(page, 'volumeDatasetId');
        await page.waitForTimeout(600);

        const barVisible = await page.evaluate(() => {
            const bar = document.getElementById('goto-layer-bar');
            return bar && bar.style.display !== 'none';
        });

        if (!barVisible) {
            test.skip();
            return;
        }

        const before = await getCameraState(page);

        await page.evaluate(() => {
            const bar = document.getElementById('goto-layer-bar');
            const btn = bar?.querySelector('button');
            if (btn) btn.click();
        });

        // Go-to handler uses setTimeout(200ms) — capture right after it fires
        await page.waitForTimeout(250);
        const early = await getCameraState(page);
        await page.waitForTimeout(600);
        const final_ = await getCameraState(page);

        assertSmooth('Go-to-layer', before, early, final_, 'position');
    });
});

// ── C. Projection / Ortho Camera Coherence ───────────────────────────────

test.describe('Camera Coherence — Projection & Ortho', () => {
    test('orthographic toggle preserves orbit target and direction', async ({ prismPage: page }) => {
        // Ensure perspective mode
        await setOrthoMode(page, false);
        await page.waitForTimeout(200);

        const before = await getCameraState(page);

        // Switch to orthographic
        await setOrthoMode(page, true);
        await page.waitForTimeout(200);

        const after = await getCameraState(page);

        // Orbit target should be preserved
        expect(dist3(before.target, after.target), 'ortho toggle moved orbit target').toBeLessThan(0.01);

        // Camera direction should be preserved
        const beforeDir = normalize3(sub3(before.position, before.target));
        const afterDir = normalize3(sub3(after.position, after.target));
        const dotProduct = dot3(beforeDir, afterDir);
        expect(dotProduct, 'ortho toggle changed camera direction').toBeGreaterThan(0.99);

        // Restore
        await setOrthoMode(page, false);
    });

    test('ortho round-trip preserves camera state', async ({ prismPage: page }) => {
        await setOrthoMode(page, false);
        await page.waitForTimeout(200);

        const before = await getCameraState(page);

        // Round trip: persp → ortho → persp
        await setOrthoMode(page, true);
        await page.waitForTimeout(100);
        await setOrthoMode(page, false);
        await page.waitForTimeout(200);

        const after = await getCameraState(page);

        expect(dist3(before.position, after.position), 'ortho round-trip shifted camera position').toBeLessThan(0.1);
        expect(dist3(before.target, after.target), 'ortho round-trip shifted orbit target').toBeLessThan(0.01);
    });

    test('projection planar → spherical keeps camera outside geometry', async ({ prismPage: page }) => {
        // Start in planar, perspective
        await setOrthoMode(page, false);
        await setCameraView(page, 'persp');
        await page.waitForTimeout(300);

        // Switch to spherical
        await setProjection(page, 'Spherical');
        await page.waitForTimeout(500);

        const after = await getCameraState(page);
        const distFromOrigin = Math.sqrt(after.position.x ** 2 + after.position.y ** 2 + after.position.z ** 2);

        // Camera should be outside the spherical globe (radius ~1.0)
        expect(distFromOrigin, 'camera ended up inside spherical geometry').toBeGreaterThan(0.5);

        // Restore planar
        await setProjection(page, 'Planar');
    });

    test('projection spherical → planar keeps reasonable camera distance', async ({ prismPage: page }) => {
        // Start in spherical
        await setOrthoMode(page, false);
        await setCameraView(page, 'persp');
        await setProjection(page, 'Spherical');
        await page.waitForTimeout(500);

        // Switch to planar
        await setProjection(page, 'Planar');
        await page.waitForTimeout(500);

        const after = await getCameraState(page);
        const distFromOrigin = Math.sqrt(after.position.x ** 2 + after.position.y ** 2 + after.position.z ** 2);

        expect(distFromOrigin, 'camera too close after projection switch').toBeGreaterThan(0.3);
        expect(distFromOrigin, 'camera too far after projection switch').toBeLessThan(20);
    });
});

// ── Vector math helpers ──────────────────────────────────────────────────

function sub3(a, b) {
    return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot3(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

function normalize3(v) {
    const len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    if (len < 0.0001) return { x: 0, y: 0, z: 0 };
    return { x: v.x / len, y: v.y / len, z: v.z / len };
}
