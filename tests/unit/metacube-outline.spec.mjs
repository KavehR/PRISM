/**
 * MetaCube's own Outliner nodes (plugins/metacube/mc-outline.js): blank nodes nested in the biological order
 * (Metagenome > Organism > Metabolism > Pathway > Reaction > Enzyme > Custom Enzyme SubType; levels may be
 * skipped), added inside a target or at the project's top, moved by drag and drop as the order allows, under an
 * organism (a sample) through their root, kept in the project's `outline`.
 */
import { test, expect } from '@playwright/test';
import {
    KINDS,
    addNode,
    dropModes,
    locate,
    makeNode,
    mayHold,
    moveNode,
    nextName,
    outlineItems,
    outlineOf,
    pathTo,
    removeNode,
    renameNode,
} from '../../plugins/metacube/mc-outline.js';

/** A project with a pathway holding a reaction, and an enzyme under the organism 'S1' */
function project() {
    const p = { children: [] };
    const pathway = makeNode('pathway', 'P');
    const reaction = makeNode('reaction', 'R');
    const enzyme = makeNode('enzyme', 'E');
    addNode(p, pathway);
    addNode(p, reaction, { node: pathway.id });
    addNode(p, enzyme, { sample: 'S1' });
    return { p, pathway, reaction, enzyme };
}

const names = (list) => list.map((n) => `${n.name}${n.under ? `@${n.under}` : ''}[${names(n.children)}]`).join(',');

test('the biological order: a node inside any node of a higher rank, anything at the top', () => {
    expect(Object.keys(KINDS)).toEqual([
        'metagenome',
        'sample',
        'metabolism',
        'pathway',
        'reaction',
        'enzyme',
        'enzyme-sub',
    ]);
    expect(mayHold(null, 'metagenome')).toBe(true);
    expect(mayHold('metagenome', 'reaction')).toBe(true); // levels skipped
    expect(mayHold('sample', 'metabolism')).toBe(true);
    expect(mayHold('sample', 'metagenome')).toBe(false);
    expect(mayHold('pathway', 'pathway')).toBe(false);
    expect(mayHold('reaction', 'pathway')).toBe(false);
    expect(mayHold('enzyme-sub', 'enzyme')).toBe(false);
    expect(mayHold(null, 'sample')).toBe(false); // organisms come from their window, never made here
    expect(mayHold('pathway', 'unknown')).toBe(false);
});

test('added inside the target when the order allows it, else at the top; under an organism through the root', () => {
    const { p, pathway } = project();
    expect(names(outlineOf(p))).toBe('P[R[]],E@S1[]');
    // A metagenome cannot stand in a pathway nor under an organism: the top
    expect(addNode(p, makeNode('metagenome', 'M'), { node: pathway.id })).toEqual({ top: true });
    expect(addNode(p, makeNode('metagenome', 'M2'), { sample: 'S1' })).toEqual({ top: true });
    expect(names(outlineOf(p))).toBe('P[R[]],E@S1[],M[],M2[]');
    // Offered names count the kind's nodes
    expect(nextName(p, 'metagenome')).toBe('Metagenome 3');
    expect(nextName(p, 'enzyme-sub')).toBe('Custom Enzyme SubType 1');
    // A project written before the outline: one made
    const old = { children: [] };
    expect(outlineOf(old)).toEqual([]);
    expect(old.outline).toEqual([]);
});

test('where a dragged node may drop: inside, beside, the top, an organism; never into itself', () => {
    const { p, pathway, reaction, enzyme } = project();
    const metagenome = makeNode('metagenome', 'M');
    addNode(p, metagenome);
    expect(dropModes(p, reaction.id, { node: metagenome.id })).toEqual(['over', 'before', 'after']);
    expect(dropModes(p, metagenome.id, { node: pathway.id })).toEqual(['before', 'after']); // beside, at the top
    expect(dropModes(p, metagenome.id, { node: reaction.id })).toEqual([]); // beside it is inside the pathway
    expect(dropModes(p, enzyme.id, { node: reaction.id })).toEqual(['over', 'before', 'after']);
    expect(dropModes(p, pathway.id, { node: reaction.id })).toEqual([]); // into what it holds
    expect(dropModes(p, pathway.id, { node: pathway.id })).toEqual([]);
    expect(dropModes(p, metagenome.id, { top: true })).toEqual(['over']);
    expect(dropModes(p, pathway.id, { sample: 'S1' })).toEqual(['over']);
    expect(dropModes(p, metagenome.id, { sample: 'S1' })).toEqual([]);
    expect(dropModes(p, 'gone', { top: true })).toEqual([]);
});

test('moved as the order allows: inside, beside (under the same organism), to the top; a refused move changes nothing', () => {
    const { p, pathway, reaction, enzyme } = project();
    expect(moveNode(p, reaction.id, { node: enzyme.id }, 'before')).toBe(true);
    expect(names(outlineOf(p))).toBe('P[],R@S1[],E@S1[]');
    expect(moveNode(p, enzyme.id, { node: reaction.id }, 'over')).toBe(true);
    expect(names(outlineOf(p))).toBe('P[],R@S1[E[]]');
    expect(moveNode(p, reaction.id, { top: true }, 'over')).toBe(true);
    expect(names(outlineOf(p))).toBe('P[],R[E[]]');
    expect(moveNode(p, pathway.id, { node: enzyme.id }, 'over')).toBe(false);
    expect(moveNode(p, reaction.id, { node: enzyme.id }, 'over')).toBe(false);
    expect(names(outlineOf(p))).toBe('P[],R[E[]]');
    expect(moveNode(p, reaction.id, { node: pathway.id }, 'over')).toBe(true);
    expect(names(outlineOf(p))).toBe('P[R[E[]]]');
    expect(locate(p, enzyme.id).parent.id).toBe(reaction.id);
});

test('the Outliner items: under each organism shown, the rest at the top; the path to a node open', () => {
    const { p, pathway, reaction, enzyme } = project();
    const sub = makeNode('enzyme-sub', 'X');
    addNode(p, sub, { node: enzyme.id });
    const shown = outlineItems(p, new Set(['S1']), new Set([enzyme.id]));
    expect(shown.top.map((i) => i.name)).toEqual(['P']);
    expect(shown.top[0]).toMatchObject({ id: pathway.id, type: 'pathway', user: true, expanded: false });
    expect(shown.top[0].children[0]).toMatchObject({ id: reaction.id, name: 'R', children: [] });
    expect(shown.under.get('S1')[0]).toMatchObject({ name: 'E', expanded: true, children: [{ name: 'X' }] });
    // Its organism gone: the enzyme shows at the top
    expect(outlineItems(p, new Set()).top.map((i) => i.name)).toEqual(['P', 'E']);
    expect(pathTo(p, sub.id)).toEqual(['S1', enzyme.id]);
    expect(pathTo(p, reaction.id)).toEqual([pathway.id]);
    expect(pathTo(p, pathway.id)).toEqual([]);
});

test('renamed and removed, with all a node holds', () => {
    const { p, pathway, reaction } = project();
    expect(renameNode(p, reaction.id, 'R00001')).toBe(true);
    expect(renameNode(p, reaction.id, '')).toBe(false);
    expect(locate(p, reaction.id).node.name).toBe('R00001');
    expect(removeNode(p, pathway.id)).toBe(true);
    expect(locate(p, reaction.id)).toBeNull();
    expect(removeNode(p, pathway.id)).toBe(false);
    expect(names(outlineOf(p))).toBe('E@S1[]');
});
