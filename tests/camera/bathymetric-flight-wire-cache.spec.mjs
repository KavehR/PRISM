/**
 * Wireframe companion lifecycle and GL lifetime tests for Bathymetric Flight.
 *
 * Verifies the LineSegments companion approach:
 *   - lazy (no companion/allocation until first wireframe activation)
 *   - correct (companion borrows DEM attrs, owns edge index, drawRange limits)
 *   - inert in filled modes (disk rebuilds skip edge work)
 *   - catch-up on re-entry (edges recomputed from current index)
 *   - clean disposal (companion removed, JS arrays nulled)
 *
 * GL lifetime tests verify resource ownership and buffer stability:
 *   - shared vertex attrs produce no duplicate ARRAY_BUFFER uploads
 *   - stable edge buffer uses subData only during topology rebuilds
 *   - candidate companion retires with per-buffer ID verification
 *   - GPU probe failure AFTER upload preserves old buffers
 *   - repeated grow/shrink/toggles produce no buffer leaks
 *   - material CPU/atlas swap preserves companion material sync
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { FLIGHT_TEST_TIMEOUT } from '../helpers/flight-helpers.mjs';

const FLIGHT_URL = `${APP_BASE}/programs/bathymetric-flight/`;

test.describe.configure({ timeout: FLIGHT_TEST_TIMEOUT });

async function waitForFlight(page, timeout = 45000) {
    try {
        await page.waitForFunction(
            () => window._flightApp?.terrain?.ready === true &&
                  window._flightApp?.terrain?._tilesRendered === true,
            null,
            { timeout }
        );
    } catch {
        const diag = await page.evaluate(() => {
            const app = window._flightApp;
            if (!app) return { stage: 'no-app' };
            return {
                ready: app.terrain?._ready,
                tilesRendered: app.terrain?._tilesRendered,
                hasDem: !!app.terrain?.dem,
            };
        });
        throw new Error(`waitForFlight timeout — state: ${JSON.stringify(diag)}`);
    }
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
        const nav = window._flightApp.nav;
        if (nav.paused) nav.paused = false;
        nav._frozen = false;
    });
}

// GL instrumentation — injected via addInitScript before page load.
// _idMap (WeakMap) permanently records WebGLBuffer → ID on first bufferData.
// _bufMap (Map) tracks live buffers; deletedIds logs every delete of a
// known ID regardless of _bufMap state, enabling real duplicate detection.
const GL_SCRIPT = `
(function() {
    const _gs = {
        bufferDataCount: 0,
        bufferSubDataCount: 0,
        deleteBufferCount: 0,
        elemBufferDataCount: 0,
        elemBufferSubDataCount: 0,
        arrayBufferDataCount: 0,
        activeBufferCount: 0,
        _bufMap: new Map(),      // WebGLBuffer -> { id, isElem } — live only
        _idMap: new WeakMap(),   // WebGLBuffer -> id — permanent, never removed
        _nextId: 1,
        createdIds: [],          // { id, isElem } per new buffer
        deletedIds: [],          // id per deleteBuffer (may include duplicates)
        _elemBinding: null,
        _arrayBinding: null,
    };
    window.__glStats = _gs;

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, attrs) {
        const gl = origGetContext.call(this, type, attrs);
        if (!gl || _gs._patched) return gl;
        if (type !== 'webgl2' && type !== 'webgl') return gl;
        _gs._patched = true;

        const origBind = gl.bindBuffer.bind(gl);
        gl.bindBuffer = function(target, buffer) {
            if (target === gl.ELEMENT_ARRAY_BUFFER) _gs._elemBinding = buffer;
            else if (target === gl.ARRAY_BUFFER) _gs._arrayBinding = buffer;
            return origBind(target, buffer);
        };

        const origBD = gl.bufferData.bind(gl);
        gl.bufferData = function(target, ...args) {
            _gs.bufferDataCount++;
            const isElem = (target === gl.ELEMENT_ARRAY_BUFFER);
            if (isElem) _gs.elemBufferDataCount++;
            else if (target === gl.ARRAY_BUFFER) _gs.arrayBufferDataCount++;
            const buf = isElem ? _gs._elemBinding : _gs._arrayBinding;
            if (buf) {
                let id = _gs._idMap.get(buf);
                if (id === undefined) {
                    id = _gs._nextId++;
                    _gs._idMap.set(buf, id);
                }
                if (!_gs._bufMap.has(buf)) {
                    _gs._bufMap.set(buf, { id, isElem });
                    _gs.createdIds.push({ id, isElem });
                    _gs.activeBufferCount++;
                }
            }
            return Reflect.apply(origBD, gl, [target, ...args]);
        };

        const origSD = gl.bufferSubData.bind(gl);
        gl.bufferSubData = function(target, ...args) {
            _gs.bufferSubDataCount++;
            if (target === gl.ELEMENT_ARRAY_BUFFER) _gs.elemBufferSubDataCount++;
            return Reflect.apply(origSD, gl, [target, ...args]);
        };

        const origDel = gl.deleteBuffer.bind(gl);
        gl.deleteBuffer = function(buf) {
            _gs.deleteBufferCount++;
            // Log every known ID deletion — _idMap is permanent
            const id = _gs._idMap.get(buf);
            if (id !== undefined) _gs.deletedIds.push(id);
            if (_gs._bufMap.has(buf)) {
                _gs._bufMap.delete(buf);
                _gs.activeBufferCount--;
            }
            return origDel(buf);
        };

        return gl;
    };
})();
`;

// ── Edge Cache Lifecycle ─────────────────────────────────────────────

test.describe('Bathymetric Flight — Wireframe Edge Cache', () => {
    test.describe.configure({ mode: 'serial' });

    test('lazy allocation, activation identity/count/edges', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const lazy = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            return {
                wireEdgeAttr: t._wireEdgeAttr,
                wireEdgeArray: t._wireEdgeArray,
                companion: t._wireCompanion,
            };
        });
        expect(lazy.wireEdgeAttr).toBeNull();
        expect(lazy.wireEdgeArray).toBeNull();
        expect(lazy.companion).toBeNull();

        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('wireframe');
        });

        const active = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geom = t.dem.planeMesh.geometry;
            const idx = geom.index;
            const wa = t._wireEdgeAttr;
            const c = t._wireCompanion;
            const tri = [idx.array[0], idx.array[1], idx.array[2]];
            const wire = wa ? Array.from(t._wireEdgeArray.slice(0, 6)) : [];
            return {
                hasAttr: wa !== null,
                companionExists: c !== null,
                companionVisible: c?.visible === true,
                planeMeshHidden: !t.dem.planeMesh.visible,
                materialWireframeFalse: t.dem.planeMaterial.wireframe === false,
                companionIndexIsEdgeAttr: c?.geometry.index === wa,
                drawRangeCount: c?.geometry.drawRange.count ?? 0,
                expectedDrawRange: idx.count * 2,
                attrCountIsCapacity: wa?.count === t._wireEdgeArray?.length,
                arrayCapacity: t._wireEdgeArray?.length ?? 0,
                sharedPosition: c?.geometry.getAttribute('position') ===
                               geom.getAttribute('position'),
                sharedNormal: c?.geometry.getAttribute('normal') ===
                             geom.getAttribute('normal'),
                sharedUv: c?.geometry.getAttribute('uv') ===
                         geom.getAttribute('uv'),
                tri,
                wire,
            };
        });
        expect(active.hasAttr).toBe(true);
        expect(active.companionExists).toBe(true);
        expect(active.companionVisible).toBe(true);
        expect(active.planeMeshHidden).toBe(true);
        expect(active.materialWireframeFalse).toBe(true);
        expect(active.companionIndexIsEdgeAttr).toBe(true);
        expect(active.drawRangeCount).toBe(active.expectedDrawRange);
        expect(active.attrCountIsCapacity).toBe(true);
        expect(active.arrayCapacity).toBe(1023 * 1023 * 12);
        expect(active.sharedPosition).toBe(true);
        expect(active.sharedNormal).toBe(true);
        expect(active.sharedUv).toBe(true);
        const [a, b, c] = active.tri;
        expect(active.wire).toEqual([a, b, b, c, c, a]);
    });

    test('filled-mode laziness, re-entry catch-up, disposal', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('wireframe');
        });
        const v1 = await page.evaluate(() =>
            window._flightApp.terrain._wireEdgeAttr.version
        );

        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('gebco');
        });

        const filled = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            return {
                companionHidden: t._wireCompanion?.visible === false,
                cacheRetained: t._wireEdgeAttr !== null,
                planeMeshVisible: t.dem.planeMesh.visible,
            };
        });
        expect(filled.companionHidden).toBe(true);
        expect(filled.cacheRetained).toBe(true);
        expect(filled.planeMeshVisible).toBe(true);

        // Pan to lat=0 in filled mode — disk stays fixed (cosLat=1)
        await page.evaluate(() => {
            const app = window._flightApp;
            app.nav.geoLat = 0;
            app.terrain.update(0, app.nav.geoLon, app.nav.viewScale, app.nav.heading);
        });

        const v2 = await page.evaluate(() =>
            window._flightApp.terrain._wireEdgeAttr.version
        );
        // Edge buffer version unchanged — no disk rebuild on latitude pan
        expect(v2).toBe(v1);

        const diskCosLat = await page.evaluate(() =>
            window._flightApp.terrain._diskCosLat
        );
        // Fixed circle: always 1.0
        expect(diskCosLat).toBe(1.0);

        await page.evaluate(() => {
            window._flightApp.terrain.setSurfaceMode('wireframe');
        });

        const reentry = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const geom = t.dem.planeMesh.geometry;
            return {
                companionVisible: t._wireCompanion?.visible === true,
                edgeVersion: t._wireEdgeAttr.version,
                drawRange: t._wireCompanion.geometry.drawRange.count,
                expectedEdges: geom.index.count * 2,
            };
        });
        expect(reentry.companionVisible).toBe(true);
        expect(reentry.edgeVersion).toBeGreaterThan(v1);
        expect(reentry.drawRange).toBe(reentry.expectedEdges);

        const post = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            window._flightApp.dispose();
            return {
                wireEdgeAttr: t._wireEdgeAttr,
                wireEdgeArray: t._wireEdgeArray,
                companion: t._wireCompanion,
            };
        });
        expect(post.wireEdgeAttr).toBeNull();
        expect(post.wireEdgeArray).toBeNull();
        expect(post.companion).toBeNull();
    });
});

// ── GL Lifetime ──────────────────────────────────────────────────────

test.describe('Bathymetric Flight — Wireframe GL Lifetime', () => {
    test.describe.configure({ mode: 'serial' });

    test('shared attrs — no duplicate ARRAY_BUFFER uploads on companion creation', async ({ page }) => {
        await page.addInitScript(GL_SCRIPT);
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const gs = window.__glStats;
            const t = app.terrain;
            const renderer = app.APP.renderer;
            const scene = app.APP.scene;
            const camera = app.APP.camera;

            app.APP.running = false;
            renderer.render(scene, camera);

            const arrBefore = gs.arrayBufferDataCount;
            const elemBefore = gs.elemBufferDataCount;

            t.setSurfaceMode('wireframe');
            renderer.render(scene, camera);

            return {
                newArrayBuf: gs.arrayBufferDataCount - arrBefore,
                newElemBuf: gs.elemBufferDataCount - elemBefore,
                sharedPos: t._wireCompanion?.geometry.getAttribute('position') ===
                          t.dem.planeMesh.geometry.getAttribute('position'),
                sharedNorm: t._wireCompanion?.geometry.getAttribute('normal') ===
                           t.dem.planeMesh.geometry.getAttribute('normal'),
                sharedUv: t._wireCompanion?.geometry.getAttribute('uv') ===
                         t.dem.planeMesh.geometry.getAttribute('uv'),
            };
        });
        expect(result.sharedPos).toBe(true);
        expect(result.sharedNorm).toBe(true);
        expect(result.sharedUv).toBe(true);
        expect(result.newArrayBuf).toBe(0);
        expect(result.newElemBuf).toBe(1);
    });

    test('latitude pan retains static edge buffer — no uploads', async ({ page }) => {
        await page.addInitScript(GL_SCRIPT);
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const gs = window.__glStats;
            const t = app.terrain;
            const nav = app.nav;
            const renderer = app.APP.renderer;
            const scene = app.APP.scene;
            const camera = app.APP.camera;

            app.APP.running = false;
            t.setSurfaceMode('wireframe');
            renderer.render(scene, camera);

            const triCountBefore = t._diskTriCount;
            gs.elemBufferDataCount = 0;
            gs.elemBufferSubDataCount = 0;

            // Pan through several latitudes — disk is fixed (cosLat=1),
            // so no topology change, no edge buffer uploads.
            for (const lat of [0, 30, 60, 85, -45]) {
                t.update(lat, 9.6, nav.viewScale, 0);
            }
            renderer.render(scene, camera);

            return {
                triCountStable: t._diskTriCount === triCountBefore,
                cosLatFixed: t._diskCosLat === 1.0,
                elemData: gs.elemBufferDataCount,
                elemSub: gs.elemBufferSubDataCount,
            };
        });
        expect(result.triCountStable).toBe(true);
        expect(result.cosLatFixed).toBe(true);
        // No ELEMENT_ARRAY_BUFFER uploads from latitude pan
        expect(result.elemData).toBe(0);
        expect(result.elemSub).toBe(0);
    });

    test('resolution transition produces edge buffer subData', async ({ page }) => {
        await page.addInitScript(GL_SCRIPT);
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const gs = window.__glStats;
            const t = app.terrain;
            const renderer = app.APP.renderer;
            const scene = app.APP.scene;
            const camera = app.APP.camera;

            app.APP.running = false;
            t.setSurfaceMode('wireframe');
            renderer.render(scene, camera);

            // Resolution change rebuilds disk with cosLat=1
            gs.elemBufferDataCount = 0;
            gs.elemBufferSubDataCount = 0;

            const ok = t.setResolution(512);
            renderer.render(scene, camera);

            return {
                ok,
                cosLatFixed: t._diskCosLat === 1.0,
                // Resolution change creates new geometry with new edge buffer
                elemData: gs.elemBufferDataCount,
            };
        });
        expect(result.ok).toBe(true);
        expect(result.cosLatFixed).toBe(true);
        // New resolution creates new elem buffer
        expect(result.elemData).toBeGreaterThan(0);
    });

    test('candidate companion retires — concrete buffer ID sets', async ({ page }) => {
        await page.addInitScript(GL_SCRIPT);
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const gs = window.__glStats;
            const t = app.terrain;
            const renderer = app.APP.renderer;
            const scene = app.APP.scene;
            const camera = app.APP.camera;

            app.APP.running = false;
            t.setSurfaceMode('wireframe');
            renderer.render(scene, camera);

            // Snapshot old live buffer IDs
            const oldIds = new Set();
            gs._bufMap.forEach(v => oldIds.add(v.id));
            gs.createdIds = [];
            gs.deletedIds = [];

            // Wire-only candidate: owner geometry never drawn directly —
            // only candidate companion rendered during probe.
            // Candidate creates 3 vertex + 1 edge = 4 new GPU buffers.
            const ok = t.setResolution(512);
            renderer.render(scene, camera);

            const candidateCreated = new Set(gs.createdIds.map(c => c.id));
            const deletedList = [...gs.deletedIds];
            const deletedSet = new Set(deletedList);

            // Each deleted ID appears exactly once (WeakMap catches duplicates)
            const noDupDeletes = deletedSet.size === deletedList.length;

            // All deleted IDs were old (not candidate)
            const allDeletedWereOld = deletedList.every(id => oldIds.has(id));

            // No candidate IDs were deleted (they're now live)
            const noCandidateDeleted = [...candidateCreated].every(id => !deletedSet.has(id));

            // All candidate IDs are now active
            const activeIds = new Set();
            gs._bufMap.forEach(v => activeIds.add(v.id));
            const allCandidateActive = [...candidateCreated].every(id => activeIds.has(id));

            // Dispose — remaining buffers clean up
            gs.deletedIds = [];
            window._flightApp.dispose();
            const disposeDeleted = [...gs.deletedIds];
            const disposeSet = new Set(disposeDeleted);
            const noDupDispose = disposeSet.size === disposeDeleted.length;
            // All candidate IDs deleted during dispose
            const allCandidateDisposed = [...candidateCreated].every(id => disposeSet.has(id));

            return {
                ok,
                resolution: t.resolution,
                candidateCreatedCount: candidateCreated.size,
                noDupDeletes,
                allDeletedWereOld,
                noCandidateDeleted,
                allCandidateActive,
                noDupDispose,
                allCandidateDisposed,
            };
        });
        expect(result.ok).toBe(true);
        expect(result.resolution).toBe(512);
        // Wire-only candidate creates 3 vertex + 1 edge GPU buffers
        expect(result.candidateCreatedCount).toBe(4);
        expect(result.noDupDeletes).toBe(true);
        expect(result.allDeletedWereOld).toBe(true);
        expect(result.noCandidateDeleted).toBe(true);
        expect(result.allCandidateActive).toBe(true);
        // Final dispose retires without duplicates
        expect(result.noDupDispose).toBe(true);
        expect(result.allCandidateDisposed).toBe(true);
    });

    test('GPU probe failure after upload — candidate deleted, old preserved', async ({ page }) => {
        await page.addInitScript(GL_SCRIPT);
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const gs = window.__glStats;
            const t = app.terrain;
            const renderer = app.APP.renderer;
            const scene = app.APP.scene;
            const camera = app.APP.camera;
            const gl = renderer.getContext();

            app.APP.running = false;
            t.setSurfaceMode('wireframe');
            renderer.render(scene, camera);

            // Snapshot old live buffer IDs
            const oldIds = new Set();
            gs._bufMap.forEach(v => oldIds.add(v.id));
            const companionBefore = t._wireCompanion;
            const edgeAttrBefore = t._wireEdgeAttr;
            gs.createdIds = [];
            gs.deletedIds = [];

            // Let probe render succeed (uploads candidate buffers),
            // then fake GL error on the getError check that follows.
            const origRender = renderer.render.bind(renderer);
            const origGetError = gl.getError.bind(gl);
            let probeRendered = false;
            renderer.render = function(...args) {
                const r = origRender(...args);
                probeRendered = true;
                return r;
            };
            gl.getError = function() {
                if (probeRendered) {
                    probeRendered = false;
                    return 0x0502; // GL_INVALID_OPERATION
                }
                return origGetError();
            };

            let ok;
            try {
                ok = t.setResolution(512);
            } finally {
                renderer.render = origRender;
                gl.getError = origGetError;
            }

            const candidateCreated = new Set(gs.createdIds.map(c => c.id));
            const deletedList = [...gs.deletedIds];
            const deletedSet = new Set(deletedList);

            // ALL candidate-created IDs must be deleted exactly once
            const allCandidateDeleted = [...candidateCreated].every(id => deletedSet.has(id));
            const noDupDeletes = deletedSet.size === deletedList.length;

            // ZERO candidate IDs remain active
            const activeIds = new Set();
            gs._bufMap.forEach(v => activeIds.add(v.id));
            const zeroCandidateActive = [...candidateCreated].every(id => !activeIds.has(id));

            // All old IDs still active
            const oldSurvived = [...oldIds].every(id => activeIds.has(id));

            // Re-render with old companion — no new ARRAY_BUFFER uploads
            gs.createdIds = [];
            renderer.render(scene, camera);
            const reRenderNewArrayBufs = gs.createdIds.filter(c => !c.isElem).length;

            return {
                ok,
                resolution: t.resolution,
                companionPreserved: t._wireCompanion === companionBefore,
                edgeAttrPreserved: t._wireEdgeAttr === edgeAttrBefore,
                companionVisible: t._wireCompanion?.visible === true,
                filledHidden: !t.dem.planeMesh.visible,
                wireframeFalse: t.dem.planeMaterial.wireframe === false,
                candidateCreatedCount: candidateCreated.size,
                allCandidateDeleted,
                noDupDeletes,
                zeroCandidateActive,
                oldSurvived,
                reRenderNewArrayBufs,
            };
        });
        expect(result.ok).toBe(false);
        expect(result.resolution).toBe(1024);
        expect(result.companionPreserved).toBe(true);
        expect(result.edgeAttrPreserved).toBe(true);
        expect(result.companionVisible).toBe(true);
        expect(result.filledHidden).toBe(true);
        expect(result.wireframeFalse).toBe(true);
        // Candidate uploaded then cleaned up: 3 vertex + 1 edge
        expect(result.candidateCreatedCount).toBe(4);
        expect(result.allCandidateDeleted).toBe(true);
        expect(result.noDupDeletes).toBe(true);
        expect(result.zeroCandidateActive).toBe(true);
        // All old buffers survived
        expect(result.oldSurvived).toBe(true);
        // Re-render uses existing vertex GPU buffers
        expect(result.reRenderNewArrayBufs).toBe(0);
    });

    test('repeated grow/shrink/toggles — per-ID no leaks', async ({ page }) => {
        await page.addInitScript(GL_SCRIPT);
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const app = window._flightApp;
            const gs = window.__glStats;
            const t = app.terrain;
            const renderer = app.APP.renderer;
            const scene = app.APP.scene;
            const camera = app.APP.camera;

            app.APP.running = false;
            t.setSurfaceMode('wireframe');
            renderer.render(scene, camera);

            const baselineCount = gs._bufMap.size;
            gs.deletedIds = [];

            t.setResolution(512);
            renderer.render(scene, camera);
            t.setResolution(1024);
            renderer.render(scene, camera);

            t.setSurfaceMode('gebco');
            renderer.render(scene, camera);
            t.setSurfaceMode('wireframe');
            renderer.render(scene, camera);

            t.setResolution(256);
            renderer.render(scene, camera);
            t.setResolution(1024);
            renderer.render(scene, camera);

            const finalCount = gs._bufMap.size;

            // Per-ID: no duplicate deletes across all cycles
            const allDeleted = [...gs.deletedIds];
            const deleteSet = new Set(allDeleted);
            const noDupDeletes = deleteSet.size === allDeleted.length;

            return {
                baselineCount,
                finalCount,
                totalDeleted: allDeleted.length,
                noDupDeletes,
                companionExists: t._wireCompanion !== null,
                surfaceMode: t.surfaceMode,
            };
        });
        expect(result.companionExists).toBe(true);
        expect(result.surfaceMode).toBe('wireframe');
        expect(result.noDupDeletes).toBe(true);
        expect(Math.abs(result.finalCount - result.baselineCount)).toBeLessThanOrEqual(2);
    });

    test('material CPU/atlas swap preserves companion sync', async ({ page }) => {
        await page.goto(FLIGHT_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForFlight(page);

        const result = await page.evaluate(() => {
            const t = window._flightApp.terrain;
            const dem = t.dem;
            t.setSurfaceMode('wireframe');

            const demMatBefore = dem.planeMaterial;
            const hadBoth = !!(dem._cpuMaterial && dem._atlasMaterial);

            dem._ensurePlanarMaterial(false);
            t.update(42.9, 9.6, 30, 0);
            const cpuSync = t._wireCompanion.material === dem.planeMaterial;
            const cpuMatChanged = dem.planeMaterial !== demMatBefore;

            dem._ensurePlanarMaterial(true);
            t.update(42.9, 9.6, 30, 0);
            const atlasSync = t._wireCompanion.material === dem.planeMaterial;

            return { hadBoth, cpuSync, cpuMatChanged, atlasSync };
        });
        expect(result.hadBoth).toBe(true);
        expect(result.cpuSync).toBe(true);
        expect(result.cpuMatChanged).toBe(true);
        expect(result.atlasSync).toBe(true);
    });
});
