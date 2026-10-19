/**
 * H15: without data/servers.json the Remote Data panel lists no server; its
 * server menu still offers Custom URL.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';

test('without data/servers.json the server menu offers only Custom URL', async ({ prismPage: page }) => {
    await page.route('**/data/servers.json', (route) => route.fulfill({ status: 404, body: '' }));
    const options = await page.evaluate(async () => {
        const panel = APP.remoteDataPanel;
        panel.show();
        panel._protocolSection.select.value = 'wms';
        await panel._onProtocolChanged();
        const values = [...panel._serverSection.select.options].map((o) => o.value);
        panel.hide();
        return values;
    });
    expect(options).toEqual(['', '__custom__']);
});
