/**
 * The hover in the app (src/app/Hover.js, step 5 piece 4b): the pointer over
 * the selected DEM reads its surface point — the status bar's position and
 * depth, the cursor label, the disc on the surface, its Raw Data row — and
 * leaving the view clears them; on the globe (Kaveh 2026-11-14) the point
 * under the pointer on the raised sphere, its longitude and latitude, the disc
 * there; the orbit starts as Data Centre (Kaveh 2026-11-28; Auto-Center
 * before) with the hover's pivot (Kaveh 2026-11-15) and an Orbit Mode change
 * gives the new orbit the same (the DEM plane among its targets).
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

test('on the globe the pointer over the selected DEM reads the point under it: its longitude and latitude, the disc on the raised sphere there', async ({
    page,
}) => {
    await page.evaluate(() => APP.setProjection('spherical'));
    // The globe drawn: its quadtree shown (the default from its phase 4, Kaveh 2026-11-21), its patch committed (the
    // plane's engine over its box), else the whole sphere's texture
    await page.waitForFunction(
        () => {
            const dem = APP.terrainDem();
            if (dem._quadtree) return dem.globeShown() && !!dem._globeQuadtree?.stats.middle;
            if (dem._patch) return !!dem._patchView && dem._renderedZoom === dem.zoom && dem.planeMesh.visible;
            return !!dem._globeDisplacementTexture && !dem._loadingGlobe;
        },
        null,
        {
            timeout: 60000,
        }
    );
    // Facing 20°E 30°N; the pointer where 20°E 30°N is drawn (the sphere raised by the relief there)
    const target = await page.evaluate(async () => {
        const THREE = await import('three');
        const { lonLatToSphere } = await import('./src/utils/CoordinateTransforms.js');
        const { globeRelief } = await import('./src/app/Hover.js');
        const dem = APP.terrainDem();
        const layer = [...APP.layers.values()].find((l) => l.renderer === dem);
        const at = (lon, lat, d) => {
            const [x, y, z] = lonLatToSphere(lon, lat, d);
            return new THREE.Vector3(x, y, z);
        };
        // The camera the globe is drawn with there, facing its centre: the user's camera placed through the globe's
        // turn and growth (GlobeCamera.js)
        const cam = APP.userCamera;
        cam.position.copy(APP.globeCamera.toUser(at(20, 30, 3)));
        APP.controls.target.copy(APP.globeCamera.toUser(new THREE.Vector3()));
        cam.up.set(0, 1, 0).applyQuaternion(APP.viewportManager.globe.rotation());
        cam.lookAt(APP.controls.target);
        APP.controls.update();
        APP.controls.syncFromCamera?.();
        APP.syncCamera();
        const relief = globeRelief(dem);
        const e = Math.min(relief.maxZ, Math.max(relief.minZ, layer.elevationAt(20, 30)));
        const p = at(20, 30, relief.radius + e * (e >= 0 ? relief.up : relief.down)).project(APP.camera);
        const rect = APP.renderer.domElement.getBoundingClientRect();
        return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
    });
    // The quadtree's tiles for this pose in: a level arriving between the hover and its check would move the surface
    await page.waitForFunction(
        () => {
            const dem = APP.terrainDem();
            const q = dem._quadtree ? dem._globeQuadtree : null;
            if (!q) return true;
            const c = q.coverage();
            return c.inFlight === 0 && c.queued === 0 && !q._pagesDirty && !q._commitTimer;
        },
        null,
        { timeout: 60000 }
    );
    await expect
        .poll(
            async () => {
                await page.mouse.move(target.x + 1, target.y);
                await page.mouse.move(target.x, target.y);
                return (await readings(page)).label;
            },
            { timeout: 60000 }
        )
        .not.toBe(null);
    const r = await page.evaluate(
        async ({ x, y }) => {
            const THREE = await import('three');
            const { globeRelief } = await import('./src/app/Hover.js');
            const dem = APP.terrainDem();
            const layer = [...APP.layers.values()].find((l) => l.renderer === dem);
            const label = [...document.querySelectorAll('body > div')].find((d) =>
                /^Lat -?[\d.]+°Lon /.test(d.textContent)
            );
            const [, lat, lon] = label.textContent.match(/^Lat (-?[\d.]+)°Lon (-?[\d.]+)°/).map(Number);
            const disc = APP.scene.children.find(
                (o) => o.isMesh && o.geometry?.type === 'CircleGeometry' && o.renderOrder === 9999
            );
            const p = disc.position;
            const discLon = (Math.atan2(p.x, p.z) * 180) / Math.PI;
            const discLat = (Math.asin(p.y / p.length()) * 180) / Math.PI;
            const relief = globeRelief(dem);
            const e = Math.min(relief.maxZ, Math.max(relief.minZ, layer.elevationAt(discLon, discLat)));
            const q = p.clone().project(APP.camera);
            const rect = APP.renderer.domElement.getBoundingClientRect();
            const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(disc.quaternion).dot(p.clone().normalize());
            return {
                lat,
                lon,
                status: [
                    parseFloat(document.getElementById('status-lat').textContent),
                    parseFloat(document.getElementById('status-lon').textContent),
                ],
                labelIsDisc: Math.abs(lat - discLat) < 1e-3 && Math.abs(lon - discLon) < 1e-3,
                // Under the pointer, on the raised sphere, facing out
                pixelsOff: Math.hypot(
                    rect.left + ((q.x + 1) / 2) * rect.width - x,
                    rect.top + ((1 - q.y) / 2) * rect.height - y
                ),
                offSurface: Math.abs(p.length() - (relief.radius + e * (e >= 0 ? relief.up : relief.down))),
                facing,
            };
        },
        { x: Math.round(target.x), y: Math.round(target.y) }
    );
    // The place drawn under the pointer (a pixel is about a tenth of a degree here)
    expect(Math.abs(r.lat - 30)).toBeLessThan(0.3);
    expect(Math.abs(r.lon - 20)).toBeLessThan(0.3);
    // The status bar says the same, to two decimals
    expect(Math.abs(r.status[0] - r.lat)).toBeLessThan(0.006);
    expect(Math.abs(r.status[1] - r.lon)).toBeLessThan(0.006);
    expect(r.labelIsDisc).toBe(true);
    expect(r.pixelsOff).toBeLessThan(1.5);
    expect(r.offSurface).toBeLessThan(1e-4);
    expect(r.facing).toBeGreaterThan(0.5);
});

test("the orbit starts as Data Centre with the hover's pivot; an Orbit Mode change gives the new orbit the same", async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const select = APP.controlPanel.controls.get('Orbit Mode').element;
        const read = () => {
            const orbit = APP.controls;
            const targets = orbit.getRaycastTargets?.() ?? [];
            return {
                focus: orbit.focusMode,
                groundPlane: orbit.pivotOnGroundPlane,
                // The DEM's plane mesh while the plane's window draws it; none under the plane's Quadtree (the
                // default from 2026-11-22: its nodes have no mesh to pick, the floor stands for its sea level)
                dem: targets.includes(APP.terrainDem().planeMesh) === !APP.terrainDem()._quadtree,
                floor: !APP._gridFloor || targets.includes(APP._gridFloor),
                // No volume in this boot: no voxel to pivot on, the orbit target kept
                pivot: orbit.findPivot(APP.camera, new THREE.Vector2(0, 0)),
                converging: orbit._convActive,
            };
        };
        const start = { mode: select.value, ...read() };
        // Through the stock orbit and back: a new Prism orbit
        for (const mode of ['Standard', 'Auto-Center']) {
            select.value = mode;
            select.dispatchEvent(new Event('change'));
        }
        return { start, swapped: read() };
    });
    const auto = { focus: 'auto-center', groundPlane: true, dem: true, floor: true, pivot: null, converging: false };
    // Data Centre from the start (Kaveh 2026-11-28, "Every page"): the same Prism orbit, its own focus
    expect(r.start).toEqual({ mode: 'Data Centre', ...auto, focus: 'data-centre' });
    expect(r.swapped).toEqual(auto);
});
