/**
 * SF3: the Import WMS Layer dialog names the layer in plain text (it used
 * to print raw tags). The Remote Query dialog shows a saved query's values
 * as text: markup in a project file is shown, never run.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('the Import WMS Layer dialog names the layer in plain text', async ({ prismPage: page }) => {
    // A terrain to drape on: the dialog asks how to draw the layer
    await page.waitForFunction(() => !!APP.layers.terrain.layer(), null, { timeout: 30000 });
    await page.evaluate(() => {
        APP.remoteDataPanel._selectedParameter = {
            id: 'sst',
            wmsLayer: { name: 'sst', title: 'Sea <surface> temperature' },
        };
        void APP.remoteDataPanel._importWmsDataset();
    });
    const message = page.locator('.prism-dialog-overlay .prism-dialog-message');
    await expect(message).toHaveText('How should "Sea <surface> temperature" be rendered?');
    await page.keyboard.press('Escape'); // cancelled: nothing imported
    await expect(message).toHaveCount(0);
});

test('the Remote Query dialog shows a saved query as text, running none of it', async ({ prismPage: page }) => {
    await page.evaluate(() =>
        APP.remoteDataPanel.showQueryInfo({
            name: 'Quakes',
            dataMetadata: {
                remoteQuery: {
                    type: 'rest-api',
                    baseUrl: 'https://rest.test/<img src=x onerror="window.__ran = 1">',
                    requests: [{ label: '<b>all</b>', params: { minmagnitude: '<i>5</i>' } }],
                },
            },
        })
    );
    const message = page.locator('.prism-dialog-overlay .prism-dialog-message');
    await expect(message).toContainText('https://rest.test/<img src=x onerror="window.__ran = 1">');
    await expect(message).toContainText('<b>all</b>');
    await expect(message).toContainText('minmagnitude: <i>5</i>');
    await expect(message.locator('img, i')).toHaveCount(0);
    expect(await page.evaluate(() => window.__ran)).toBeUndefined();
    await page.keyboard.press('Escape');
});
