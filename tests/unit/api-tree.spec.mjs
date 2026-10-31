/**
 * The PRISM API tree (tools/api-tree.mjs) the website's Documentation >
 * PRISM API page shows: every tracked src/ file read, by folder; exported
 * names, an exported object's functions and the classes behind exported
 * instances public, the rest internal. When the tool cannot read a file
 * after a source change, its error names the file.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { FORMAT, buildTree } from '../../tools/api-tree.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let api;
const find = (names) => names.split('/').reduce((node, name) => node?.children?.find((c) => c.name === name), api.tree);
test.beforeAll(() => {
    api = buildTree();
});

test('every tracked src file is in the tree, by folder', () => {
    const files = execFileSync('git', ['ls-files', 'src'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n')
        .filter((file) => file.endsWith('.js'));
    const listed = [];
    const walk = (node) => {
        if (node.kind === 'file') listed.push(node.path);
        for (const child of node.children ?? []) if (child.kind === 'folder' || child.kind === 'file') walk(child);
    };
    walk(api.tree);
    expect(api.format).toBe(FORMAT);
    expect(listed.sort()).toEqual(files.sort());
    expect(api.counts.files).toBe(files.length);
});

test('the boot, the type registry and the project read as the API', () => {
    // PRISM hands out boot: it sits under PRISM only, with its doc
    const boot = find('app/Prism.js/PRISM/boot');
    expect(boot).toMatchObject({ kind: 'function', params: ['manifest', 'page'], async: true });
    expect(boot.doc.params.map((p) => p.name)).toContain('page.steps');
    expect(find('app/Prism.js/boot')).toBeUndefined();
    expect(find('app/Prism.js').doc.text).toMatch(/^Prism\.js - The shared boot\./);
    // A type file without a comment of its own: its registration's
    expect(find('types/dem.js').doc.text).toBe('Tiled elevation pyramid (GEBCO, VGG).');

    expect(find('types/TypeRegistry.js/typeRegistry')).toMatchObject({ kind: 'constant', instance: 'TypeRegistry' });
    expect(find('types/TypeRegistry.js/TypeRegistry/register')).toMatchObject({ kind: 'method' });

    // Public through its exported instance; its _ methods internal
    const manager = find('project/ProjectManager.js/ProjectManager');
    expect(manager.internal).toBeUndefined();
    expect(manager.children.find((m) => m.name === 'addDataset').internal).toBeUndefined();
    const underscored = manager.children.filter((m) => m.name.startsWith('_'));
    expect(underscored.length).toBeGreaterThan(0);
    expect(underscored.every((m) => m.internal)).toBe(true);
});
