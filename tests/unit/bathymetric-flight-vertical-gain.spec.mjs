/**
 * Vertical gain independence tests for the Bathymetric Flight spin-off.
 *
 * Verifies that world-Y displacement for fixed raw elevations is
 * independent of viewScale — geographic zoom (F/R keys) changes only
 * horizontal extent.  Vertical gain is controlled exclusively by the
 * surface/depth exaggeration shader uniforms (rescaleYSurface/Depth).
 *
 * The fixture uses DEMTileRenderer.prototype.setElevationExaggeration and
 * setCircularClipping (production methods, not copies) bound to a
 * lightweight DEM object with real split uniforms.  A real THREE.Mesh with -PI/2 rotation inside a
 * _yawPivot group provides actual mesh.matrixWorld to reconstruct the
 * local-Z displacement → world-Y transform the GPU vertex shader produces.
 *
 * Scale30's prior vertical presentation is preserved — the same raw
 * elevation produces the same world Y at viewScale 30 as at any other
 * viewScale; horizontal zoom no longer proportionally magnifies relief.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL   = `${APP_BASE}/tests/unit/harness.html`;
const TERRAIN_URL   = `${APP_BASE}/src/spinoffs/bathymetric-flight/TerrainScene.js`;
const DEM_URL       = `${APP_BASE}/src/rendering/renderers/DEMTileRenderer.js`;

const IMPORT_MAP = JSON.stringify({
    imports: {
        'three':         `${APP_BASE}/libs/three.js-master/build/three.module.min.js`,
        'three/addons/': `${APP_BASE}/libs/three.js-master/examples/jsm/`,
    },
});

async function gotoHarness(page) {
    await page.route('**/tests/unit/harness.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const injected = body.replace('</head>',
            `<script type="importmap">${IMPORT_MAP}</script>\n</head>`);
        await route.fulfill({ body: injected, headers: response.headers() });
    });
    await page.goto(HARNESS_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
}

/**
 * Set up TerrainScene with a lightweight DEM fixture backed by the real
 * DEMTileRenderer.prototype.setElevationExaggeration and real split
 * uniforms.  Initialized to 4/4 exaggeration matching production.
 */
async function setupTerrainWithRealUniforms(page) {
    await page.evaluate(async ({ terrainUrl, demUrl }) => {
        const THREE = await import('three');
        window._THREE = THREE;
        const { TerrainScene } = await import(terrainUrl);
        const { DEMTileRenderer } = await import(demUrl);

        const scene = new THREE.Scene();
        const renderer = { getContext() { return null; } };
        const ts = new TerrainScene(scene, renderer);

        // Real PlaneGeometry mesh with -PI/2 rotation (matches production)
        const geom = new THREE.PlaneGeometry(1, 1, 4, 4);
        const BASE_RESCALE_Y = 1.0 / 100000;  // METRES_PER_SCENE_UNIT
        const uniforms = {
            rescaleYSurface: { value: BASE_RESCALE_Y },
            rescaleYDepth:   { value: BASE_RESCALE_Y },
            // Written every frame by TerrainScene.update() (progressive support)
            circularClipEnabled: { value: 0 },
            circularClipCenter:  { value: new THREE.Vector2() },
            circularClipRadius:  { value: 1 },
        };
        const mat = new THREE.ShaderMaterial({ uniforms });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.rotation.x = -Math.PI / 2;

        // Lightweight DEM fixture with fields required by the production
        // setElevationExaggeration method
        const demFixture = {
            planeMesh: mesh,
            planeMaterial: mat,
            metadata: { planeSize: 1024, segments: 1023 },
            _geoPhysSize: 1024,
            _baseRescaleY: BASE_RESCALE_Y,
            _baseSphericalRescaleY: null,
            settings: { rescaleY: BASE_RESCALE_Y, sphericalRescaleY: null },
            _atlasMaterial: null,
            _cpuMaterial: null,
            sphereMaterial: null,
            _elevationExaggeration: 1,
            _surfaceExaggeration: 1,
            _depthExaggeration: 1,
        };
        // Bind production methods — not copies
        demFixture.setElevationExaggeration =
            DEMTileRenderer.prototype.setElevationExaggeration;
        demFixture.setCircularClipping =
            DEMTileRenderer.prototype.setCircularClipping;

        // Initialize to 4/4 matching production (TerrainScene constructor
        // sets _surfExag/_depthExag = 4 and calls dem.setElevationExaggeration
        // during init).  Must happen before assigning to ts.dem so the
        // uniforms reflect the 4× base that TerrainScene expects.
        demFixture.setElevationExaggeration(4, 4);

        ts.dem = demFixture;
        ts._yawPivot.add(mesh);

        // Mock _layerSync.syncStandaloneDEM — finite coverage on both axes
        ts._layerSync = {
            syncStandaloneDEM(_dem, _lat, _lon, _lodW, _lodH, _vs) {
                return {
                    demLonCoverage: 90,
                    demLatCoverage: 90,
                    degPerPix: 90 / 1024,
                    offsetDelta: { dx: 0, dy: 0 },
                    effectiveZoom: 4,
                };
            },
        };

        // Mock _computeFootprint to avoid camera dependency
        ts._computeFootprint = () => ({ lonRange: 90, latRange: 90 });

        window._ts = ts;

        /**
         * Compute world Y for a raw elevation value at the mesh center.
         * Replicates the vertex shader's splitDisp logic, then transforms
         * the resulting local-Z displacement through actual matrixWorld.
         */
        window._computeWorldY = function(elevation) {
            const rySurf = demFixture.planeMaterial.uniforms.rescaleYSurface.value;
            const ryDepth = demFixture.planeMaterial.uniforms.rescaleYDepth.value;
            const rescaleY = elevation >= 0 ? rySurf : ryDepth;
            const localDisp = elevation * rescaleY;
            mesh.updateMatrixWorld(true);
            const v = new THREE.Vector3(0, 0, localDisp);
            v.applyMatrix4(mesh.matrixWorld);
            return v.y;
        };
    }, { terrainUrl: TERRAIN_URL, demUrl: DEM_URL });
}

// Test elevations: deep ocean, sea level, land
const TEST_ELEVATIONS = [-4000, 0, 500];

// ViewScale range: min endpoint, mid-range, reference, max endpoint
const VIEW_SCALES = [0.5, 1.8548, 7.3964, 30, 60, 120];

// ── Scale.z structural invariant ────────────────────────────────────

test.describe('Vertical gain independence', () => {

    test('scale.z is 1.0 across full viewScale range including endpoints', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(({ scales }) => {
            const ts = window._ts;
            return scales.map(vs => {
                ts.update(42.9, 5.9, vs, 0);
                return { viewScale: vs, scaleZ: ts.dem.planeMesh.scale.z };
            });
        }, { scales: VIEW_SCALES });
        for (const r of results) {
            expect(r.scaleZ).toBe(1.0);
        }
    });

    test('scaleX/Y change with viewScale while scaleZ stays 1.0', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(() => {
            const ts = window._ts;
            const out = [];
            for (const vs of [120, 30, 0.5]) {
                ts.update(42.9, 5.9, vs, 0);
                const s = ts.dem.planeMesh.scale;
                out.push({ viewScale: vs, x: s.x, y: s.y, z: s.z });
            }
            return out;
        });
        expect(results[0].x).not.toBeCloseTo(results[1].x, 3);
        expect(results[1].x).not.toBeCloseTo(results[2].x, 3);
        for (const r of results) {
            expect(r.z).toBe(1.0);
        }
    });

    // ── World-Y displacement: exag 4/4 (default) ───────────────────

    test('Scale30 reference: world Y matches expected values at exag 4/4', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(() => {
            const ts = window._ts;
            // Fixture already initialized at 4/4 matching production
            ts.update(42.9, 5.9, 30, 0);
            return [-4000, 0, 500].map(e => ({
                elevation: e,
                worldY: window._computeWorldY(e),
            }));
        });
        // -4000m * (1e-5 * 4) = -0.16, 0 = 0, +500m * (1e-5 * 4) = 0.02
        expect(results[0].worldY).toBeCloseTo(-0.16, 10);
        expect(results[1].worldY).toBeCloseTo(0, 10);
        expect(results[2].worldY).toBeCloseTo(0.02, 10);
    });

    test('world Y at exag 4/4 identical across all viewScales', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(({ scales, elevations }) => {
            const ts = window._ts;
            // Fixture already initialized at 4/4 matching production
            return scales.map(vs => {
                ts.update(42.9, 5.9, vs, 0);
                return {
                    viewScale: vs,
                    worldYs: elevations.map(e => window._computeWorldY(e)),
                };
            });
        }, { scales: VIEW_SCALES, elevations: TEST_ELEVATIONS });

        const ref = results.find(r => r.viewScale === 30).worldYs;
        for (const r of results) {
            for (let i = 0; i < TEST_ELEVATIONS.length; i++) {
                expect(r.worldYs[i]).toBeCloseTo(ref[i], 10);
            }
        }
    });

    // ── World-Y displacement: exag 0/0 (flat) ──────────────────────

    test('world Y at exag 0/0: all elevations produce zero, all viewScales', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(({ scales, elevations }) => {
            const ts = window._ts;
            ts.setExaggeration(0, 0);
            return scales.map(vs => {
                ts.update(42.9, 5.9, vs, 0);
                return elevations.map(e => window._computeWorldY(e));
            });
        }, { scales: VIEW_SCALES, elevations: TEST_ELEVATIONS });
        for (const row of results) {
            for (const y of row) {
                expect(y).toBeCloseTo(0, 10);
            }
        }
    });

    // ── World-Y displacement: surface-only (8/0) ───────────────────

    test('surface-only exag 8/0: positive elevation scaled, negative flat', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(({ scales }) => {
            const ts = window._ts;
            ts.setExaggeration(8, 0);
            return scales.map(vs => {
                ts.update(42.9, 5.9, vs, 0);
                return {
                    viewScale: vs,
                    negY: window._computeWorldY(-4000),
                    zeroY: window._computeWorldY(0),
                    posY: window._computeWorldY(500),
                };
            });
        }, { scales: VIEW_SCALES });

        for (const r of results) {
            expect(r.negY).toBeCloseTo(0, 10);           // depth domain, depthExag=0
            expect(r.zeroY).toBeCloseTo(0, 10);
            // +500m * (1e-5 * 8) = 0.04
            expect(r.posY).toBeCloseTo(0.04, 10);
        }
    });

    // ── World-Y displacement: depth-only (0/250) ───────────────────

    test('depth-only exag 0/250: negative elevation scaled, positive flat', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(({ scales }) => {
            const ts = window._ts;
            ts.setExaggeration(0, 250);
            return scales.map(vs => {
                ts.update(42.9, 5.9, vs, 0);
                return {
                    viewScale: vs,
                    negY: window._computeWorldY(-4000),
                    zeroY: window._computeWorldY(0),
                    posY: window._computeWorldY(500),
                };
            });
        }, { scales: VIEW_SCALES });

        for (const r of results) {
            // -4000m * (1e-5 * 250) = -10.0
            expect(r.negY).toBeCloseTo(-10.0, 10);
            expect(r.zeroY).toBeCloseTo(0, 10);
            expect(r.posY).toBeCloseTo(0, 10);           // surface domain, surfExag=0
        }
    });

    // ── World-Y displacement: asymmetric (8/250) ───────────────────

    test('asymmetric exag 8/250: independent factors, all viewScales', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const results = await page.evaluate(({ scales }) => {
            const ts = window._ts;
            ts.setExaggeration(8, 250);
            return scales.map(vs => {
                ts.update(42.9, 5.9, vs, 0);
                return {
                    viewScale: vs,
                    negY: window._computeWorldY(-4000),
                    zeroY: window._computeWorldY(0),
                    posY: window._computeWorldY(500),
                };
            });
        }, { scales: VIEW_SCALES });

        for (const r of results) {
            // -4000m * (1e-5 * 250) = -10.0 (depth domain, depthExag=250)
            expect(r.negY).toBeCloseTo(-10.0, 10);
            expect(r.zeroY).toBeCloseTo(0, 10);
            // +500m * (1e-5 * 8) = 0.04 (surface domain, surfExag=8)
            expect(r.posY).toBeCloseTo(0.04, 10);
        }
    });

    // ── Wire companion ──────────────────────────────────────────────

    test('wire companion shares scale.z = 1.0 after update', async ({ page }) => {
        await gotoHarness(page);
        await setupTerrainWithRealUniforms(page);
        const result = await page.evaluate(async () => {
            const THREE = await import('three');
            const ts = window._ts;
            const cGeom = new THREE.BufferGeometry();
            cGeom.setAttribute('position',
                new THREE.Float32BufferAttribute([0, 0, 0], 3));
            const companion = new THREE.LineSegments(cGeom, ts.dem.planeMaterial);
            ts._wireCompanion = companion;
            ts._yawPivot.add(companion);

            const out = [];
            for (const vs of [120, 30, 0.5]) {
                ts.update(42.9, 5.9, vs, 0);
                out.push({
                    viewScale: vs,
                    meshZ: ts.dem.planeMesh.scale.z,
                    wireZ: companion.scale.z,
                    same: companion.scale.z === ts.dem.planeMesh.scale.z,
                });
            }
            return out;
        });
        for (const r of result) {
            expect(r.meshZ).toBe(1.0);
            expect(r.wireZ).toBe(1.0);
            expect(r.same).toBe(true);
        }
    });
});
