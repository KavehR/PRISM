/**
 * F06 regression: reordering top-level Outliner nodes (drag-and-drop drop
 * handler) emits the new order, and the host maps it to renderOrder
 * (top of the tree = drawn on top).
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('dropping a layer above another draws it on top', async ({ prismPage: page }) => {
    const r = await page.evaluate(() => {
        const outliner = APP.outlinerPanel;
        const topNode = (id) => {
            let n = outliner.fancytree.getNodeByKey(id);
            while (n && n.getLevel() > 1) n = n.parent;
            return n;
        };
        const coast = topNode(projectManager.coastlineDatasetId);
        const tracks = topNode(projectManager.trackingDatasetId);
        const orders = () => ({
            coast: APP.layers.get(projectManager.coastlineDatasetId).root.renderOrder,
            tracks: APP.layers.get(projectManager.trackingDatasetId).renderer.root.renderOrder,
        });
        outliner._onDatasetReorder(tracks, coast, 'before');
        const tracksAbove = orders();
        outliner._onDatasetReorder(coast, tracks, 'before');
        return { tracksAbove, coastAbove: orders() };
    });
    expect(r.tracksAbove.tracks).toBeGreaterThan(r.tracksAbove.coast);
    expect(r.coastAbove.coast).toBeGreaterThan(r.coastAbove.tracks);
});
