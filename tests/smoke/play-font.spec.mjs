/**
 * Play everywhere (Kaveh 2026-11-09), as the browser draws it: every text of
 * PRISM and of MetaCube's views is set in Play, the fonts Chrome reports for
 * the Outliner's rows and search box and MetaCube's sample names are Play
 * Regular, bold text Play Bold, the symbols Play lacks PRISM Symbols (the
 * Outliner's hidden eye and bin), but the open eye: the system's colour emoji.
 * Off the network. (The sources: unit/play-font.spec.mjs.)
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { standInNcbi } from '../helpers/ncbi.mjs';
import { standInOrganismSources } from '../helpers/organisms.mjs';

test.setTimeout(180000);

/** Every element holding text, and every form control, not set in Play (but the open eye: the system's colour emoji) */
const notPlay = (page) =>
    page.evaluate(() => {
        const form = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'OPTION']);
        const code = new Set(['SCRIPT', 'STYLE', 'TITLE', 'NOSCRIPT']);
        const wrong = new Set();
        for (const el of document.body.querySelectorAll('*')) {
            if (code.has(el.tagName)) continue;
            if (el.matches('.outliner-visibility-toggle.visible')) continue;
            const holdsText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
            if (!holdsText && !form.has(el.tagName)) continue;
            const family = getComputedStyle(el).fontFamily;
            if (!/^"?Play"?(,|$)/.test(family)) wrong.add(`${el.tagName}.${el.className}: ${family}`);
        }
        return [...wrong];
    });

/** The fonts Chrome really drew an element's text with */
async function drawnWith(page, selector) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    await cdp.detach();
    return fonts.map((font) => font.postScriptName);
}

test('PRISM and MetaCube: every text in Play, bold in Play Bold', async ({ page }) => {
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    await standInNcbi(page);
    await standInOrganismSources(page);
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () =>
            !!window.APP?.menuBar &&
            !!window.APP?.controlFactory &&
            !!document.querySelector('#outliner-panel .fancytree-title'),
        null,
        { timeout: 90000 }
    );
    await page.evaluate(() => document.fonts.ready);
    expect(await notPlay(page)).toEqual([]);
    expect(await drawnWith(page, '#outliner-panel .fancytree-title')).toEqual(['Play-Regular']);
    expect(await drawnWith(page, '#outliner-panel input')).toEqual(['Play-Regular']);
    // The hidden eye PRISM Symbols' slashed one; the open eye the system's colour emoji (U+FE0F), not a PRISM font
    expect(await drawnWith(page, '#outliner-panel .outliner-visibility-toggle:not(.visible)')).toEqual([
        'PRISMSymbols-Regular',
    ]);
    const openEye = await drawnWith(page, '#outliner-panel .outliner-visibility-toggle.visible');
    expect(openEye).toHaveLength(1);
    expect(openEye[0]).not.toMatch(/^(Play|PRISMSymbols)-/);
    expect(await drawnWith(page, '#outliner-panel .outliner-delete-btn')).toEqual(['PRISMSymbols-Regular']);

    // MetaCube's Legionella example, the Venn on (the strains' names in the 3-D view), a pathway selected
    await page.evaluate(() => {
        [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')]
            .find((el) => el.firstChild?.textContent === 'Legionella — 5-Strain Venn Analysis')
            .click();
    });
    await page.waitForFunction(() => window.APP.projectManager.getActiveDataset()?.dataSpec === 'metagenome', null, {
        timeout: 60000,
    });
    await page.evaluate(() => {
        [...document.querySelectorAll('#settingsGUI .prism-control-row')]
            .find((row) => row.querySelector('.prism-control-label')?.textContent === 'Venn analysis')
            .querySelector('.prism-toggle')
            .click();
    });
    await page.waitForFunction(() => document.querySelectorAll('.mc-venn-petal').length === 5, null, {
        timeout: 30000,
    });
    await page.evaluate(async () => {
        const { MC } = await import('./plugins/metacube/MGS.2.state.js');
        MC.selection._selectionIndex.set(`pathway|${MC.data.pathwayModels[0].id}`, []);
        window.APP.requestRender?.(5);
    });
    const view = await page.evaluate(() => {
        const rect = window.APP.metadagPanel.canvas.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(view.x, view.y); // its render loop awake
    await page.locator('.mc-selection-notice b').waitFor();
    await page.evaluate(() => document.fonts.ready);

    expect(await notPlay(page)).toEqual([]);
    expect(await drawnWith(page, '.mc-venn-petal')).toEqual(['Play-Regular']);
    expect(await drawnWith(page, '.mc-selection-notice b')).toEqual(['Play-Bold']);
});
