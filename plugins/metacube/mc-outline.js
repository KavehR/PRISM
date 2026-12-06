/**
 * mc-outline.js - MetaCube's own nodes in the Outliner: the blank Metagenome, Metabolism, Pathway, Reaction,
 * Enzyme and Custom Enzyme SubType nodes MetaCube > Create adds, named by the user and nested by drag and drop
 * in the biological order: a node stands inside any node of a higher rank (Metagenome > Organism > Metabolism >
 * Pathway > Reaction > Enzyme > Custom Enzyme SubType), levels may be skipped. An organism is one of the
 * project's samples: a root of the outline may stand under one (`under`, the sample's key).
 *
 * The nodes live in the project's `outline` (written in its .mgp), apart from the samples the 3-D views draw:
 * no view reads them. Pure: no page, no PRISM.
 *
 * @license MIT
 */

/** The kinds in their order: a node stands inside a node of a lower rank */
export const KINDS = Object.freeze({
    metagenome: { rank: 1, label: 'Metagenome' },
    sample: { rank: 2, label: 'Organism' },
    metabolism: { rank: 3, label: 'Metabolism' },
    pathway: { rank: 4, label: 'Pathway' },
    reaction: { rank: 5, label: 'Reaction' },
    enzyme: { rank: 6, label: 'Enzyme' },
    'enzyme-sub': { rank: 7, label: 'Custom Enzyme SubType' },
});

/**
 * Whether a node of a kind may stand in a place
 * @param {string|null} holder - The holder's kind ('sample' for an organism), null for the project's top
 * @param {string} kind
 * @returns {boolean}
 */
export function mayHold(holder, kind) {
    if (!KINDS[kind] || kind === 'sample') return false;
    if (holder === null) return true;
    return !!KINDS[holder] && KINDS[holder].rank < KINDS[kind].rank;
}

/** The project's outline (made for a project written before it) */
export function outlineOf(project) {
    if (!Array.isArray(project.outline)) project.outline = [];
    return project.outline;
}

let made = 0;
/**
 * A blank node
 * @param {string} kind - A key of KINDS but 'sample'
 * @param {string} name
 * @returns {{id: string, type: string, name: string, children: Object[]}}
 */
export function makeNode(kind, name) {
    made += 1;
    return { id: `mco-${Date.now().toString(36)}-${made.toString(36)}`, type: kind, name, children: [] };
}

/** The name a new node of a kind is offered: its kind and the next number */
export function nextName(project, kind) {
    let count = 0;
    walk(outlineOf(project), (node) => {
        if (node.type === kind) count += 1;
    });
    return `${KINDS[kind]?.label || kind} ${count + 1}`;
}

function walk(list, visit) {
    for (const node of list) {
        visit(node);
        walk(node.children || [], visit);
    }
}

/**
 * Where a node is
 * @returns {{list: Object[], index: number, node: Object, parent: Object|null, under: string|null}|null} Its
 *   list and place there, its parent node (null: a root), the sample its root stands under
 */
export function locate(project, id) {
    const find = (list, parent, under) => {
        for (let index = 0; index < list.length; index++) {
            const node = list[index];
            const at = parent ? under : (node.under ?? null);
            if (node.id === id) return { list, index, node, parent, under: at };
            const found = find(node.children || [], node, at);
            if (found) return found;
        }
        return null;
    };
    return find(outlineOf(project), null, null);
}

/** Whether a node is the given one or holds it */
function holds(node, id) {
    return node.id === id || (node.children || []).some((child) => holds(child, id));
}

/** The kind of what holds a node: its parent's, 'sample' for a root under an organism, null at the top */
function holderOf(at) {
    if (at.parent) return at.parent.type;
    return at.under ? 'sample' : null;
}

/**
 * Where a dragged node may go on a target: 'over' (inside it), 'before' and 'after' (beside it)
 * @param {Object} project
 * @param {string} id - The dragged node
 * @param {{top?: true, sample?: string, node?: string}} target - The project's top, an organism, a node
 * @returns {string[]} The modes allowed; none: refused
 */
export function dropModes(project, id, target) {
    const at = locate(project, id);
    if (!at) return [];
    const kind = at.node.type;
    if (target.top) return ['over'];
    if (target.sample) return mayHold('sample', kind) ? ['over'] : [];
    if (!target.node || holds(at.node, target.node)) return [];
    const there = locate(project, target.node);
    if (!there) return [];
    const modes = [];
    if (mayHold(there.node.type, kind)) modes.push('over');
    if (mayHold(holderOf(there), kind)) modes.push('before', 'after');
    return modes;
}

/**
 * A node moved inside a target or beside it, as dropModes allows
 * @returns {boolean} Whether it moved
 */
export function moveNode(project, id, target, mode) {
    if (!dropModes(project, id, target).includes(mode)) return false;
    const from = locate(project, id);
    from.list.splice(from.index, 1);
    const node = from.node;
    delete node.under;
    const roots = outlineOf(project);
    if (target.top) {
        roots.push(node);
    } else if (target.sample) {
        node.under = target.sample;
        roots.push(node);
    } else {
        const there = locate(project, target.node);
        if (mode === 'over') {
            there.node.children.push(node);
        } else {
            // Beside a root under an organism: under it too
            if (!there.parent && there.under) node.under = there.under;
            there.list.splice(there.index + (mode === 'after' ? 1 : 0), 0, node);
        }
    }
    return true;
}

/**
 * A blank node added inside a target when its kind may stand there, else at the project's top
 * @returns {{top?: true, sample?: string, node?: string}} Where it went
 */
export function addNode(project, node, target = { top: true }) {
    const roots = outlineOf(project);
    if (target.node) {
        const there = locate(project, target.node);
        if (there && mayHold(there.node.type, node.type)) {
            there.node.children.push(node);
            return { node: target.node };
        }
    } else if (target.sample && mayHold('sample', node.type)) {
        node.under = target.sample;
        roots.push(node);
        return { sample: target.sample };
    }
    roots.push(node);
    return { top: true };
}

/** A node renamed; false when it is not there or the name is empty */
export function renameNode(project, id, name) {
    const at = locate(project, id);
    if (!at || !name) return false;
    at.node.name = name;
    return true;
}

/** A node and all it holds removed */
export function removeNode(project, id) {
    const at = locate(project, id);
    if (!at) return false;
    at.list.splice(at.index, 1);
    return true;
}

/**
 * What must be open for a node to show: its ancestors and the organism its root stands under
 * @returns {string[]} Their ids and key
 */
export function pathTo(project, id) {
    const path = [];
    const find = (list, trail) => {
        for (const node of list) {
            if (node.id === id) {
                path.push(...trail);
                return true;
            }
            if (find(node.children || [], [...trail, node.id])) return true;
        }
        return false;
    };
    for (const root of outlineOf(project)) {
        if (find([root], root.under ? [root.under] : [])) break;
    }
    return path;
}

/**
 * The outline as the Outliner's tree items: the roots under each organism shown, and the project's top (a root
 * whose organism is gone shows there)
 * @param {Object} project
 * @param {Set<string>} samples - The keys of the organisms the Outliner shows
 * @param {Set<string>} [open] - The nodes shown open
 * @returns {{under: Map<string, Object[]>, top: Object[]}}
 */
export function outlineItems(project, samples, open = new Set()) {
    const item = (node) => ({
        id: node.id,
        name: node.name,
        type: node.type,
        user: true,
        expanded: open.has(node.id),
        children: (node.children || []).map(item),
    });
    const under = new Map();
    const top = [];
    for (const root of outlineOf(project)) {
        if (root.under && samples.has(root.under)) {
            if (!under.has(root.under)) under.set(root.under, []);
            under.get(root.under).push(item(root));
        } else {
            top.push(item(root));
        }
    }
    return { under, top };
}
