/**
 * api-tree.mjs - The PRISM API as one tree, for the website's Documentation >
 * PRISM API page: every class and function of src/ by folder and file, with
 * its doc comment, parameters and source line. Exported names, the functions
 * of exported objects (PRISM.boot) and the methods of classes are the API;
 * the rest is marked internal (not exported, or a member named _x or #x).
 *
 *   node tools/api-tree.mjs [out.json]
 *
 * Default out: the website's data beside this repo,
 * ../prism_web/src/data/prism-api.json (format prism-api-tree/v1). Read with
 * ESLint's own parser (espree; eslint is a dev dependency).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const espree = createRequire(require.resolve('eslint'))('espree');

export const FORMAT = 'prism-api-tree/v1';
const WEBSITE = path.resolve(ROOT, '..', 'prism_web');
const DEFAULT_OUT = path.join(WEBSITE, 'src', 'data', 'prism-api.json');
const SHORT = 32; // characters of a default value or base class shown

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const short = (text) => {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > SHORT ? `${flat.slice(0, SHORT - 1)}…` : flat;
};
const isFunction = (node) => node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';

/** @returns {Object} src/ as a tree: folders, files, their classes, functions and exported constants */
export function buildTree() {
    const files = git('ls-files', '-z', 'src')
        .split('\0')
        .filter((file) => file.endsWith('.js'))
        .sort();
    const tree = { kind: 'folder', name: 'src', children: [] };
    const counts = { files: 0, classes: 0, functions: 0, methods: 0, constants: 0 };
    for (const file of files) {
        const node = readFile(file);
        let folder = tree;
        for (const part of file.split('/').slice(1, -1)) {
            let next = folder.children.find((c) => c.kind === 'folder' && c.name === part);
            if (!next) folder.children.push((next = { kind: 'folder', name: part, children: [] }));
            folder = next;
        }
        folder.children.push(node);
        counts.files++;
        count(node.children, counts);
    }
    sortFolders(tree);
    return {
        format: FORMAT,
        commit: git('rev-parse', '--short', 'HEAD'),
        date: git('log', '-1', '--format=%cs'),
        // src/ differs from that commit
        local: git('status', '--porcelain', '--', 'src') !== '' || undefined,
        counts,
        tree,
    };
}

function count(nodes = [], counts) {
    for (const node of nodes) {
        if (node.kind === 'class') counts.classes++;
        else if (node.kind === 'function') counts.functions++;
        else if (node.kind === 'constant') counts.constants++;
        else counts.methods++;
        count(node.children, counts);
    }
}

function sortFolders(folder) {
    const rank = (n) => (n.kind === 'folder' ? 0 : 1);
    folder.children.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
    for (const child of folder.children) if (child.kind === 'folder') sortFolders(child);
}

/** One file: its header comment, then its classes, functions and exported constants in source order */
function readFile(file) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    let ast;
    try {
        ast = espree.parse(code, {
            ecmaVersion: 'latest',
            sourceType: 'module',
            comment: true,
            range: true,
            loc: true,
        });
    } catch (error) {
        throw new Error(`${file}:${error.lineNumber ?? '?'}: ${error.message}`);
    }
    const node = { kind: 'file', name: path.basename(file), path: file };
    const docs = new DocComments(code, ast.comments, ast.body, node.name);
    // Without a comment of its own, the one on its first top-level call (a type registration)
    const firstCall = ast.body.find((st) => st.type === 'ExpressionStatement' && docs.before(st.range[0]));
    const fileDoc = docs.fileDoc ?? (firstCall && docs.before(firstCall.range[0]));
    if (fileDoc) node.doc = fileDoc;

    // Local names exported by a list (export { a, b as c }) or as the default
    const exported = new Set();
    for (const st of ast.body) {
        if (st.type === 'ExportNamedDeclaration' && !st.source)
            for (const s of st.specifiers) exported.add(s.local.name);
        if (st.type === 'ExportDefaultDeclaration' && st.declaration.type === 'Identifier')
            exported.add(st.declaration.name);
    }
    // Top-level functions by name, and those an exported object hands out (PRISM = { boot }): listed under it
    const functions = new Map();
    for (const st of ast.body) {
        const decl = st.type.startsWith('Export') && st.declaration ? st.declaration : st;
        if (decl.type === 'FunctionDeclaration' && decl.id) functions.set(decl.id.name, decl);
        if (decl.type === 'VariableDeclaration') {
            for (const d of decl.declarations)
                if (d.id.type === 'Identifier' && isFunction(d.init)) functions.set(d.id.name, d.init);
        }
    }
    const handedOut = new Set();
    const read = { code, docs, functions, handedOut };

    const members = [];
    for (const st of ast.body) {
        const isExport = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration';
        const decl = isExport ? st.declaration : st;
        if (!decl) continue;
        const docAt = st.range[0];
        if (decl.type === 'FunctionDeclaration') {
            const name = decl.id?.name ?? 'default';
            members.push(readFunction(decl, name, docAt, isExport || exported.has(name), read));
        } else if (decl.type === 'ClassDeclaration') {
            const name = decl.id?.name ?? 'default';
            members.push(readClass(decl, name, docAt, isExport || exported.has(name), read));
        } else if (decl.type === 'VariableDeclaration') {
            decl.declarations.forEach((d, i) => {
                if (d.id.type !== 'Identifier') return;
                const name = d.id.name;
                const pub = isExport || exported.has(name);
                const at = i === 0 ? docAt : d.range[0];
                if (isFunction(d.init)) members.push(readFunction(d.init, name, at, pub, read, d));
                else if (d.init?.type === 'ClassExpression') members.push(readClass(d.init, name, at, pub, read));
                else if (pub) members.push(readConstant(d, name, at, read));
            });
        }
    }
    // A class whose instance is exported (projectManager = new ProjectManager()) is public through it
    for (const m of members) {
        if (m.kind !== 'constant' || !m.instance) continue;
        const cls = members.find((c) => c.kind === 'class' && c.name === m.instance);
        if (cls) delete cls.internal;
    }
    // A function an exported object hands out sits under that object only
    const kept = members.filter((m) => !(m.kind === 'function' && handedOut.has(m.name) && !m.exported));
    for (const m of kept) delete m.exported;
    if (kept.length) node.children = kept;
    return node;
}

function readFunction(fn, name, docAt, pub, { code, docs }, at = fn) {
    const node = { kind: 'function', name, line: at.loc.start.line, params: fn.params.map((p) => param(p, code)) };
    if (fn.async) node.async = true;
    if (fn.generator) node.generator = true;
    if (pub) node.exported = true;
    else node.internal = true;
    const doc = docs.before(docAt);
    if (doc) node.doc = doc;
    return node;
}

function readClass(cls, name, docAt, pub, { code, docs }) {
    const node = { kind: 'class', name, line: cls.loc.start.line };
    if (cls.superClass) node.extends = short(code.slice(...cls.superClass.range));
    if (!pub) node.internal = true;
    const doc = docs.before(docAt);
    if (doc) node.doc = doc;
    const members = [];
    for (const m of cls.body.body) {
        const fn =
            m.type === 'MethodDefinition'
                ? m.value
                : m.type === 'PropertyDefinition' && isFunction(m.value)
                  ? m.value
                  : null;
        if (!fn) continue;
        const memberName = keyName(m.key, m.computed, code);
        const kind =
            m.kind === 'constructor'
                ? 'constructor'
                : m.kind === 'get'
                  ? 'getter'
                  : m.kind === 'set'
                    ? 'setter'
                    : 'method';
        const member = { kind, name: memberName, line: m.loc.start.line, params: fn.params.map((p) => param(p, code)) };
        if (m.static) member.static = true;
        if (fn.async) member.async = true;
        if (fn.generator) member.generator = true;
        if (/^[_#]/.test(memberName)) member.internal = true;
        const memberDoc = docs.before(m.range[0]);
        if (memberDoc) member.doc = memberDoc;
        members.push(member);
    }
    if (members.length) node.children = members;
    return node;
}

/** An exported constant; an object of functions (PRISM = Object.freeze({ boot })) lists them */
function readConstant(d, name, docAt, read) {
    const { code, docs, functions, handedOut } = read;
    const node = { kind: 'constant', name, line: d.loc.start.line, exported: true };
    if (d.init?.type === 'NewExpression' && d.init.callee.type === 'Identifier') node.instance = d.init.callee.name;
    const doc = docs.before(docAt) ?? docs.trailing(d.range[1]);
    if (doc) node.doc = doc;
    const object = objectOf(d.init);
    const members = [];
    for (const p of object?.properties ?? []) {
        if (p.type !== 'Property' || p.computed) continue;
        const memberName = keyName(p.key, false, code);
        if (p.value.type === 'Identifier' && functions.has(p.value.name)) {
            const fn = functions.get(p.value.name);
            handedOut.add(p.value.name);
            // Its doc sits above its own declaration
            members.push(readFunction(fn, memberName, docAtOf(fn, code), true, read));
        } else if (isFunction(p.value)) {
            members.push(readFunction(p.value, memberName, p.range[0], true, read, p));
        }
    }
    for (const m of members) delete m.exported;
    if (members.length) node.children = members;
    return node;
}

// Where a top-level function's statement starts (its doc comment ends right before)
function docAtOf(fn, code) {
    // Back to the start of the line holding `function`/`const`/`export`
    let i = fn.range[0];
    while (i > 0 && code[i - 1] !== '\n') i--;
    return i + (code.slice(i).length - code.slice(i).trimStart().length);
}

function objectOf(init) {
    if (init?.type === 'ObjectExpression') return init;
    const freeze =
        init?.type === 'CallExpression' &&
        init.callee.type === 'MemberExpression' &&
        init.callee.object.name === 'Object' &&
        init.callee.property.name === 'freeze';
    return freeze && init.arguments[0]?.type === 'ObjectExpression' ? init.arguments[0] : null;
}

function keyName(key, computed, code) {
    if (computed) return `[${short(code.slice(...key.range))}]`;
    if (key.type === 'PrivateIdentifier') return `#${key.name}`;
    if (key.type === 'Identifier') return key.name;
    return String(key.value);
}

function param(p, code) {
    switch (p.type) {
        case 'Identifier':
            return p.name;
        case 'AssignmentPattern':
            return `${param(p.left, code)} = ${short(code.slice(...p.right.range))}`;
        case 'RestElement':
            return `...${param(p.argument, code)}`;
        case 'ObjectPattern':
            return `{ ${p.properties
                .map((q) =>
                    q.type === 'RestElement' ? `...${param(q.argument, code)}` : keyName(q.key, q.computed, code)
                )
                .join(', ')} }`;
        case 'ArrayPattern':
            return `[${p.elements.map((e) => (e ? param(e, code) : '')).join(', ')}]`;
        default:
            return short(code.slice(...p.range));
    }
}

/** The comments of a file, read as docs: a /** *\/ block (JSDoc tags parsed), or // lines */
class DocComments {
    constructor(code, comments, body, fileName) {
        this.code = code;
        this.comments = comments;
        this.readHeader(body, fileName);
    }

    /**
     * The file's own comment: the first block before any code but imports.
     * One opening the file also documents the declaration it sits on; one
     * naming the file (`name.js — …`, @module) after imports is the file's only.
     */
    readHeader(body, fileName) {
        const c = this.comments[0];
        const firstCode = body.find((st) => st.type !== 'ImportDeclaration');
        if (!c || c.type !== 'Block' || (firstCode && firstCode.range[0] < c.range[1])) return;
        const opening = this.code.slice(0, c.range[0]).trim() === '';
        const named = new RegExp(`^[\\s*]*(${fileName.replace(/[.]/g, '\\.')}\\b|@module|@file)`).test(c.value);
        if (!opening && !named) return;
        this.fileDoc = readComment(c);
        if (named) this.fileOnly = c;
    }

    /** The comment block right above `at` (on its own lines, no blank line between) */
    before(at) {
        let i = this.lastEndingBefore(at);
        if (i < 0) return null;
        const c = this.comments[i];
        if (c === this.fileOnly || !this.stuck(c, at) || !this.ownLine(c)) return null;
        if (c.type === 'Block') return readComment(c);
        // Consecutive // lines
        const lines = [c];
        while (i > 0) {
            const prev = this.comments[i - 1];
            if (prev.type !== 'Line' || !this.stuck(prev, lines[0].range[0]) || !this.ownLine(prev)) break;
            lines.unshift(prev);
            i--;
        }
        return textDoc(lines.map((l) => l.value.replace(/^ ?/, '')).join('\n'));
    }

    /** A // comment ending the line where `at` is (const X = 1; // what X is) */
    trailing(at) {
        const c = this.comments.find((k) => k.range[0] >= at && !this.code.slice(at, k.range[0]).includes('\n'));
        return c?.type === 'Line' ? textDoc(c.value.trim()) : null;
    }

    lastEndingBefore(at) {
        let lo = 0;
        let hi = this.comments.length - 1;
        let found = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (this.comments[mid].range[1] <= at) {
                found = mid;
                lo = mid + 1;
            } else hi = mid - 1;
        }
        return found;
    }

    // Only white space, and no blank line, between the comment and `at`
    stuck(c, at) {
        const gap = this.code.slice(c.range[1], at);
        return gap.trim() === '' && (gap.match(/\n/g) ?? []).length <= 1;
    }

    // Nothing but white space before the comment on its line
    ownLine(c) {
        const start = this.code.lastIndexOf('\n', c.range[0] - 1) + 1;
        return this.code.slice(start, c.range[0]).trim() === '';
    }
}

function textDoc(text) {
    const trimmed = text.trim();
    return trimmed ? { text: trimmed } : null;
}

function readComment(c) {
    if (c.type !== 'Block') return textDoc(c.value);
    if (!c.value.startsWith('*')) return textDoc(c.value.replace(/^\s*\* ?/gm, ''));
    // JSDoc: the description, then @tags
    const lines = c.value
        .slice(1)
        .split('\n')
        .map((l) => l.replace(/^\s*\*? ?/, '').replace(/\s+$/, ''));
    const description = [];
    const tags = [];
    for (const line of lines) {
        if (/^\s*@\w/.test(line)) tags.push(line.trim());
        else if (tags.length) tags[tags.length - 1] += `\n${line}`;
        else description.push(line);
    }
    const doc = {};
    const text = description.join('\n').trim();
    if (text) doc.text = text;
    for (const raw of tags) {
        const tag = readTag(raw);
        // The description given as a tag; the module's name is its file's
        if (['description', 'desc', 'file', 'fileoverview', 'overview'].includes(tag.tag)) {
            if (tag.rest) doc.text = [doc.text, tag.rest].filter(Boolean).join('\n\n');
        } else if (tag.tag === 'module') continue;
        else if (tag.tag === 'param' || tag.tag === 'arg' || tag.tag === 'argument')
            (doc.params ??= []).push(tag.entry);
        else if (tag.tag === 'property' || tag.tag === 'prop') (doc.properties ??= []).push(tag.entry);
        else if (tag.tag === 'returns' || tag.tag === 'return') doc.returns = tag.entry;
        else (doc.tags ??= []).push({ tag: tag.tag, text: tag.rest });
    }
    return Object.keys(doc).length ? doc : null;
}

// @tag {type} name - text: the type may hold braces ({Object<string, {a: number}>})
function readTag(raw) {
    const tag = /^@(\w+)/.exec(raw)[1];
    let rest = raw.slice(tag.length + 1).trimStart();
    let type;
    if (rest.startsWith('{')) {
        let depth = 0;
        let end = 0;
        for (; end < rest.length; end++) {
            if (rest[end] === '{') depth++;
            else if (rest[end] === '}' && --depth === 0) break;
        }
        type = rest.slice(1, end).replace(/\s+/g, ' ').trim();
        rest = rest.slice(end + 1).trimStart();
    }
    const entry = {};
    if (tag === 'returns' || tag === 'return') {
        if (type) entry.type = type;
        const text = rest.replace(/^[-–—]\s*/, '').trim();
        if (text) entry.text = text;
        return { tag, entry };
    }
    if (['param', 'arg', 'argument', 'property', 'prop'].includes(tag)) {
        const m = /^(\[[^\]]*\]|[^\s]+)\s*(.*)$/s.exec(rest) ?? ['', '', ''];
        let name = m[1];
        if (name.startsWith('[')) {
            const [n, def] = name.slice(1, -1).split('=');
            name = n.trim();
            entry.optional = true;
            if (def !== undefined) entry.default = def.trim();
        }
        entry.name = name;
        if (type) entry.type = type;
        const text = m[2].replace(/^[-–—]\s*/, '').trim();
        if (text) entry.text = text;
        return { tag, entry };
    }
    return { tag, rest: [type && `{${type}}`, rest.trim()].filter(Boolean).join(' ') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const out = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_OUT;
    if (!process.argv[2] && !fs.existsSync(WEBSITE)) {
        console.error(`No website beside this repo (${WEBSITE}): name the output file.`);
        process.exit(1);
    }
    const api = buildTree();
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(api));
    const c = api.counts;
    console.log(
        `${path.relative(ROOT, out)}: ${c.files} files, ${c.classes} classes, ${c.functions} functions, ` +
            `${c.methods} methods, ${c.constants} constants (${api.commit}${api.local ? ' + local changes' : ''}, ` +
            `${Math.round(fs.statSync(out).size / 1024)} KB)`
    );
}
