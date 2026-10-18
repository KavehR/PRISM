/**
 * A generated spin-off with IHO S-111 currents: the page boots with them,
 * and moving the pointer over its 3-D view raises no error (its tooltip
 * reads the grids drawn now). The page is served from memory where it is
 * published, never written.
 */
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import { APP_BASE } from '../helpers/app-base.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';
import { routeRelease } from '../helpers/release.mjs';

test.setTimeout(180000);

test('a spin-off with S-111 currents answers the pointer without errors', async ({ prismPage: page }) => {
    // The IHO bundle loads after the datasets the fixture waits for
    await page.waitForFunction(
        () => projectManager.getAllDatasets().some((d) => d.dataSpec === 'vector-field' && d.s111Metadata),
        null,
        { timeout: 120000 }
    );
    const html = await page.evaluate(async () => {
        const { SpinoffGenerator } = await import('./src/ui/generators/SpinoffGenerator.js');
        const config = APP.spinoffPanel.getSpinoffConfig();
        const s111 = projectManager.getAllDatasets().find((d) => d.dataSpec === 'vector-field' && d.s111Metadata);
        for (const d of config.datasets) d.included = d.id === s111?.id;
        config.about.publishPath = 'programs/__s111-smoke.html';
        return s111 ? new SpinoffGenerator().generate(APP, config) : null;
    });
    expect(html).not.toBeNull();

    const url = `${APP_BASE}/programs/__s111-smoke.html`;
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: html }));
    await routeRelease(page);
    const errors = [];
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.goto(url);
    // Running, its currents in (the loading message goes once every dataset is)
    await page.waitForFunction(
        () => !!window.APP?.running && !!window.APP?.tooltipDispatcher && !document.getElementById('no-data-message'),
        null,
        { timeout: 120000 }
    );
    const box = await page.evaluate(() => {
        const r = APP.renderer.domElement.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    for (let i = 0; i < 5; i++) {
        await page.mouse.move(box.x + i * 15, box.y + i * 9);
        await page.waitForTimeout(120);
    }
    expect(filterKnownErrors(errors)).toEqual([]);
});
