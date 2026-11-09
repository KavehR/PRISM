/**
 * MetaCube's hover and PRISM's Raw Data table: what each 3-D view reports as
 * under the mouse (a table row's keys: rowKeys, index.js).
 */

// What the mouse is on in each view (it is over one at a time), what the table was last told
const under = { metacube: null, metason: null };
let reported = null;

/**
 * What the mouse is on in a view: the table lights that reaction's row.
 * @param {'metacube'|'metason'} view
 * @param {string[]|null} keys - The reaction's row keys, null when none
 */
export function reportHover(view, keys) {
    under[view] = keys;
    const now = under.metacube ?? under.metason;
    const id = now ? now.join('\n') : null;
    if (id === reported) return;
    reported = id;
    const app = window.APP;
    app?.rawDataPanel?.hovered?.({ datasetId: app.mcState?.data?._metadagDatasetId, key: now });
}
