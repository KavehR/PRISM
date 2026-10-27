/**
 * Examples > Living Resources & Marine Ecosystems (C5) > Jellywatch -
 * Simulation (data/examples/jellywatch-simulation.prism) with its runs
 * (data/JellyWatch, heavy data): it opens on summer 2020 forward, its 900
 * jellyfish grouped by their 9 release zones; Simulation > Direction picks
 * the backtracking run, grouped by bloom country, its clock counted in days
 * before the bloom; a jellyfish's tooltip says where it came from and who
 * made the simulation. Runs after a minimal boot.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const RUN = 'Pelagia noctiluca, summer 2020';

/** The selected dataset: its name, its rows' titles in the Outliner, its particles */
function selected(page) {
    return page.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const node = APP.outlinerPanel.fancytree.getNodeByKey(ds.id);
        return {
            name: ds.name,
            type: ds.dataSpec,
            groups: node.children.filter((n) => n.data.groupKey).map((n) => n.title),
            count: ds.particleMetadata.count,
            range: APP.timelinePanel.timeRange,
        };
    });
}

test('Jellywatch - Simulation: summer 2020 forward by zone, backtracking by bloom country, the bloom clock, the tooltip', async ({
    page,
}) => {
    test.setTimeout(360000);
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => typeof APP !== 'undefined' && APP.datasetEventRouter != null && !document.querySelector('.prism-splash'),
        null,
        { timeout: 240000 }
    );
    await page.evaluate(() => APP.handleExampleLoad('data/examples/jellywatch-simulation.prism'));
    await page.waitForFunction(
        () => projectManager.getDataset(projectManager.activeDatasetId)?.dataSpec === 'particles'
    );

    const forward = await selected(page);
    expect(forward.name).toBe(`${RUN} (forward)`);
    expect(forward.count).toBe(900);
    expect(forward.groups).toHaveLength(9);
    expect(forward.groups[0]).toBe('Gulf of Gabès (100)');
    expect(forward.groups.every((title) => title.endsWith('(100)'))).toBe(true);
    // 90 days from the release, 15 July 2020 00:00 UTC
    expect(forward.range).toEqual({ min: Date.UTC(2020, 6, 15), max: Date.UTC(2020, 9, 13) });

    // Simulation > Direction, as a user picks it
    const direction = page
        .locator('.prism-control-row')
        .filter({ has: page.getByText('Direction', { exact: true }) })
        .locator('select');
    if (!(await direction.isVisible())) await page.getByText('Simulation', { exact: true }).click();
    await direction.selectOption('backtracking');
    await page.waitForFunction(
        (name) => projectManager.getDataset(projectManager.activeDatasetId)?.name === name,
        `${RUN} (backtracking)`
    );

    const back = await selected(page);
    expect(back.count).toBe(41);
    expect(back.groups).toContain('France (4)');
    expect(back.groups.reduce((n, title) => n + Number(title.match(/\((\d+)\)$/)[1]), 0)).toBe(41);
    await page.evaluate(() => APP.timelineAnimator.setProgress(0.25));
    await expect(page.locator('.timeline-playhead-label')).toHaveText('22.5 days before the bloom');

    // A jellyfish under the pointer
    const at = await page.evaluate(() => {
        const ds = projectManager.getDataset(projectManager.activeDatasetId);
        const a = APP.layers.get(ds.id).renderer.points.geometry.attributes;
        const rect = APP.renderer.domElement.getBoundingClientRect();
        for (let p = 0; p < a.aAlpha.count; p++) {
            if (!(a.aAlpha.array[p] > 0)) continue;
            const v = APP.camera.position
                .clone()
                .fromArray(a.position.array, p * 3)
                .project(APP.camera);
            const x = rect.left + ((v.x + 1) / 2) * rect.width;
            const y = rect.top + ((1 - v.y) / 2) * rect.height;
            if (x > rect.left + 20 && x < rect.right - 20 && y > rect.top + 20 && y < rect.bottom - 20) return { x, y };
        }
        return null;
    });
    expect(at).not.toBeNull();
    await page.mouse.move(at.x - 4, at.y - 4);
    await page.mouse.move(at.x, at.y);
    const tooltip = page.locator('#prism-tooltip');
    await expect(tooltip).toContainText('Bloom country');
    await expect(tooltip).toContainText('days before the bloom');
    await expect(tooltip).toContainText('Céline Barrier');
});
