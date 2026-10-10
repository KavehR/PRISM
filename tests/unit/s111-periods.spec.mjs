/**
 * H08: S-111 forecast-period folders come from each file's own time window
 * (its first and last time, read with its grid), not from June 2025 date
 * strings: a file joins the longest window holding its own. The bundled set
 * keeps its three folders; any other month, or a window across months, is
 * named by its own dates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import * as s111 from '../../src/modules/iho/s111.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf-8'));

/** Folder label → [layer count, year, producer] */
const folders = (hierarchy) =>
    Object.fromEntries(Object.values(hierarchy.s111.periods).map((p) => [p.label, [p.layers.length, p.year, p.org]]));

test('files group by their own windows, whatever the month', () => {
    const grid = (name, first, last) => ({ name, meta: { time: { first, last } } });
    const { hierarchy } = s111.s111Hierarchy([
        grid('s111_111FR00_20260701_20260704_A1_dcf2', '20260701T000000Z', '20260704T230000Z'),
        // 15-minute steps: its last time is after the 4-day window's, its day is not
        grid('s111_111FR00_20260704_20260704_A2_dcf2', '20260704T000000Z', '20260704T234500Z'),
        grid('s111_111GB00_20260530_20260602_A3_dcf2', '20260530T000000Z', '20260602T230000Z'),
        grid('s111_111FR00_20260710_20260710_A4_dcf2', '20260710T000000Z', '20260710T230000Z'),
    ]);
    expect(folders(hierarchy)).toEqual({
        'May 30-Jun 2': [1, '2026', 'UKHO'],
        'Jul 1-4': [2, '2026', 'SHOM'],
        'Jul 10': [1, '2026', 'SHOM'],
    });
});

test('the bundled S-111 set keeps its three folders, now read from its times', () => {
    const entry = read('data/bundles/iho.json').entries.find((e) => e.source.dataSource.format === 's111');
    const grids = entry.source.dataSource.files.map((f) => ({
        name: path.basename(f, '.json'),
        meta: read(f),
    }));
    const { hierarchy, year, org } = s111.s111Hierarchy(grids);
    expect(folders(hierarchy)).toEqual({
        'Jun 1-4': [41, '2025', 'SHOM'],
        'Jun 5-8': [41, '2025', 'SHOM'],
        'Jun 9-12': [29, '2025', 'SHOM'],
    });
    expect([year, org]).toEqual(['2025', 'SHOM']);
    // Every file's own dates (in its name) lie in its folder's window
    for (const [key, period] of Object.entries(hierarchy.s111.periods)) {
        const [from, to] = key.split('_').map((d) => d.replaceAll('-', ''));
        for (const { name } of period.layers) {
            const [, , start, end] = name.split('_');
            expect(start >= from && end <= to, `${name} in ${key}`).toBe(true);
        }
    }
});

test.setTimeout(180000);

test('the S-111 folders appear once its grids are read', async ({ page }) => {
    await page.goto(`${APP_BASE}/prism-app.html?autoload=minimal`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof APP !== 'undefined' && APP.datasetEventRouter != null, null, {
        timeout: 60000,
    });
    const r = await page.evaluate(async () => {
        const { typeRegistry } = await import('./src/types/TypeRegistry.js');
        const [ds] = await APP.bundles.load('iho', { only: (e) => e.source.dataSource.format === 's111' });
        const { periods } = ds.s111Metadata.hierarchy.s111;
        // The Outliner's folders under the dataset (its type's tree)
        const [tier] = typeRegistry.get('vector-field').outliner.tree(ds, []).children;
        return { keys: Object.keys(periods), titles: tier.children.map((n) => n.title) };
    });
    expect(r.keys).toEqual(['2025-06-01_2025-06-04', '2025-06-05_2025-06-08', '2025-06-09_2025-06-12']);
    expect(r.titles).toEqual(['Jun 1-4 (41) 2025 (SHOM)', 'Jun 5-8 (41) 2025 (SHOM)', 'Jun 9-12 (29) 2025 (SHOM)']);
});
