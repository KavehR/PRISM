/**
 * F06 regression: reordering top-level Outliner nodes (drag-and-drop drop
 * handler) emits the new order, and the host maps it to renderOrder
 * (top of the tree = drawn on top), drawn at once: a drag sends no
 * pointer moves to wake an idle view.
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
        const coast = topNode(bundledId('coastlines'));
        const tracks = topNode(bundledId('yelkouan'));
        const orders = () => ({
            coast: APP.layers.get(bundledId('coastlines')).root.renderOrder,
            tracks: APP.layers.get(bundledId('yelkouan')).renderer.root.renderOrder,
        });
        outliner._onDatasetReorder(tracks, coast, 'before');
        const tracksAbove = orders();
        outliner._onDatasetReorder(coast, tracks, 'before');
        return { tracksAbove, coastAbove: orders() };
    });
    expect(r.tracksAbove.tracks).toBeGreaterThan(r.tracksAbove.coast);
    expect(r.coastAbove.coast).toBeGreaterThan(r.coastAbove.tracks);
});

test('a drop draws the new order at once, without waiting for a pointer move', async ({ prismPage: page }) => {
    const asked = await page.evaluate(() => {
        const outliner = APP.outlinerPanel;
        const topNode = (id) => {
            let n = outliner.fancytree.getNodeByKey(id);
            while (n && n.getLevel() > 1) n = n.parent;
            return n;
        };
        // The frames the drop itself asks the render loop for (it runs at once, start to end)
        const frames = [];
        const requestRender = APP.requestRender;
        APP.requestRender = (n) => frames.push(n);
        try {
            outliner._onDatasetReorder(topNode(bundledId('yelkouan')), topNode(bundledId('coastlines')), 'before');
        } finally {
            APP.requestRender = requestRender;
        }
        return frames.length;
    });
    expect(asked).toBeGreaterThan(0);
});
