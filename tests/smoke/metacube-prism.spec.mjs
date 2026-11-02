/**
 * MetaCube inside prism-app (plugins/metacube/plugin.js): MetaCube > Examples >
 * Legionella opens it on first use, its MetaDAG window docked right of the
 * map (the map keeps half the width), the dataset listed in the Outliner and
 * selected, its Sort, Boolean operations and Venn / Multi-sample folders in
 * Visualization Controls under its type's (its group row's too; none in the
 * Data Analysis panel), PRISM's look as it was. Logo >
 * Plugin Manager… unloads it in use (what it follows through its scope comes
 * off); its next use brings it back. Boolean on turns the Venn off, its
 * choices kept: on again, its petals come back in their colours (one picked
 * beside its sample recolours its petal); another example opened turns it
 * off, its rows greyed. The Venn's flower (its default layout, every reaction
 * shown at first): a rounded petal per strain, every reaction inside exactly
 * its strains' petals, a filter moving nothing; Nested, the in ≥ k boxes and
 * their Levels; off, nothing of it left. Tracked data only, off the network
 * (NCBI, which its samples' sampling sites come from, stood in).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

/** prism-app booted, off the network: its console errors */
async function boot(page) {
    // The mega-graph's KEGG categories go through the CORS proxy
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    await standInNcbi(page);
    await standInOrganismSources(page);
    const errors = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () =>
            !!window.APP?.menuBar &&
            !!window.APP?.controlFactory &&
            !!document.querySelector('#outliner-panel .fancytree-title'),
        null,
        { timeout: 90000 }
    );
    return errors;
}

/** MetaCube > Examples > Legionella, until its dataset is selected */
async function openLegionella(page) {
    await page.evaluate(() => {
        const item = [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')].find(
            (el) => el.firstChild?.textContent === 'Legionella — 5-Strain Venn Analysis'
        );
        item.click();
    });
    await page.waitForFunction(
        () => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome' && !!window.APP.metadagPanel,
        null,
        { timeout: 60000 }
    );
}

/** What MetaCube follows in PRISM through its scope: its Outliner and dataset listeners, its windows' frame loop */
const following = (page) =>
    page.evaluate(async () => {
        const { RenderPanelManager } = await import('./plugins/metacube/mc-render-panel.js');
        const events = window.APP.eventBus.events;
        return {
            outliner: (events['metadag:node:selected'] ?? []).length,
            added: (events['project:dataset:added'] ?? []).length,
            loop: RenderPanelManager._running,
        };
    });

/** The MetaDAG window's place, and the map's width */
const placement = (page) =>
    page.evaluate(() => {
        const dock = window.APP.dockManager;
        const panel = window.APP.metadagPanel;
        return {
            shown: panel.panelElement.style.display !== 'none',
            edge: dock.getDockedEdge(panel),
            width: panel.dockWidth,
            map: dock.container.getBoundingClientRect().width,
        };
    });

test('MetaCube > Examples > Legionella opens MetaCube beside the map', async ({ page }) => {
    const errors = await boot(page);
    // The hosts MetaCube's opening reaches (PRISM's boot is not its business)
    const hosts = new Set();
    let opening = false;
    page.on('request', (r) => opening && hosts.add(new URL(r.url()).hostname));

    const look = () =>
        page.evaluate(() => {
            const style = (el, props) => props.map((p) => getComputedStyle(el)[p]);
            return {
                body: style(document.body, ['backgroundColor', 'color', 'fontFamily', 'fontSize', 'overflow']),
                menu: style(document.querySelector('.prism-menu-trigger'), ['textTransform', 'fontFamily']),
                outliner: style(document.querySelector('#outliner-panel .fancytree-title'), ['fontFamily', 'color']),
                eyes: document.querySelectorAll('#outliner-panel .fancytree-custom-buttons').length,
            };
        });
    const before = await look();
    const map = await page.evaluate(() => window.APP.dockManager.container.getBoundingClientRect().width);

    opening = true;
    await openLegionella(page);

    const opened = await page.evaluate(() => {
        const panel = window.APP.metadagPanel;
        const ds = window.APP.projectManager.getActiveDataset();
        const leaves = [...window.APP.controlPanel.element.querySelectorAll('*')].filter((e) => !e.children.length);
        return {
            inRoot: !!panel.panelElement.closest('#metacube-root.metacube'),
            listed: document.querySelector('#outliner-panel').textContent.includes(ds.name),
            sort: leaves.filter((e) => e.textContent.trim() === 'Sort').length,
            // Boolean operations and Venn: Visualization Controls' own folders and dropdowns
            folders: [...document.querySelectorAll('#settingsGUI .prism-folder-title')].map((e) => e.textContent),
            dropdowns: [...document.querySelectorAll('#settingsGUI select')].every((s) =>
                s.classList.contains('prism-dropdown')
            ),
            // PRISM's folders, then the operations section; Sort open
            zone: [...window.APP.controlPanel.datasetContentElement.querySelectorAll('.prism-folder-title')].map(
                (e) => e.textContent
            ),
            sortOpen: window.APP.controlPanel.getFolder('Sort').isOpen,
            // No Sort copy in the Data Analysis panel (its 'Threshold' folder)
            threshold: !!window.APP.dataAnalysisPanel._thresholdFolder,
        };
    });
    const placed = await placement(page);
    expect(placed.edge).toBe('right');
    expect(Math.abs(placed.width - map / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(placed.map - map / 2)).toBeLessThanOrEqual(1);
    expect(opened).toEqual({
        inRoot: true,
        listed: true,
        sort: 1,
        folders: ['Boolean operations', 'Venn / Multi-sample'],
        dropdowns: true,
        zone: ['Rendering', 'Layout', 'Sort', 'Boolean operations', 'Venn / Multi-sample'],
        sortOpen: true,
        threshold: false,
    });
    expect(await look()).toEqual(before);

    // Its one-dataset "Metacube" group row shows the same Sort folder and operations
    const group = await page.evaluate(() => {
        window.APP.outlinerPanel.fancytree.getNodeByKey('_group_Metacube').setActive();
        const panel = window.APP.controlPanel.element;
        const leaves = [...panel.querySelectorAll('*')].filter((e) => !e.children.length);
        return {
            group: window.APP.projectManager.activeGroupId,
            sort: leaves.filter((e) => e.textContent.trim() === 'Sort').length,
            operations: !!panel.querySelector('#settingsGUI'),
        };
    });
    expect(group).toEqual({ group: 'Metacube', sort: 1, operations: true });
    // NCBI, OBIS and GBIF asked (stood in) for the records of Legionella's species
    const allowed = ['localhost', '127.0.0.1', 'eutils.ncbi.nlm.nih.gov', 'api.obis.org', 'api.gbif.org'];
    expect([...hosts].filter((h) => !allowed.includes(h))).toEqual([]);
    expect(filterKnownErrors(errors)).toEqual([]);
});

test('logo > Plugin Manager… unloads MetaCube in use, asked first; its next use brings it back', async ({ page }) => {
    test.setTimeout(120000);
    const errors = await boot(page);
    const map = await page.evaluate(() => window.APP.dockManager.container.getBoundingClientRect().width);
    await openLegionella(page);
    const on = await following(page);
    expect(on).toMatchObject({ outliner: 1, loop: true });

    // Unticked: its dataset named first, then it, its window, its operations and its menu go
    await page.evaluate(() =>
        document.querySelector('.prism-menu-dropdown-item[data-action="plugin-manager"]').click()
    );
    const box = page.locator('.prism-plugin-row[data-plugin="metacube"] input');
    await box.uncheck();
    const ask = page.locator('.prism-dialog-content', { hasText: 'Unload MetaCube' });
    await expect(ask).toContainText('Legionella pneumophila');
    await ask.locator('.prism-dialog-btn', { hasText: 'Unload' }).click();
    await expect(box).toBeEnabled();
    const unloaded = await page.evaluate(() => ({
        menu: !!document.querySelector('[data-menu-id="metacube"]'),
        datasets: window.APP.projectManager.getAllDatasets().filter((d) => d.dataSpec === 'metagenome').length,
        operations: !!window.APP.controlPanel.element.querySelector('#settingsGUI'),
        off: JSON.parse(localStorage.getItem('prism.plugins.off')),
    }));
    expect(unloaded).toEqual({ menu: false, datasets: 0, operations: false, off: ['metacube'] });
    // What it followed through its scope comes off
    expect(await following(page)).toEqual({ outliner: 0, added: on.added - 1, loop: false });
    const gone = await placement(page);
    expect(gone.shown).toBe(false);
    expect(Math.abs(gone.map - map)).toBeLessThanOrEqual(1);

    // Ticked again: its menu back; its next use shows its window beside the map again
    await box.check();
    await expect(page.locator('[data-menu-id="metacube"]')).toHaveCount(1);
    await page.locator('.prism-dialog-btn', { hasText: 'Close' }).click();
    await openLegionella(page);
    // ...and comes back once, through its new scope
    expect(await following(page)).toEqual(on);
    const back = await placement(page);
    expect(back).toMatchObject({ shown: true, edge: 'right' });
    expect(Math.abs(back.width - map / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.map - map / 2)).toBeLessThanOrEqual(1);
    expect(filterKnownErrors(errors)).toEqual([]);
});

/** A switch of MetaCube's Boolean operations or Venn / Multi-sample folder, clicked */
function flip(page, label) {
    return page.evaluate((text) => {
        [...document.querySelectorAll('#settingsGUI .prism-control-row')]
            .find((r) => r.querySelector('.prism-control-label')?.textContent === text)
            .querySelector('.prism-toggle')
            .click();
    }, label);
}

/**
 * MetaCube's Boolean and Venn, on or off: the Venn's choices, its volumes' colours (how many of
 * each), its colour pickers shown (the flower: beside the samples, a petal each; nested: Levels)
 */
const operations = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const venn = MC.ui.venn;
        const boxes = {};
        for (const m of venn._boundingVolumes) {
            const c = `#${m.material.color.getHexString()}`;
            boxes[c] = (boxes[c] || 0) + 1;
        }
        return {
            boolean: MC.ui.booleans.booleans,
            venn: venn.enabled,
            samples: venn.selectedSamples.length,
            mode: venn.mode,
            k: venn.k,
            boxes,
            colors: [
                ...[...document.querySelectorAll('#venn-sample-checkboxes .venn-petal-color')]
                    .filter((p) => p.style.display !== 'none')
                    .map((p) => p.value),
                ...[...document.querySelectorAll('#venn-level-colors .prism-control-row')].map(
                    (r) => `${r.querySelector('.prism-control-label').textContent} ${r.querySelector('input').value}`
                ),
            ],
        };
    });

/** Venn / Multi-sample's Layout: 'flower' or 'nested' */
function chooseLayout(page, layout) {
    return page.evaluate((value) => {
        const select = [...document.querySelectorAll('#settingsGUI .prism-control-row')]
            .find((r) => r.querySelector('.prism-control-label')?.textContent === 'Layout')
            .querySelector('select');
        select.value = value;
        select.dispatchEvent(new Event('change'));
    }, layout);
}

test('Boolean on turns the Venn off, its choices kept: on again, its petals come back in their colours; another example greys its rows', async ({
    page,
}) => {
    const errors = await boot(page);
    await openLegionella(page);
    // Venn / Multi-sample: the flower's petals, a colour each beside its sample's switch
    const colors = ['#ff4444', '#ff8844', '#ffcc44', '#44cc88', '#4488ff'];
    expect((await operations(page)).colors).toEqual(colors);

    // Venn on (its flower: every reaction shown at first), shared by at least 3: a petal per strain, in its colour
    await flip(page, 'Venn analysis');
    await expect.poll(async () => {
        const { mode, k } = await operations(page);
        return { mode, k };
    }).toEqual({ mode: 'atLeastK', k: 1 });
    await page.evaluate(() => {
        const mode = [...document.querySelectorAll('#settingsGUI .prism-control-row')]
            .find((r) => r.querySelector('.prism-control-label')?.textContent === 'Mode')
            .querySelector('select');
        mode.value = 'atLeastK';
        mode.dispatchEvent(new Event('change'));
        const k = document.querySelector('#venn-k-row input');
        k.value = '3';
        k.dispatchEvent(new Event('input'));
    });
    const on = {
        boolean: false,
        venn: true,
        samples: 5,
        mode: 'atLeastK',
        k: 3,
        boxes: Object.fromEntries(colors.map((c) => [c, 1])),
        colors,
    };
    await expect.poll(() => operations(page)).toEqual(on);

    // Boolean on: the Venn off, its petals gone, its samples, mode and k kept
    await flip(page, 'Boolean');
    await expect.poll(() => operations(page)).toEqual({ ...on, boolean: true, venn: false, boxes: {} });
    // Venn on again: Boolean off, its petals back (none came back before)
    await flip(page, 'Venn analysis');
    await expect.poll(() => operations(page)).toEqual(on);

    // Alcoy's petal coloured through its picker: at once, and after Boolean on and off
    await page.locator('#venn-sample-checkboxes .venn-petal-color').first().fill('#00ff66');
    const greenColors = ['#00ff66', ...colors.slice(1)];
    const green = { ...on, boxes: Object.fromEntries(greenColors.map((c) => [c, 1])), colors: greenColors };
    await expect.poll(() => operations(page)).toEqual(green);
    await flip(page, 'Boolean');
    await expect.poll(() => operations(page)).toEqual({ ...green, boolean: true, venn: false, boxes: {} });
    await flip(page, 'Venn analysis');
    await expect.poll(() => operations(page)).toEqual(green);

    // Another example opened while the Venn is on: its switch off, its rows greyed (they stayed bright)
    await page.evaluate(() => {
        [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')]
            .find((el) => el.firstChild?.textContent === 'Prochlorococcus — 5 Ecotypes Venn')
            .click();
    });
    await expect
        .poll(() =>
            page.evaluate(async () => {
                const { MC } = await import('./plugins/metacube/MGS.2.state.js');
                const mode = [...document.querySelectorAll('#settingsGUI .prism-control-row')]
                    .find((r) => r.querySelector('.prism-control-label')?.textContent === 'Mode')
                    ?.querySelector('select');
                return {
                    project: MC.data.currentProject?.title,
                    venn: MC.ui.venn.enabled,
                    samples: document.querySelector('#venn-sample-checkboxes')?.style.opacity,
                    levels: document.querySelector('#venn-level-colors')?.style.opacity,
                    mode: mode?.disabled,
                };
            })
        )
        .toEqual({ project: 'Prochlorococcus marinus', venn: false, samples: '0.4', levels: '0.4', mode: true });
    expect(filterKnownErrors(errors)).toEqual([]);
});

/**
 * The Venn's flower: its petals (a sample each), the reactions inside exactly their samples' petals
 * (and those not), the petals' volumes and names, the reactions placed, the cubes moved
 */
const flower = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const venn = MC.ui.venn;
        const petals = venn._flowerPetals || [];
        const mem = venn._membership;
        const order = [...(mem?.sampleNames.keys() || [])];
        const maskAt = (x, z) =>
            petals.reduce((m, p, i) => {
                const dx = x - p.cx;
                const dz = z - p.cz;
                const u = (dx * p.cos + dz * p.sin) / p.a;
                const w = (dz * p.cos - dx * p.sin) / p.bw;
                return u ** 4 + w ** 4 <= 1 ? m | (1 << i) : m;
            }, 0);
        // Every reaction inside exactly its samples' petals; each group one cluster (cells, 4-neighbours)
        let exact = 0;
        let wrong = 0;
        let splitGroups = 0;
        const pieces = (cells) => {
            const left = new Set(cells);
            let n = 0;
            while (left.size) {
                n++;
                const stack = [left.values().next().value];
                left.delete(stack[0]);
                while (stack.length) {
                    const [x, z] = stack.pop().split(',').map(Number);
                    for (const k of [`${x + 1},${z}`, `${x - 1},${z}`, `${x},${z + 1}`, `${x},${z - 1}`]) {
                        if (left.delete(k)) stack.push(k);
                    }
                }
            }
            return n;
        };
        for (const e of petals.length ? mem.nonEmptySignatures : []) {
            const want = e.samples.reduce((m, s) => m | (1 << order.indexOf(s)), 0);
            const cells = [];
            for (const rx of e.reactions) {
                const [rawX, rawZ] = venn._derivedXZ.get(rx);
                const x = (rawX - venn._vennCenter.rawX) / venn._vennPitch;
                const z = ((rawZ - venn._vennCenter.rawZ) * (MC.data.autoScaleZ || 1)) / venn._vennPitch;
                if (maskAt(x, z) === want) exact++;
                else wrong++;
                cells.push(`${Math.round(x)},${Math.round(z)}`);
            }
            if (pieces(cells) > 1) splitGroups++;
        }
        // The petals' regions (a raster of them, specks under 0.01% aside): each combination one piece
        const regions = new Map();
        if (petals.length) {
            const RES = 300;
            const reach = Math.max(...petals.map((p) => Math.hypot(p.cx, p.cz) + p.a)) * 1.02;
            const grid = new Int32Array(RES * RES);
            for (let i = 0; i < grid.length; i++) {
                grid[i] = maskAt(-reach + (2 * reach * ((i % RES) + 0.5)) / RES, -reach + (2 * reach * (((i / RES) | 0) + 0.5)) / RES);
            }
            const seen = new Uint8Array(grid.length);
            for (let i = 0; i < grid.length; i++) {
                if (!grid[i] || seen[i]) continue;
                let size = 0;
                const stack = [i];
                seen[i] = 1;
                while (stack.length) {
                    const q = stack.pop();
                    size++;
                    const x = q % RES;
                    const y = (q / RES) | 0;
                    for (const n of [x + 1 < RES ? q + 1 : -1, x > 0 ? q - 1 : -1, y + 1 < RES ? q + RES : -1, y > 0 ? q - RES : -1]) {
                        if (n >= 0 && !seen[n] && grid[n] === grid[i]) {
                            seen[n] = 1;
                            stack.push(n);
                        }
                    }
                }
                if (size >= RES * RES * 0.0001) regions.set(grid[i], (regions.get(grid[i]) || 0) + 1);
            }
        }
        let moved = 0;
        MC.scene.allReactionsInstancesMeshes?.traverse((o) => {
            if (o.isInstancedMesh && o.userData.vennPositions) moved++;
        });
        return {
            layout: venn.layout,
            petals: petals.length,
            shells: venn._boundingVolumes.length,
            exact,
            wrong,
            splitGroups,
            regions: regions.size,
            splitRegions: [...regions.values()].filter((n) => n > 1).length,
            names: (venn._petalLabels || []).map((l) => l.element.textContent).sort(),
            placed: venn._derivedXZ?.size ?? 0,
            moved: moved > 0,
        };
    });

test("the Venn's flower: a rounded petal per strain, each combination one region, every reaction inside exactly its strains' petals; Nested, the in ≥ k boxes", async ({
    page,
}) => {
    const errors = await boot(page);
    await openLegionella(page);
    await flip(page, 'Venn analysis');
    const names = ['Alcoy', 'Corby', 'Lens', 'Paris', 'Philadelphia'];
    // All 31 combinations each one region; Legionella's 11 groups each one cluster, inside exactly their strains' petals
    const flowered = {
        layout: 'flower', petals: 5, shells: 5, exact: 935, wrong: 0, splitGroups: 0, regions: 31, splitRegions: 0,
        names, placed: 935, moved: true,
    };
    await expect.poll(() => flower(page)).toEqual(flowered);

    // A filter (shared by at least 3) moves nothing
    const at = () =>
        page.evaluate(async () => {
            const { MC } = await import('./plugins/metacube/MGS.2.state.js');
            return [...MC.ui.venn._derivedXZ.entries()].map(([rx, [x, z]]) => `${rx} ${x.toFixed(4)} ${z.toFixed(4)}`).sort().join(';');
        });
    const before = await at();
    await page.evaluate(() => {
        const k = document.querySelector('#venn-k-row input');
        k.value = '3';
        k.dispatchEvent(new Event('input'));
    });
    await expect.poll(async () => (await operations(page)).k).toBe(3);
    expect(await at()).toBe(before);

    // Nested: the in ≥ k boxes, rounded, no petals or names; its Levels in place of the petals' colours
    await chooseLayout(page, 'nested');
    await expect.poll(() => flower(page)).toMatchObject({ layout: 'nested', petals: 0, shells: 5, names: [], placed: 935 });
    expect((await operations(page)).colors).toEqual([
        'in all 5 #ff4444',
        'in ≥ 4 #ff8844',
        'in ≥ 3 #ffcc44',
        'in ≥ 2 #44cc88',
        'in ≥ 1 #4488ff',
    ]);

    // The flower again, then the Venn off: the normal layout, nothing of the flower left
    await chooseLayout(page, 'flower');
    await expect.poll(() => flower(page)).toEqual(flowered);
    await flip(page, 'Venn analysis');
    await expect
        .poll(() => flower(page))
        .toEqual({
            layout: 'flower', petals: 0, shells: 0, exact: 0, wrong: 0, splitGroups: 0, regions: 0, splitRegions: 0,
            names: [], placed: 0, moved: false,
        });
    const labels = await page.evaluate(() => document.querySelectorAll('.mc-venn-petal').length);
    expect(labels).toBe(0);
    expect(filterKnownErrors(errors)).toEqual([]);
});
