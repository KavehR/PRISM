/**
 * MetaCube's hover and PRISM's Raw Data table (Kaveh 2026-11-08): a reaction
 * under the mouse in the MetaCube view lights its row (its sample, pathway
 * and reaction) and scrolls to it; Auto-scroll unchecked, the table stays; a
 * MetaSON reaction node goes to that reaction's first row. Off the network.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

test.setTimeout(180000);

/** prism-app with MetaCube's Legionella example open, the Raw Data table showing it, off the MetaCube view */
async function openLegionella(page) {
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    await standInNcbi(page);
    await standInOrganismSources(page);
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () =>
            !!window.APP?.menuBar &&
            !!window.APP?.controlFactory &&
            !!document.querySelector('#outliner-panel .fancytree-title'),
        null,
        { timeout: 90000 }
    );
    await page.evaluate(() => {
        const items = [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')];
        items.find((el) => el.firstChild?.textContent === 'Legionella — 5-Strain Venn Analysis').click();
    });
    await page.waitForFunction(() => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome', null, {
        timeout: 60000,
    });
    await page.evaluate(() => {
        const panel = window.APP.rawDataPanel;
        panel.show();
        Object.assign(panel.panelElement.style, { left: '0px', top: '40px', width: '300px', height: '300px' });
    });
    await page.waitForFunction(() => window.APP.rawDataPanel._rows.length > 0, null, { timeout: 60000 });
}

/** Screen points of reaction cubes in the MetaCube view, spread over them */
const cubeSpots = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const THREE = await import('three');
        const panel = MC.scene.metadagPanel ?? window.APP.metadagPanel;
        const rect = panel.canvas.getBoundingClientRect();
        const spots = [];
        const matrix = new THREE.Matrix4();
        const point = new THREE.Vector3();
        MC.scene.allReactionsInstancesMeshes.traverse((mesh) => {
            if (!mesh.isInstancedMesh) return;
            const step = Math.max(1, Math.floor(mesh.count / 40));
            for (let i = 0; i < mesh.count; i += step) {
                mesh.getMatrixAt(i, matrix);
                matrix.premultiply(mesh.matrixWorld);
                point.setFromMatrixPosition(matrix).project(panel.camera);
                const x = rect.left + ((point.x + 1) / 2) * rect.width;
                const y = rect.top + ((1 - point.y) / 2) * rect.height;
                if (x > rect.left + 5 && x < rect.right - 5 && y > rect.top + 5 && y < rect.bottom - 5)
                    spots.push({ x, y });
            }
        });
        return { spots, empty: { x: rect.left + 8, y: rect.bottom - 8 } };
    });

/** What the mouse is on, and the table's lit row */
const hoverState = (page) =>
    page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        const panel = window.APP.rawDataPanel;
        const hr = MC.hover._hoveredReaction;
        const project = MC.data.currentProject.children.find((child) => child.key === hr?.sampleKey);
        return {
            reaction: hr?.reactionId ?? null,
            sample: project
                ? project.children[0].name || project.children[0].title || project.title || project.name
                : null,
            pathway: hr?.basePosition ? MC.data.pathwayModels[Math.round(hr.basePosition.y)]?.name : null,
            hover: panel._hoverRow,
            row: panel._rows[panel._hoverRow] ?? null,
            top: panel._scrollContainer.scrollTop,
        };
    });

/** The mouse on the first spot with a reaction under it whose row is lit */
async function hoverAReaction(page, spots, skip = null) {
    for (const spot of spots) {
        await page.mouse.move(spot.x, spot.y);
        await page.waitForTimeout(250);
        const state = await hoverState(page);
        if (state.reaction && state.reaction !== skip && state.hover >= 0) return state;
    }
    throw new Error('no reaction found under the mouse');
}

test('a reaction hovered in the MetaCube view lights its exact row; unchecked, the table stays', async ({ page }) => {
    await openLegionella(page);
    const { spots, empty } = await cubeSpots(page);
    expect(spots.length).toBeGreaterThan(0);

    // Checked: its row, scrolled to, unless it is already at the very top
    const hovered = await hoverAReaction(page, spots);
    expect(hovered.row.reaction).toBe(hovered.reaction);
    expect(hovered.row.sample).toBe(hovered.sample);
    expect(hovered.row.pathway).toBe(hovered.pathway);

    // Off the cubes: no row lit
    await page.mouse.move(empty.x, empty.y);
    await expect.poll(() => page.evaluate(() => window.APP.rawDataPanel._hoverRow)).toBe(-1);

    // Unchecked: the table stays where it is
    await page.evaluate(() => {
        const panel = window.APP.rawDataPanel;
        panel._autoScrollBox.click();
        panel._scrollContainer.scrollTop = 0;
        panel._onScroll();
    });
    const passive = await hoverAReaction(page, spots);
    expect(passive.top).toBe(0);
    expect(passive.row.reaction).toBe(passive.reaction);
});

test('a reaction node of the MetaSON view goes to that reaction’s first row', async ({ page }) => {
    await openLegionella(page);
    const r = await page.evaluate(async () => {
        const { reportHover } = await import('./plugins/metacube/mc-raw-hover.js');
        const panel = window.APP.rawDataPanel;
        const reaction = panel._rows.find((row) => /^R\d{5}/.test(row.reaction)).reaction.slice(0, 6);
        const first = panel._rows.findIndex((row) => row.reaction.startsWith(reaction));
        reportHover('metason', [reaction]);
        const hover = panel._hoverRow;
        reportHover('metason', null);
        return { first, hover };
    });
    expect(r.first).toBeGreaterThanOrEqual(0);
    expect(r.hover).toBe(r.first);
});
