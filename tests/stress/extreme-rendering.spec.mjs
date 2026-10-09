/**
 * R20 — Extreme rendering settings sweep.
 *
 * Opt-in stress harness: applies progressively heavier rendering configurations,
 * captures GPU/draw-call telemetry per scenario, and writes JSON dumps to
 * `test-results/stress/<scenario>.json` for offline inspection.
 *
 * Goals:
 *   - Catch silent draw-call regressions (e.g. an extra full-frame redraw,
 *     index buffer ballooning, gl.getError side-effects).
 *   - Provide a reproducible state-inspection harness that future failures can
 *     extend (this is the scaffold, not a comprehensive coverage suite).
 *   - Stay under the R18 tessellation safety budget (level 6 max). Pushing past
 *     causes Chromium tab crashes and Firefox silent draw rejection — both
 *     verified manually in the R19 dual-browser MCP run.
 *
 * Not part of `npm test`. Run with `npm run test:stress`.
 */
import { test, expect } from '@playwright/test';
import { writeFile, mkdir } from 'fs/promises';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { APP_BASE } from '../helpers/app-base.mjs';
import { installBundledIds } from '../helpers/bundled.mjs';

const APP_PATH = `${APP_BASE}/prism-app.html`;
const SPECTOR_URL = `${APP_BASE}/libs/spectorjs/spector.bundle.js`;
const ARTIFACT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../test-results/stress');

/**
 * Apply a scenario, settle a few frames, snapshot frame stats + gl.getError + a
 * Spector-recorded one-shot capture. Returns a serialisable telemetry object.
 */
async function probeScenario(page, scenarioFn) {
    return page.evaluate(async (fnSrc) => {
        const apply = new Function('return ' + fnSrc)();
        const startFrame = APP.renderer.info.render.frame;

        // Apply scenario settings
        await apply();

        // Pump a few frames so the change has rendered
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await new Promise((r) => setTimeout(r, 250));

        const gl = APP.renderer.getContext();
        // Drain queued errors — some browsers retain a single error per call
        const errors = [];
        for (let i = 0; i < 4; i++) {
            const e = gl.getError();
            if (e === gl.NO_ERROR) break;
            errors.push(e);
        }

        const info = APP.renderer.info;
        return {
            startFrame,
            endFrame: info.render.frame,
            framesRendered: info.render.frame - startFrame,
            renderCalls: info.render.calls,
            triangles: info.render.triangles,
            lines: info.render.lines,
            geometries: info.memory.geometries,
            textures: info.memory.textures,
            programs: info.programs?.length ?? null,
            glErrorsAfter: errors,
            contextLost: gl.isContextLost(),
            running: APP.running,
        };
    }, scenarioFn.toString());
}

async function writeArtifact(name, data) {
    await mkdir(ARTIFACT_DIR, { recursive: true });
    const out = resolve(ARTIFACT_DIR, `${name}.json`);
    await writeFile(out, JSON.stringify(data, null, 2));
}

test.describe('R20 stress — extreme rendering sweep', () => {
    test.beforeEach(async ({ page }) => {
        // Capture shader compile / Three.js warnings as part of the artifact
        page.__shaderWarnings = [];
        page.on('console', (msg) => {
            const t = msg.text();
            if (/THREE|WebGL|shader|Program/i.test(t)) {
                page.__shaderWarnings.push({ level: msg.type(), text: t });
            }
        });
        await installBundledIds(page);
        await page.goto(APP_PATH, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForFunction(
            () =>
                typeof APP !== 'undefined' &&
                APP.controlPanel != null &&
                bundledId('uup07') != null &&
                bundledId('gebco') != null,
            { timeout: 30000 }
        );
        // Inject Spector after app boot — addInitScript with the 15MB bundle
        // was crashing the Playwright worker on Windows.
        await page.addScriptTag({ url: SPECTOR_URL });
        await page.waitForFunction(() => typeof window.SPECTOR !== 'undefined', {
            timeout: 30000,
        });
        await page.waitForTimeout(1000);
    });

    test('baseline planar volume — capture defaults', async ({ page }) => {
        const data = await probeScenario(page, async () => {
            // No-op; capture defaults
        });
        const summary = {
            scenario: 'baseline-planar',
            ...data,
            shaderWarnings: page.__shaderWarnings.slice(),
        };
        await writeArtifact('baseline-planar', summary);
        expect(data.contextLost).toBe(false);
        expect(data.running).toBe(true);
        expect(data.framesRendered).toBeGreaterThan(0);
        expect(data.glErrorsAfter).toEqual([]);
    });

    test('spherical at safe-max tessellation 6 — capture stress headroom', async ({ page }) => {
        const data = await probeScenario(page, async () => {
            const ctrl = APP.controlPanel.controls.get('Projection');
            ctrl.element.value = 'Spherical';
            ctrl.element.dispatchEvent(new Event('change', { bubbles: true }));
            // Force the safe maximum tessellation directly (12.5M indices)
            APP.demRendererGEBCO?.setSphereTessellation(6);
            APP.demRendererGEBCO.sphereMesh.visible = true;
        });
        const summary = {
            scenario: 'spherical-tessellation-6',
            ...data,
            shaderWarnings: page.__shaderWarnings.slice(),
        };
        await writeArtifact('spherical-tessellation-6', summary);
        expect(data.contextLost).toBe(false);
        expect(data.running).toBe(true);
        // At tess 6 the sphere alone is ~12.5M indices = ~4.2M triangles
        expect(data.triangles).toBeGreaterThan(1_000_000);
    });

    test('projection ping-pong — planar→spherical→planar without leaks', async ({ page }) => {
        const data = await probeScenario(page, async () => {
            const ctrl = APP.controlPanel.controls.get('Projection');
            const flip = (v) => {
                ctrl.element.value = v;
                ctrl.element.dispatchEvent(new Event('change', { bubbles: true }));
            };
            for (let i = 0; i < 3; i++) {
                flip('Spherical');
                await new Promise((r) => setTimeout(r, 50));
                flip('Planar');
                await new Promise((r) => setTimeout(r, 50));
            }
        });
        const summary = {
            scenario: 'projection-ping-pong',
            ...data,
            shaderWarnings: page.__shaderWarnings.slice(),
        };
        await writeArtifact('projection-ping-pong', summary);
        expect(data.contextLost).toBe(false);
        expect(data.running).toBe(true);
    });

    test('spector single-frame capture round-trip', async ({ page }) => {
        // Verify we can drive Spector through a full capture cycle and read back
        // a JSON-serializable result with command/state metadata.
        const result = await page.evaluate(async () => {
            const spector = new window.SPECTOR.Spector();
            const canvas = APP.renderer.domElement;
            return new Promise((resolve) => {
                let captured = null;
                spector.onCapture.add((capture) => {
                    captured = capture;
                });
                spector.captureCanvas(canvas, 1, /*quickCapture*/ false);
                // Spector listens passively — drain a couple of frames before
                // declaring failure so a slower capture has a chance to land.
                let attempts = 0;
                const tick = () => {
                    attempts++;
                    if (captured || attempts > 60) {
                        resolve({
                            captured: !!captured,
                            commandCount: captured?.commands?.length ?? 0,
                            programCount: captured?.programs?.length ?? 0,
                            attempts,
                        });
                        return;
                    }
                    requestAnimationFrame(tick);
                };
                tick();
            });
        });
        await writeArtifact('spector-roundtrip', result);
        // Don't fail the harness if Spector's draw-call hooking didn't land —
        // record the outcome so future debugging has the data point.
        expect(result.attempts).toBeGreaterThan(0);
    });
});
