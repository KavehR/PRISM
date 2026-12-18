#!/usr/bin/env node
/**
 * tools/release-package.mjs - PRISM's release copy, made from the last commit: the npm package (npx ciesm-prism)
 * and the Docker image's build folder.
 *
 *   node tools/release-package.mjs [--out dist] [--name ciesm-prism] [--no-pack]
 *
 * The copy comes from `git archive HEAD`: no untracked, ignored or uncommitted file can enter it. It leaves out
 * what only development needs (tests, tools, docs, the agents' and linters' settings), carries src/version.json
 * (PRISM v1.0.<build>, the package's version too) and a package.json for npm. `npm pack` then writes
 * <out>/<name>-<version>.tgz, checked to hold every file of the copy; <out>/prism is the Docker build folder
 * (`docker build -t prism <out>/prism`). Nothing is published.
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { versionOf } from './version.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Development only: not in the package nor in the image
const DEV = [
    'tests',
    'tools',
    'docs',
    '.claude',
    'CLAUDE.md',
    'CONTRIBUTING.md',
    '.eslintrc.json',
    '.prettierrc.json',
    '.prettierignore',
    '.mcp.json',
    '.gitattributes',
    '.gitignore',
    'playwright.config.mjs',
    'playwright.stress.config.mjs',
    'package-lock.json',
    'bake_world_data.cjs',
];

function arg(name, fallback) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : fallback;
}

/** Every file under dir, as paths relative to it with / */
function filesIn(dir, base = dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) filesIn(full, base, out);
        else out.push(path.relative(base, full).split(path.sep).join('/'));
    }
    return out;
}

function main() {
    const out = path.resolve(ROOT, arg('--out', 'dist'));
    const name = arg('--name', 'ciesm-prism');
    const dir = path.join(out, 'prism');
    const version = versionOf();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });

    // The last commit's files, as git holds them
    const tar = execFileSync('git', ['archive', '--format=tar', 'HEAD'], { cwd: ROOT, maxBuffer: 1 << 30 });
    const untar = spawnSync('tar', ['-x', '-f', '-'], { cwd: dir, input: tar, maxBuffer: 1 << 30 });
    if (untar.status !== 0) throw new Error(`tar: ${untar.stderr}`);
    for (const p of DEV) fs.rmSync(path.join(dir, p), { recursive: true, force: true });
    // A vendored library's own ignore files would make npm leave out files PRISM loads
    for (const file of filesIn(dir)) {
        if (/(^|\/)\.(npmignore|gitignore)$/.test(file)) fs.rmSync(path.join(dir, file));
    }

    fs.writeFileSync(path.join(dir, 'src', 'version.json'), `${JSON.stringify(version, null, 4)}\n`);
    const repo = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const manifest = {
        name,
        version: version.version,
        description:
            'PRISM: ocean and Earth data in one interactive 3-D view, in the web browser. Run it with npx ' +
            `${name}, or copy it to any web server.`,
        keywords: [
            'ocean',
            'oceanography',
            'bathymetry',
            'geoscience',
            'visualization',
            'webgl',
            'three.js',
            'gis',
            'ciesm',
        ],
        homepage: 'https://prism.ciesm.org/app/',
        repository: { type: 'git', url: 'git+https://github.com/KavehR/PRISM.git' },
        license: repo.license || 'MIT',
        // No parentheses: npm reads them as the author's web address, in a string or an object's name alike
        author:
            'Kaveh Rassoulzadegan, International Commission for the Scientific Exploration of the Mediterranean Sea, ' +
            'CIESM Monaco - Paris',
        type: 'module',
        bin: { [name]: 'bin/prism.mjs' },
        engines: { node: '>=18' },
    };
    fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    fs.writeFileSync(
        path.join(dir, '.npmignore'),
        '# Everything in this folder is the package (tools/release-package.mjs)\n'
    );

    const files = filesIn(dir).filter((f) => f !== '.npmignore');
    const bytes = files.reduce((sum, f) => sum + fs.statSync(path.join(dir, f)).size, 0);
    console.log(
        `PRISM v${version.version} (${version.commit}): ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB in ${dir}`
    );
    if (process.argv.includes('--no-pack')) return;

    // npm pack (npm is a .cmd on Windows: one command line through the shell, the folder quoted)
    const packed = spawnSync(`npm pack --json --pack-destination "${out}"`, {
        cwd: dir,
        shell: true,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
    });
    if (packed.status !== 0) throw new Error(`npm pack: ${packed.stderr}`);
    const info = JSON.parse(packed.stdout.slice(packed.stdout.indexOf('[')))[0];
    const inPackage = new Set(info.files.map((f) => f.path));
    const missing = files.filter((f) => !inPackage.has(f));
    if (missing.length) throw new Error(`npm left out ${missing.length} files: ${missing.slice(0, 10).join(', ')}`);
    console.log(
        `${path.join(out, info.filename)}: ${info.entryCount} files, ${(info.size / 1e6).toFixed(1)} MB packed, ` +
            `${(info.unpackedSize / 1e6).toFixed(1)} MB unpacked`
    );
}

main();
