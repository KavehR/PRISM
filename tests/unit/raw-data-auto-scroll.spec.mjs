/**
 * The Raw Data panel's Auto-scroll checkbox: checked by default, right after
 * the row count; checked, a hover scrolls to its row; unchecked, the table
 * stays and a row in view only changes colour, nothing rebuilt (a text
 * selection stays). Remembered in this browser. Several keys: the first the
 * table has; an alias leads to the first row having it, in the current order.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__raw-data-harness.html`;
const IMPORTS = importsFor('../../');
const ITEM = { datasetId: 'table' };

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
    await page.evaluate(async () => {
        const { RawDataPanel } = await import('../../src/ui/panels/RawDataPanel.js');
        // 1,000 rows; the rows of each hundred share an alias
        window.makePanel = () => {
            const panel = new RawDataPanel(document.body, { APP: { projectManager: {} } });
            panel._columns = [
                { key: 'id', label: 'ID' },
                { key: 'name', label: 'Name' },
            ];
            panel._rows = Array.from({ length: 1000 }, (_, i) => ({
                id: i,
                _key: i,
                _aliases: [`hundred${Math.floor(i / 100)}`],
                name: `row ${i}`,
            }));
            panel.visible = true;
            panel.panel.style.display = 'flex';
            panel._tableId = 'table';
            panel._indexRows();
            panel._buildColumnHeaders();
            panel._resetScroll();
            return panel;
        };
    });
});

test('checked by default, right after the row count; a hover scrolls to its row and lights it', async ({ page }) => {
    const r = await page.evaluate((item) => {
        const panel = window.makePanel();
        const label = panel._rowCountEl.nextElementSibling;
        const made = {
            checked: panel._autoScrollBox.checked,
            text: label.textContent,
            top: panel._scrollContainer.scrollTop,
        };
        panel.hovered({ ...item, key: 700 });
        const row = panel._rowsContainer.children[700 - panel._startIdx];
        const box = row.getBoundingClientRect();
        const view = panel._scrollContainer.getBoundingClientRect();
        return {
            ...made,
            hover: panel._hoverRow,
            inView: box.top >= view.top && box.bottom <= view.bottom,
            lit: row.style.background !== 'transparent',
        };
    }, ITEM);
    expect(r).toEqual({ checked: true, text: 'Auto-scroll', top: 0, hover: 700, inView: true, lit: true });
});

test('unchecked: the table stays, a row in view changes colour, nothing rebuilt, a text selection kept', async ({
    page,
}) => {
    const r = await page.evaluate((item) => {
        const panel = window.makePanel();
        panel._autoScrollBox.click();
        const row5 = panel._rowsContainer.children[5];
        const range = document.createRange();
        range.selectNodeContents(panel._rowsContainer.children[2].children[1]);
        getSelection().addRange(range);

        panel.hovered({ ...item, key: 5 });
        const inView = {
            sameRow: panel._rowsContainer.children[5] === row5,
            lit: row5.style.background !== 'transparent',
            selection: getSelection().toString(),
        };
        // A row out of view: not scrolled to, the other row dark again
        panel.hovered({ ...item, key: 700 });
        const outOfView = {
            top: panel._scrollContainer.scrollTop,
            hover: panel._hoverRow,
            dark: row5.style.background === 'transparent',
            sameRow: panel._rowsContainer.children[5] === row5,
        };
        panel.hovered(null);
        return { inView, outOfView, left: panel._hoverRow, selection: getSelection().toString() };
    }, ITEM);
    expect(r).toEqual({
        inView: { sameRow: true, lit: true, selection: 'row 2' },
        outOfView: { top: 0, hover: 700, dark: true, sameRow: true },
        left: -1,
        selection: 'row 2',
    });
});

test('the choice is remembered in this browser', async ({ page }) => {
    const r = await page.evaluate(() => {
        const first = window.makePanel();
        first._autoScrollBox.click();
        const off = [localStorage.getItem('prism-raw-data-auto-scroll'), window.makePanel()._autoScrollBox.checked];
        first._autoScrollBox.click();
        const on = [localStorage.getItem('prism-raw-data-auto-scroll'), window.makePanel()._autoScrollBox.checked];
        return { off, on };
    });
    expect(r).toEqual({ off: ['false', false], on: ['true', true] });
});

test('several keys: the first the table has; an alias leads to the first row having it, after a sort too', async ({
    page,
}) => {
    const r = await page.evaluate((item) => {
        const panel = window.makePanel();
        panel.hovered({ ...item, key: ['absent', 'hundred3'] });
        const first = panel._hoverRow;
        // Descending ids: the first row of hundred3 is now id 399
        panel._toggleSort('id');
        panel._toggleSort('id');
        panel.hovered({ ...item, key: ['absent', 'hundred3'] });
        return { first, sorted: panel._hoverRow, id: panel._rows[panel._hoverRow].id };
    }, ITEM);
    expect(r).toEqual({ first: 300, sorted: 600, id: 399 });
});

test('a sorted table keeps its selected rows by their keys', async ({ page }) => {
    const r = await page.evaluate(() => {
        const panel = window.makePanel();
        panel._selectedRows.add(10);
        panel._toggleSort('id');
        panel._toggleSort('id');
        const [row] = [...panel._selectedRows];
        return panel._rows[row].id;
    });
    expect(r).toBe(10);
});
