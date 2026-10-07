/**
 * S-111 seabed mask — arrows below the GEBCO bathymetry must be culled
 * (positions zeroed), arrows above must carry real geometry.
 *
 * Exercises the two-tier cull in S111Renderer._redrawArrows: the GEBCO
 * mask (new, preventive) takes precedence; the sub-threshold 0.1 mm/s
 * floor stays as a fallback when GEBCO isn't in coverage or is opted
 * out via APP.seabedMaskingEnabled.
 *
 * We synthesise a vector-field dataset (its layer draws the grid)
 * — no ERDDAP round-trip, no auto-loaded fixture — so the test stays
 * fast and hermetic. The GEBCO renderer is stubbed via APP.sampleGebcoDepthAt
 * so we control exactly what seabed depth the cull sees.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

// Build a synthetic 3D S-111 layer: 2×2 horizontal grid, `depthAxis`
// slices at the given metres-below-sea-level depths, 1 timeline step, all
// cells carrying a uniform 0.5 m/s current at 45°. Returns, per cell,
// whether the dataset layer's arrow block is zeroed.
function buildLayerInPage(page, { depthAxis }) {
    return page.evaluate(async (depthAxisArr) => {
        const { Dataset } = await import('./src/project/Dataset.js');
        const nLon = 2,
            nLat = 2,
            nDepth = depthAxisArr.length,
            steps = 1;
        const bounds = { west: 33.0, east: 34.0, south: 34.5, north: 35.5 };
        const cellsPerSlice = nLon * nLat;
        const volSize = nDepth * cellsPerSlice;

        const speed3D = new Float32Array(volSize);
        const direction3D = new Float32Array(volSize);
        for (let i = 0; i < volSize; i++) {
            speed3D[i] = 0.5;
            direction3D[i] = 45;
        }
        const surfSpeed = new Float32Array(cellsPerSlice).fill(0.5);
        const surfDir = new Float32Array(cellsPerSlice).fill(45);

        const meta = {
            grid: { nLon, nLat, nDepth },
            time: { steps, first: null },
            bounds,
            speed: { max: 1.0 },
            noDataValue: -9999,
            depths: depthAxisArr,
        };

        const ds = new Dataset({
            name: 'SEABED_TEST',
            dataSpec: 'vector-field',
            localData: {
                grids: [{ name: 'SEABED_TEST', meta, speed: surfSpeed, direction: surfDir, speed3D, direction3D }],
            },
        });
        const vectorField = APP.layers.create(ds);
        await vectorField.ready;
        const layer = vectorField.renderer.layers[0];

        const positions = layer.mesh.geometry.attributes.position.array;
        const vPerArrow = layer.vPerArrow;

        // For each (z, row, col) cell, record whether its arrow block is
        // entirely zero in the position buffer. Zero means "culled".
        const cells = [];
        for (let z = 0; z < nDepth; z++) {
            for (let r = 0; r < nLat; r++) {
                for (let c = 0; c < nLon; c++) {
                    const idx = z * cellsPerSlice + r * nLon + c;
                    const pi = idx * vPerArrow * 3;
                    let allZero = true;
                    for (let k = 0; k < vPerArrow * 3; k++) {
                        if (positions[pi + k] !== 0) {
                            allZero = false;
                            break;
                        }
                    }
                    cells.push({ z, r, c, zDepth: depthAxisArr[z], allZero });
                }
            }
        }

        APP.layers.remove(ds.id);
        return cells;
    }, depthAxis);
}

test.describe('S-111 seabed mask — arrows culled below GEBCO bathymetry', () => {
    test('GEBCO stub @ 100 m: shallow slices keep arrows, deep slices zeroed', async ({ prismPage: page }) => {
        await page.evaluate(() => {
            APP.sampleGebcoDepthAt = () => 100; // flat seabed at 100 m below sea level
        });

        const cells = await buildLayerInPage(page, { depthAxis: [0, 50, 200] });

        const byZ = (z) => cells.filter((c) => c.z === z);

        // Surface (z=0, depth=0): above seabed → arrows drawn.
        for (const cell of byZ(0)) {
            expect(cell.allZero, `surface cell z=0 r=${cell.r} c=${cell.c} should NOT be zeroed`).toBe(false);
        }
        // Mid-column (z=1, depth=50 m): still above 100 m seabed → drawn.
        for (const cell of byZ(1)) {
            expect(cell.allZero, `mid cell z=1 r=${cell.r} c=${cell.c} (d=50 m) should NOT be zeroed`).toBe(false);
        }
        // Deep (z=2, depth=200 m): BELOW seabed (200 > 100) → every cell
        // must be zeroed by the new mask.
        for (const cell of byZ(2)) {
            expect(cell.allZero, `deep cell z=2 r=${cell.r} c=${cell.c} (d=200 m) should be zeroed`).toBe(true);
        }
    });

    test('GEBCO no-coverage (Infinity): legacy sub-threshold floor still runs, cells with real speed survive', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => {
            APP.sampleGebcoDepthAt = () => Infinity; // no GEBCO tiles in area
        });

        // With Infinity everywhere, the seabed check becomes a no-op and
        // the legacy sub-threshold floor is the only cull. Every cell has
        // speed 0.5 m/s, far above the 1e-4 floor, so all survive.
        const cells = await buildLayerInPage(page, { depthAxis: [0, 50, 200] });
        for (const cell of cells) {
            expect(cell.allZero, `cell z=${cell.z} should survive when GEBCO is out of coverage`).toBe(false);
        }
    });

    test('kill-switch: APP.seabedMaskingEnabled=false forces the APP helper to return Infinity', async ({
        prismPage: page,
    }) => {
        // Flip the flag WITHOUT stubbing the helper — we're exercising the
        // `seabedMaskingEnabled === false` short-circuit inside the real
        // APP.sampleGebcoDepthAt binding. The helper must return Infinity
        // regardless of GEBCO state, and the renderer must therefore leave
        // deep-slice arrows un-culled.
        const killSwitchReturnsInfinity = await page.evaluate(() => {
            APP.seabedMaskingEnabled = false;
            return APP.sampleGebcoDepthAt(33.5, 35.0) === Infinity;
        });
        expect(killSwitchReturnsInfinity).toBe(true);

        const cells = await buildLayerInPage(page, { depthAxis: [0, 50, 200] });
        for (const cell of cells) {
            expect(cell.allZero, `cell z=${cell.z} should not be zeroed when masking is disabled`).toBe(false);
        }

        await page.evaluate(() => {
            APP.seabedMaskingEnabled = true;
        });
    });
});
