/**
 * MetaCube > Create in prism-app: every item on; Metagenome, Metabolism, Pathway, Reaction, Enzyme and Custom
 * Enzyme SubType each ask a name and add a blank node to MetaCube's row of the Outliner (a project row made when
 * there is none), inside the selected node when the biological order allows it, else at the top, the new node
 * selected; the nodes carry no eye nor trash (those of the dataset row would act on the whole project); dragged,
 * they go where the order allows (into a node of a higher rank, levels skipped; a refused drop moves nothing);
 * a right click renames or deletes one; MetaCube's .mgp keeps them (plugins/metacube/mc-outline.js).
 */
import { strFromU8, unzipSync } from 'fflate';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { startupOver } from '../helpers/app-helpers.mjs';
import { filterKnownErrors } from '../helpers/known-errors.mjs';

test.setTimeout(180000);

/** A MetaCube menu item, by its label (its submenus' too) */
function menu(page, label) {
    return page.evaluate((text) => {
        const item = [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')].find(
            (el) => el.firstChild?.textContent === text
        );
        item.click();
    }, label);
}

/** MetaCube's name dialog answered: the name offered, or the one given */
async function answer(page, name) {
    const input = page.locator('div[style*="position: fixed"] input[type="text"]').last();
    await input.waitFor();
    const offered = await input.inputValue();
    if (name) await input.fill(name);
    await page.locator('div[style*="position: fixed"] button', { hasText: 'OK' }).last().click();
    return offered;
}

/** MetaCube's row in the Outliner as indented lines, the selected one starred */
function outline(page) {
    return page.evaluate(() => {
        const ds = window.APP.projectManager.getAllDatasets().find((d) => d.dataSpec === 'metagenome');
        const row = ds && window.APP.outlinerPanel.fancytree.getNodeByKey(ds.id);
        if (!row) return [];
        const lines = [];
        row.visit((n) => {
            lines.push(`${'  '.repeat(n.getLevel() - row.getLevel() - 1)}${n.title}${n.isActive() ? ' *' : ''}`);
        });
        return lines;
    });
}

/** A row of the Outliner, by the start of its title: its key */
function keyOf(page, title) {
    return page.evaluate((t) => {
        let key = null;
        window.APP.outlinerPanel.fancytree.visit((n) => {
            if (n.title.startsWith(t)) key = n.key;
        });
        return key;
    }, title);
}

/** A row's title, in view, as a point of the tree */
async function point(page, key) {
    const tree = await page.locator('#outliner-tree').boundingBox();
    const p = await page.evaluate((k) => {
        const n = window.APP.outlinerPanel.fancytree.getNodeByKey(k);
        n.makeVisible({ noAnimation: true });
        const r = n.span.querySelector('.fancytree-title').getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, key);
    return { x: p.x - tree.x, y: p.y - tree.y };
}

/** One row dragged onto another (HTML5 drag and drop, as the mouse does it) */
async function drag(page, from, to) {
    const source = await point(page, await keyOf(page, from));
    const target = await point(page, await keyOf(page, to));
    await page.dragAndDrop('#outliner-tree', '#outliner-tree', { sourcePosition: source, targetPosition: target });
    await page.waitForTimeout(300);
}

test('MetaCube > Create: blank nodes in the biological order, dragged, renamed, deleted, kept', async ({ page }) => {
    await page.route('**/api/cors-proxy.php/**', (route) => route.fulfill({ contentType: 'text/plain', body: '' }));
    const errors = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(`PAGE: ${err.message}`));
    await page.goto(`${APP_BASE}/prism-app.html`);
    await page.waitForFunction(
        () => !!window.APP?.menuBar && !!document.querySelector('#outliner-panel .fancytree-title'),
        null,
        { timeout: 90000 }
    );
    await startupOver(page);

    // Every item of MetaCube > Create on
    const create = await page.evaluate(() =>
        [...document.querySelectorAll('[data-menu-id="metacube"] .prism-menu-dropdown-item')].map((el) => ({
            label: el.firstChild?.textContent,
            off: el.classList.contains('disabled'),
        }))
    );
    for (const label of [
        'Metagenome',
        'Organism',
        'Metabolism',
        'Pathway',
        'Reaction',
        'Enzyme',
        'Custom Enzyme SubType',
    ]) {
        expect(create.find((i) => i.label === label)?.off, label).toBe(false);
    }

    // A pathway: MetaCube's project row made, the pathway in it, selected
    await menu(page, 'Pathway');
    expect(await answer(page)).toBe('Pathway 1');
    await expect.poll(() => outline(page)).toEqual(['Pathway 1 *']);
    // A reaction: inside the selected pathway, its name given
    await menu(page, 'Reaction');
    expect(await answer(page, 'R00001')).toBe('Reaction 1');
    await expect.poll(() => outline(page)).toEqual(['Pathway 1 (1)', '  R00001 *']);
    // A metagenome cannot stand in a reaction: the top
    await menu(page, 'Metagenome');
    await answer(page);
    await expect.poll(() => outline(page)).toEqual(['Pathway 1 (1)', '  R00001', 'Metagenome 1 *']);
    // An enzyme inside the selected metagenome (levels skipped), its subtype inside it
    await menu(page, 'Enzyme');
    await answer(page);
    await menu(page, 'Custom Enzyme SubType');
    await answer(page);
    await expect
        .poll(() => outline(page))
        .toEqual(['Pathway 1 (1)', '  R00001', 'Metagenome 1 (1)', '  Enzyme 1 (1)', '    Custom Enzyme SubType 1 *']);

    // No eye nor trash on MetaCube's nodes (each drawn: its row made visible)
    const buttons = await page.evaluate(() => {
        let count = 0;
        let drawn = 0;
        window.APP.outlinerPanel.fancytree.visit((n) => {
            if (!n.data.mcNode) return;
            n.makeVisible({ noAnimation: true });
            drawn += 1;
            count += n.span.querySelectorAll('.outliner-delete-btn, .outliner-visibility-toggle').length;
        });
        return { count, drawn };
    });
    expect(buttons.drawn).toBe(5);
    expect(buttons.count).toBe(0);

    // Dragged: the metagenome refused in the pathway; the reaction into the metagenome
    await drag(page, 'Metagenome 1', 'Pathway 1');
    expect((await outline(page)).map((l) => l.replace(' *', ''))).toEqual([
        'Pathway 1 (1)',
        '  R00001',
        'Metagenome 1 (1)',
        '  Enzyme 1 (1)',
        '    Custom Enzyme SubType 1',
    ]);
    await drag(page, 'R00001', 'Metagenome 1');
    await expect
        .poll(async () => (await outline(page)).map((l) => l.replace(' *', '')))
        .toEqual(['Pathway 1', 'Metagenome 1 (2)', '  Enzyme 1 (1)', '    Custom Enzyme SubType 1', '  R00001']);

    // Right click: the reaction renamed, the pathway deleted
    const rightClick = async (title) => {
        const p = await point(page, await keyOf(page, title));
        const tree = await page.locator('#outliner-tree').boundingBox();
        await page.mouse.click(tree.x + p.x, tree.y + p.y, { button: 'right' });
    };
    const contextItem = (label) => page.locator('.prism-context-menu .prism-ctx-item', { hasText: label });
    await rightClick('R00001');
    await contextItem('Rename…').click();
    await answer(page, 'R00002');
    await rightClick('Pathway 1');
    await contextItem('Delete').click();
    await expect
        .poll(async () => (await outline(page)).map((l) => l.replace(' *', '')))
        .toEqual(['Metagenome 1 (2)', '  Enzyme 1 (1)', '    Custom Enzyme SubType 1', '  R00002']);

    // MetaCube's .mgp keeps them
    const mgp = await page.evaluate(async () => {
        const { projectFile } = await import('./plugins/metacube/plugin.js');
        const row = window.APP.projectManager.getAllDatasets().find((d) => d.dataSpec === 'metagenome');
        return [...projectFile(row)];
    });
    const envelope = JSON.parse(strFromU8(unzipSync(new Uint8Array(mgp))['project.json']));
    const kept = (list) => list.map((n) => `${n.type}:${n.name}[${kept(n.children)}]`).join(',');
    expect(kept(envelope.project.outline)).toBe(
        'metagenome:Metagenome 1[enzyme:Enzyme 1[enzyme-sub:Custom Enzyme SubType 1[]],reaction:R00002[]]'
    );

    expect(filterKnownErrors(errors)).toEqual([]);
});
