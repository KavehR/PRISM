#!/usr/bin/env node
/**
 * version.mjs - PRISM's version from git, written into src/version.json for
 * the pages (src/app/version.js reads it at their start). The version is
 * MAJOR.MINOR.BUILD (Kaveh 2026-11-29, "Every commit", "Your word"):
 * MAJOR.MINOR = PRISM_VERSION (src/app/version.js), raised by hand; BUILD =
 * the commits on master since the first (git rev-list --count HEAD), never
 * reset: one number names one commit. The file is not tracked (.gitignore):
 * git writes it here after each commit, checkout, merge or rewrite (the
 * hooks --install writes), the server after each deploy (its post-receive
 * hook runs this with --git-dir).
 *
 * Usage: node tools/version.mjs [--git-dir <repository>] [--install]
 *
 * @license MIT
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PRISM_VERSION, VERSION_FORMAT } from '../src/app/version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where the pages read it */
export const VERSION_FILE = path.join(ROOT, 'src', 'version.json');

/** The hooks that change the commit checked out */
const HOOKS = ['post-commit', 'post-checkout', 'post-merge', 'post-rewrite'];
const HOOK_MARK = '# PRISM: src/version.json from git (tools/version.mjs)';

const git = (args, gitDir) =>
    execFileSync('git', [...(gitDir ? ['--git-dir', gitDir] : []), ...args], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();

/**
 * @param {string} [gitDir] - The repository, when not the working tree's own (the server's bare one)
 * @returns {{format: string, version: string, release: string, build: number, commit: string, date: string}}
 */
export function versionOf(gitDir) {
    const build = Number(git(['rev-list', '--count', 'HEAD'], gitDir));
    const [commit, date] = git(['log', '-1', '--format=%h %ci'], gitDir).split(' ');
    return {
        format: VERSION_FORMAT,
        version: `${PRISM_VERSION}.${build}`,
        release: PRISM_VERSION,
        build,
        commit,
        date,
    };
}

/** Writes src/version.json when it changes; @returns {Object} the version */
export function writeVersion(gitDir) {
    const version = versionOf(gitDir);
    const text = `${JSON.stringify(version, null, 4)}\n`;
    const old = fs.existsSync(VERSION_FILE) ? fs.readFileSync(VERSION_FILE, 'utf8') : '';
    if (old !== text) fs.writeFileSync(VERSION_FILE, text);
    return version;
}

/** Writes the hooks that keep src/version.json current (never over another hook) */
function installHooks() {
    const dir = path.resolve(ROOT, git(['rev-parse', '--git-path', 'hooks']));
    fs.mkdirSync(dir, { recursive: true });
    for (const name of HOOKS) {
        const file = path.join(dir, name);
        if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(HOOK_MARK)) {
            console.error(`${file} is another hook: left as it is (add "node tools/version.mjs" to it)`);
            continue;
        }
        fs.writeFileSync(file, `#!/bin/sh\n${HOOK_MARK}\nnode tools/version.mjs > /dev/null 2>&1 || true\n`, {
            mode: 0o755,
        });
    }
    console.log(`git hooks written in ${dir}: ${HOOKS.join(', ')}`);
}

function main() {
    const args = process.argv.slice(2);
    if (args.includes('--install')) installHooks();
    const i = args.indexOf('--git-dir');
    const version = writeVersion(i >= 0 ? path.resolve(args[i + 1]) : undefined);
    console.log(`PRISM v${version.version} (${version.commit}, ${version.date})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
