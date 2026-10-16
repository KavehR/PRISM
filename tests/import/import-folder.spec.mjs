/**
 * Picking a folder in the Import Data panel: the list says it is reading
 * at once, a failed read shows in the list, a dismissed prompt leaves the
 * list as it was, and a slow earlier pick never replaces a later one.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test.setTimeout(180000);

const CSV = (bird) =>
    'device_id,UTC_datetime,Latitude,Longitude\n' +
    `${bird},2024-05-01T00:00:00Z,42.10,8.70\n` +
    `${bird},2024-05-01T01:00:00Z,42.11,8.71\n`;

/**
 * In the page: window.__pick(name, file, {held, fail, dismiss}) answers the
 * next folder prompt; a held file is read once window.__release() is called.
 */
const PICKER = `
    window.__pick = (name, file, { held = false, fail = false, dismiss = false } = {}) => {
        const gate = held ? new Promise((resolve) => (window.__release = resolve)) : null;
        window.showDirectoryPicker = async () => {
            if (dismiss) throw new DOMException('dismissed', 'AbortError');
            return {
                name,
                kind: 'directory',
                async *entries() {
                    yield [file.name, {
                        kind: 'file',
                        getFile: async () => {
                            if (gate) await gate;
                            if (fail) throw new Error('file is gone');
                            return new File([file.text], file.name, { type: 'text/csv' });
                        },
                    }];
                },
            };
        };
    };
`;

const listText = (page) => page.evaluate(() => APP.dataImportPanel.listEl.textContent);

test('a folder pick reads, reports a failure, ignores a dismissal and a superseded pick', async ({
    prismPage: page,
}) => {
    await page.evaluate(PICKER);
    await page.evaluate(() => APP.dataImportPanel.show());
    const pick = (name, file, opts) =>
        page.evaluate(
            ({ name, file, opts }) => {
                window.__pick(name, file, opts);
                // The panel's own button handler, not awaited: the list is read meanwhile
                APP.dataImportPanel._browseFolder();
            },
            { name, file, opts }
        );

    // A slow folder: the list says it is reading at once
    await pick('Slow folder', { name: 'slow.csv', text: CSV('bird-slow') }, { held: true });
    await page.waitForTimeout(200);
    const reading = await listText(page);
    // A second folder picked meanwhile: its datasets stay listed after the slow one ends
    await page.evaluate(() => {
        const release = window.__release;
        delete window.__release;
        window.__releaseSlow = release;
    });
    await pick('Quick folder', { name: 'quick.csv', text: CSV('bird-quick') });
    await page.waitForFunction(() => APP.dataImportPanel.listEl.textContent.includes('quick.csv'), null, {
        timeout: 30000,
    });
    await page.evaluate(() => window.__releaseSlow());
    await page.waitForTimeout(1000);
    const listed = await listText(page);
    // A dismissed prompt leaves the list as it was
    await pick('Dismissed', null, { dismiss: true });
    await page.waitForTimeout(300);
    const afterDismiss = await listText(page);
    // A file that cannot be read: said in the list
    await pick('Broken folder', { name: 'broken.csv', text: '' }, { fail: true });
    await page.waitForTimeout(500);
    const failed = await listText(page);

    expect(reading).toContain('Reading Slow folder');
    expect(listed).toContain('quick.csv');
    expect(listed).not.toContain('slow.csv');
    expect(afterDismiss).toBe(listed);
    expect(failed).toContain('Could not read Broken folder');
});
