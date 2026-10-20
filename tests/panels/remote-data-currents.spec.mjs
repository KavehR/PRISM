/**
 * Test: Remote Data Stream — Currents (u, v) pseudo-parameter (Phase C1).
 *
 * Exercises the detection, dropdown injection, and finalize-stream hand-off
 * for paired water_u / water_v currents. Stubs the panel state directly
 * instead of hitting live ERDDAP — the network path is covered by manual
 * smoke verification against NCEI Cyprus as part of the session.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.describe('Remote Data Stream — Currents (u, v)', () => {
    test('pseudo-parameter option appears when both water_u and water_v are present', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const injected = await page.evaluate(() => {
            const panel = APP.erddapPanel;
            panel._parameters = [
                { id: 'water_temp', name: 'water_temp', longName: 'Temperature', units: 'degC', range: [-2, 34] },
                { id: 'salinity', name: 'salinity', longName: 'Salinity', units: 'psu', range: [0, 42] },
                { id: 'water_u', name: 'water_u', longName: 'Eastward velocity', units: 'm/s', range: [-3, 3] },
                { id: 'water_v', name: 'water_v', longName: 'Northward velocity', units: 'm/s', range: [-3, 3] },
            ];
            panel._populateParameterDropdown();
            const sel = panel._paramSection.select;
            return Array.from(sel.options).map((o) => ({ value: o.value, text: o.textContent, disabled: o.disabled }));
        });

        const pseudo = injected.find((o) => o.value === '__currents_uv__');
        expect(pseudo).toBeDefined();
        expect(pseudo.text.toLowerCase()).toContain('currents');
        expect(pseudo.text.toLowerCase()).toContain('water_u');
        expect(pseudo.text.toLowerCase()).toContain('water_v');

        // Separator renders between the pseudo and the real entries.
        const separatorIdx = injected.findIndex((o) => o.disabled);
        const pseudoIdx = injected.findIndex((o) => o.value === '__currents_uv__');
        expect(separatorIdx).toBeGreaterThan(pseudoIdx);

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('pseudo-parameter option is absent when only u (no v) is present', async ({ prismPage: page }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const injected = await page.evaluate(() => {
            const panel = APP.erddapPanel;
            panel._parameters = [
                { id: 'water_u', name: 'water_u', longName: 'Eastward velocity', units: 'm/s' },
                { id: 'salinity', name: 'salinity', longName: 'Salinity', units: 'psu', range: [0, 42] },
            ];
            panel._populateParameterDropdown();
            const sel = panel._paramSection.select;
            return Array.from(sel.options).map((o) => o.value);
        });

        expect(injected).not.toContain('__currents_uv__');

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('selecting the pseudo-parameter resolves a synthetic descriptor with range [0, 3] m/s', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const resolved = await page.evaluate(() => {
            const panel = APP.erddapPanel;
            panel._parameters = [
                { id: 'water_u', name: 'water_u', units: 'm/s' },
                { id: 'water_v', name: 'water_v', units: 'm/s' },
            ];
            panel._populateParameterDropdown();
            panel._paramSection.select.value = '__currents_uv__';
            panel._onParameterChanged();
            return {
                id: panel._selectedParameter?.id,
                range: panel._selectedParameter?.range,
                units: panel._selectedParameter?.units,
                isPseudo: panel._selectedParameter?.isPseudo === true,
            };
        });

        expect(resolved.id).toBe('__currents_uv__');
        expect(resolved.isPseudo).toBe(true);
        expect(resolved.range).toEqual([0, 3]);
        expect(resolved.units).toBe('m/s');

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('_finalizeCurrentsStream builds a vector-field dataset with speed/direction derived from (u, v)', async ({
        prismPage: page,
    }) => {
        await page.evaluate(() => APP.erddapPanel.show());

        const result = await page.evaluate(async () => {
            const panel = APP.erddapPanel;
            // Seed required state (normally populated by the cascade).
            const { ERDDAPAdapter } = await import('./src/data/adapters/ERDDAPAdapter.js');
            panel._adapter = new ERDDAPAdapter();
            panel._selectedServer = 'http://test.example/erddap';
            panel._selectedDataset = { id: 'TEST_CURRENTS', title: 'Test Currents DS' };
            panel._currentsPair = {
                u: { id: 'water_u', name: 'water_u', units: 'm/s' },
                v: { id: 'water_v', name: 'water_v', units: 'm/s' },
            };
            panel._selectedParameter = panel._buildCurrentsPseudoParam();
            panel._extentValues = {
                lat: { min: 34.0, max: 36.0 },
                lon: { min: 32.0, max: 36.0 },
            };
            panel._extents = { lat: { min: 30, max: 45 }, lon: { min: 20, max: 40 } };
            panel._strides = { lat: 1, lon: 1, depth: 1 };

            // Build two synthetic frames over a 3×3 grid. Frame 0: pure
            // eastward current (u=0.5, v=0.0) → speed 0.5, direction 90°.
            // Frame 1: pure northward (u=0.0, v=0.5) → speed 0.5, dir 0°.
            const nLat = 3,
                nLon = 3;
            const mkFrame = (ms, uBase, vBase) => {
                const u = new Float32Array(nLat * nLon);
                const v = new Float32Array(nLat * nLon);
                for (let i = 0; i < nLat * nLon; i++) {
                    u[i] = uBase;
                    v[i] = vBase;
                }
                return {
                    u,
                    v,
                    lats: [34.0, 35.0, 36.0], // ascending
                    lons: [32.0, 34.0, 36.0],
                    nLat,
                    nLon,
                    timeMs: ms,
                    timeISO: new Date(ms).toISOString(),
                };
            };
            const t0 = Date.UTC(2012, 0, 1);
            const frames = [mkFrame(t0, 0.5, 0.0), mkFrame(t0 + 3600_000, 0.0, 0.5)];

            const { currentsFromFrames } = await import('./src/data/loaders/RemoteCurrentsLoader.js');
            panel._finalizeCurrentsStream(currentsFromFrames(frames, { latAscending: true }), null);

            const newDataset = APP.projectManager
                .getAllDatasets()
                .find(
                    (d) =>
                        d.dataSource?.type === 'erddap-stream-currents' && d.dataSource?.datasetId === 'TEST_CURRENTS'
                );
            // The dataset's layer draws its one grid
            const vectorField = APP.layers.get(newDataset.id);
            await vectorField.ready;
            APP.viewportManager.setViewportFromGeo(20, 50, 25, 45); // the grid in view (hover reads in-frame cells)
            vectorField.setViewport(APP.viewportManager.getSubRectDims());
            const newLayer = vectorField.renderer.layers[0];

            // Sample a middle cell from each step via the layer's getArrowData.
            // vPerArrow = 12 per cell; cell (1,1) starts at vertex index 4*12.
            const midCellVertex = (1 * nLon + 1) * newLayer.vPerArrow;
            newLayer.setStep(0);
            const step0 = newLayer.getArrowData(midCellVertex);
            newLayer.setStep(1);
            const step1 = newLayer.getArrowData(midCellVertex);

            return {
                layersAdded: vectorField.renderer.layers.length,
                // Its own datasets only: the boot keeps adding others meanwhile
                datasetsAdded: APP.projectManager
                    .getAllDatasets()
                    .filter((d) => d.dataSource?.datasetId === 'TEST_CURRENTS').length,
                lastLayerVisible: newLayer?.mesh.visible,
                layerSteps: newLayer?.steps,
                datasetName: newDataset?.name,
                datasetGroup: newDataset?.dataMetadata?.group,
                datasetSpec: newDataset?.dataSpec,
                timeRangeMin: newDataset?.s111Metadata?.timeRange?.min,
                timeRangeMax: newDataset?.s111Metadata?.timeRange?.max,
                step0Speed: step0?.speed,
                step0Dir: step0?.direction,
                step1Speed: step1?.speed,
                step1Dir: step1?.direction,
            };
        });

        expect(result.layersAdded).toBe(1);
        expect(result.datasetsAdded).toBe(1);
        expect(result.lastLayerVisible).toBe(true);
        expect(result.layerSteps).toBe(2);
        expect(result.datasetName).toContain('Currents');
        expect(result.datasetGroup).toBe('Remote Streams');
        expect(result.datasetSpec).toBe('vector-field');
        expect(result.timeRangeMax).toBeGreaterThan(result.timeRangeMin);

        // Speed = sqrt(u² + v²) = 0.5 for each step (u=0.5,v=0 and u=0,v=0.5)
        expect(Math.abs(result.step0Speed - 0.5)).toBeLessThan(1e-5);
        expect(Math.abs(result.step1Speed - 0.5)).toBeLessThan(1e-5);
        // Direction: step 0 pure eastward → 90° (flow-to). Step 1 pure
        // northward → 0°. atan2(u, v) with u=0.5,v=0 = π/2 → 90°.
        expect(Math.abs(result.step0Dir - 90)).toBeLessThan(0.5);
        expect(result.step1Dir).toBeLessThan(0.5); // ~0 degrees

        await page.evaluate(() => APP.erddapPanel.hide());
    });

    test('ERDDAPStreamLoader.buildCurrentsSurfaceUrl emits one bracket list per variable', async ({
        prismPage: page,
    }) => {
        const url = await page.evaluate(async () => {
            const mod = await import('./src/data/loaders/ERDDAPStreamLoader.js');
            const loader = new mod.ERDDAPStreamLoader();
            return loader.buildCurrentsSurfaceUrl({
                serverUrl: 'https://erddap.example.org',
                datasetId: 'FOO_agg',
                variables: ['water_u', 'water_v'],
                timeISO: '2012-01-01T00:00:00Z',
                surfaceDepth: 0.0,
                latMin: 34,
                latMax: 36,
                lonMin: 32,
                lonMax: 36,
                latStride: 4,
                lonStride: 4,
                latAscending: true,
                lonAscending: true,
            });
        });

        // One water_u bracket list + one water_v bracket list, comma-separated.
        // Brackets get percent-encoded so we look for %5B... occurrences.
        const uOccurrences = (url.match(/water_u%5B/g) || []).length;
        const vOccurrences = (url.match(/water_v%5B/g) || []).length;
        expect(uOccurrences).toBe(1);
        expect(vOccurrences).toBe(1);
        expect(url).toContain(',water_v');
        // Depth bracket pinned to both endpoints at 0 (surface).
        expect(url).toContain('(0):1:(0)');
    });

    test('currents start at the top level; another parameter gets the whole column back', async ({
        prismPage: page,
    }) => {
        const depths = await page.evaluate(async () => {
            const { OPeNDAPAdapter } = await import('./src/data/adapters/OPeNDAPAdapter.js');
            const panel = APP.remoteDataPanel;
            // A HYCOM-like dataset: 0..5000 m, the whole column offered first
            Object.assign(panel, {
                _adapter: new OPeNDAPAdapter(),
                _selectedServer: 'https://dap.test/uv3z',
                _selectedDataset: { id: 'https://dap.test/uv3z', title: 'uv3z' },
                _parameters: [
                    { id: 'water_u', name: 'water_u', units: 'm/s', range: [-3, 3] },
                    { id: 'water_v', name: 'water_v', units: 'm/s', range: [-3, 3] },
                    { id: 'water_temp', name: 'water_temp', units: 'degC', range: [-2, 34] },
                ],
                _extents: { lat: { min: -80, max: 90 }, lon: { min: -180, max: 180 }, depth: { min: 0, max: 5000 } },
                _extentValues: { lat: { min: 36, max: 40 }, lon: { min: 15, max: 20 }, depth: { min: 0, max: 5000 } },
                _canonicalInfo: null,
            });
            panel._populateParameterDropdown();
            const pick = (id) => {
                panel._paramSection.select.value = id;
                panel._onParameterChanged();
                return { ...panel._extentValues.depth };
            };
            return { currents: pick('__currents_uv__'), temperature: pick('water_temp') };
        });
        expect(depths).toEqual({ currents: { min: 0, max: 0 }, temperature: { min: 0, max: 5000 } });
    });
});
