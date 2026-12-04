#!/usr/bin/env node
/**
 * bin/prism.mjs - PRISM's command (the npm package's, run by npx): serves this copy of PRISM on the computer, or
 * copies it into a folder for a web server. Node's own modules only.
 *
 *   npx prism-ciesm [serve] [--port 8080] [--host localhost] [--open]
 *   npx prism-ciesm copy <folder>
 *
 * The server answers as the install's .htaccess rules do (no-cache, ETag, byte ranges, the data's cross-origin
 * header); it runs no PHP: the optional api/ scripts need a web server with PHP (Apache, or the Docker image).
 *
 * @license MIT
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = 8080;
const INDEX = ['prism-app.html', 'index.html'];
// The package's own files: neither served nor copied
const PACKAGE_ONLY = new Set(['bin', 'node_modules', 'package.json', '.npmignore']);

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.prism': 'application/json; charset=utf-8',
    '.geojson': 'application/geo+json; charset=utf-8',
    '.glsl': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.wasm': 'application/wasm',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
};

/** PRISM's version: the copy's src/version.json, else the package's */
export function version() {
    for (const file of ['src/version.json', 'package.json']) {
        try {
            const v = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')).version;
            if (v) return v;
        } catch {
            // not in this copy
        }
    }
    return 'unknown';
}

const HELP = `PRISM ${version()}: ocean and Earth data in one interactive 3-D view

Usage:
  prism-ciesm [serve] [--port <n>] [--host <name>] [--open]
      Serves PRISM on this computer (http://localhost:8080/ by default).
      --port  the port (8080 by default; the next free one when it is taken)
      --host  the address to listen on (localhost by default; 0.0.0.0 for the local network)
      --open  opens PRISM in the default browser
  prism-ciesm copy <folder>
      Copies PRISM into a new or empty <folder>, for Apache, nginx, IIS or another web server.
  prism-ciesm --version | --help

The heavy data (terrain tiles, volumes, tracks) streams from prism.ciesm.org: an internet connection is needed.
The optional scripts in api/ need a web server with PHP.`;

/**
 * The file a request names, or null: decoded, inside the copy, no hidden or package file
 * @param {string} pathname - The request's path (still URL-encoded)
 * @returns {string|null}
 */
export function fileFor(pathname) {
    let p;
    try {
        p = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    if (p.includes('\0') || p.includes('\\')) return null;
    const parts = p.split('/').filter(Boolean);
    if (parts.some((part) => part === '..' || part.startsWith('.'))) return null;
    if (parts.length && PACKAGE_ONLY.has(parts[0])) return null;
    const file = path.resolve(ROOT, ...parts);
    return file === ROOT || file.startsWith(ROOT + path.sep) ? file : null;
}

function send(res, status, text, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
    res.end(text);
}

/** One request: GET or HEAD of a file of the copy */
export async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD')
        return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    const url = new URL(req.url, 'http://localhost');
    let file = fileFor(url.pathname);
    if (!file) return send(res, 404, 'Not found');
    if (/\.php$/i.test(file)) {
        return send(
            res,
            501,
            'This server runs no PHP: the scripts in api/ need a web server with PHP (or the Docker image).'
        );
    }
    let stat;
    try {
        stat = await fs.promises.stat(file);
    } catch {
        return send(res, 404, 'Not found');
    }
    if (stat.isDirectory()) {
        if (!url.pathname.endsWith('/')) {
            res.writeHead(301, { Location: `${url.pathname}/${url.search}` });
            return res.end();
        }
        const index = INDEX.map((name) => path.join(file, name)).find((f) => fs.existsSync(f));
        if (!index) return send(res, 404, 'Not found');
        file = index;
        stat = await fs.promises.stat(file);
    }
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ETag: etag,
        'Last-Modified': stat.mtime.toUTCString(),
        'Accept-Ranges': 'bytes',
    };
    // As data/.htaccess: another install may read this copy's data
    if (url.pathname.startsWith('/data/')) {
        headers['Access-Control-Allow-Origin'] = '*';
        headers['Access-Control-Allow-Headers'] = 'Range';
    }
    if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        return res.end();
    }
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range.trim());
    if (range && (range[1] || range[2])) {
        if (range[1]) {
            start = Number(range[1]);
            end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
        } else {
            start = Math.max(0, stat.size - Number(range[2]));
        }
        if (start > end || start >= stat.size) {
            return send(res, 416, 'Range not satisfiable', { 'Content-Range': `bytes */${stat.size}` });
        }
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    }
    headers['Content-Length'] = String(Math.max(0, end - start + 1));
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || stat.size === 0) return res.end();
    fs.createReadStream(file, { start, end })
        .on('error', () => res.destroy())
        .pipe(res);
}

function openBrowser(url) {
    const [cmd, args] =
        process.platform === 'win32'
            ? ['cmd', ['/c', 'start', '', url]]
            : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
    try {
        spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
    } catch {
        // no browser to open: the address is printed
    }
}

/** Serves the copy until Ctrl+C; a taken port moves to the next one unless --port named it */
export function serve({ port = DEFAULT_PORT, host = 'localhost', open = false, portGiven = false } = {}) {
    const server = http.createServer((req, res) => {
        handle(req, res).catch(() => {
            if (res.headersSent) res.destroy();
            else send(res, 500, 'Server error');
        });
    });
    let tries = 0;
    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE' && !portGiven && tries < 20) {
            tries += 1;
            server.listen(port + tries, host);
            return;
        }
        console.error(`PRISM: cannot listen on ${host}:${port + tries} (${err.code})`);
        process.exit(1);
    });
    server.on('listening', () => {
        const { port: bound } = server.address();
        const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
        const url = `http://${shown}:${bound}/`;
        console.log(`PRISM ${version()} at ${url}  (Ctrl+C to stop)`);
        if (open) openBrowser(url);
    });
    server.listen(port, host);
    return server;
}

/**
 * Copies a PRISM, without the package's own files, into a new or empty folder
 * @param {string} dest - The folder
 * @param {string} [from] - The PRISM copied: this one (an npm package holds no heavy data; a working folder may)
 * @returns {string} The folder, resolved
 */
export function copy(dest, from = ROOT) {
    const target = path.resolve(dest);
    if (target === from || target.startsWith(from + path.sep)) throw new Error('choose a folder outside PRISM itself');
    if (fs.existsSync(target) && fs.readdirSync(target).length) {
        throw new Error(`${target} is not empty: choose a new or empty folder`);
    }
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(from)) {
        if (PACKAGE_ONLY.has(name)) continue;
        fs.cpSync(path.join(from, name), path.join(target, name), { recursive: true });
    }
    return target;
}

function main(argv) {
    const args = [...argv];
    if (args.includes('--help') || args.includes('-h')) return console.log(HELP);
    if (args.includes('--version') || args.includes('-v')) return console.log(version());
    const command = args[0] && !args[0].startsWith('-') ? args.shift() : 'serve';
    if (command === 'copy') {
        if (!args[0]) throw new Error('copy needs a folder: prism-ciesm copy <folder>');
        const target = copy(args[0]);
        console.log(`PRISM ${version()} copied to ${target}`);
        console.log('Serve that folder with any web server and open prism-app.html.');
        return;
    }
    if (command !== 'serve') throw new Error(`unknown command "${command}": see prism-ciesm --help`);
    const value = (name) => {
        const i = args.indexOf(name);
        return i >= 0 ? args[i + 1] : undefined;
    };
    const port = value('--port');
    if (port !== undefined && !(Number(port) > 0 && Number(port) < 65536))
        throw new Error(`--port ${port}: not a port`);
    serve({
        port: port === undefined ? DEFAULT_PORT : Number(port),
        portGiven: port !== undefined,
        host: value('--host') || 'localhost',
        open: args.includes('--open'),
    });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
    try {
        main(process.argv.slice(2));
    } catch (err) {
        console.error(`PRISM: ${err.message}`);
        process.exit(1);
    }
}
