#!/usr/bin/env node
/**
 * Build kegg_mega_graph.json by fetching all metabolic KEGG pathway confs.
 * Run:    node plugins/metacube/tools/build_mega_graph.mjs
 * Output: plugins/metacube/data/kegg_mega_graph.json
 *
 * Same logic as MegaGraphBuilder (browser) but fetches directly from
 * rest.kegg.jp (no CORS proxy needed in Node).
 */
import { readFileSync, writeFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const METABOLIC_PREFIX_RE = /^(00|01[0-3])/;
const BATCH_SIZE = 5;
const BATCH_DELAY = 200;
const KEGG_REST = 'https://rest.kegg.jp';

// ── Load pathway index ──────────────────────────────────────────────────────
const pathways = JSON.parse(readFileSync(join(ROOT, 'data/kegg_pathways.json'), 'utf-8'));
const mapIds = Object.keys(pathways)
    .filter(id => METABOLIC_PREFIX_RE.test(id))
    .map(id => 'map' + id);

console.log(`[MegaGraphBuilder] ${mapIds.length} metabolic maps to fetch`);

// ── Minimal conf parser (same logic as KEGGLoader) ──────────────────────────

function nearest(nodes, x, y, maxDist) {
    let best = null, bestD = maxDist * maxDist;
    for (const n of nodes) {
        const dx = n.x - x, dy = n.y - y;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = n; }
    }
    return best;
}

function parseConf(text, mapId) {
    if (!text) return null;

    const nodes = new Map();
    const nodeRe = /(?:filled_circ|circ)\s+\((\d+),(\d+)\)\s+\d+\s+\S+\s+(C\d{5}|G\d{5})\s*(?:\((.+)\))?/g;
    let m;
    while ((m = nodeRe.exec(text)) !== null) {
        if (!nodes.has(m[3])) {
            nodes.set(m[3], { id: m[3], name: m[4] || m[3], x: +m[1], y: +m[2] });
        }
    }
    if (!nodes.size) return null;

    const nodeArr = [...nodes.values()];
    const edges = [];
    for (const raw of text.split('\n')) {
        // Overview maps: reaction edges as polylines
        if (raw.startsWith('line ')) {
            const coordMatch = raw.match(/^line\s+\(([^)]+)\)/);
            if (!coordMatch) continue;
            const coords = coordMatch[1].split(',').map(Number);
            if (coords.length < 4) continue;

            const x0 = coords[0], y0 = coords[1];
            const x1 = coords[coords.length - 2], y1 = coords[coords.length - 1];
            const from = nearest(nodeArr, x0, y0, 30);
            const to = nearest(nodeArr, x1, y1, 30);
            if (!from || !to || from.id === to.id) continue;

            const urlMatch = raw.match(/www_bget\?([^\s]+)/);
            const label = urlMatch ? urlMatch[1] : '';
            const rxMatches = [...label.matchAll(/R\d{5}/g)].map(rm => rm[0]);
            const parts = raw.split('\t');
            const name = parts.length >= 3 ? parts[2].trim() : (rxMatches[0] || null);

            for (const rid of rxMatches) {
                edges.push({ reactionId: rid, from: from.id, to: to.id, name });
            }
        }
        // Individual pathway maps: enzyme/reaction boxes as rects
        else if (raw.startsWith('rect ')) {
            const rxMatches = [...raw.matchAll(/R\d{5}/g)].map(rm => rm[0]);
            if (!rxMatches.length) continue;

            const rectMatch = raw.match(/^rect\s+\((\d+),(\d+)\)\s+\((\d+),(\d+)\)/);
            if (!rectMatch) continue;
            const cx = (+rectMatch[1] + +rectMatch[3]) / 2;
            const cy = (+rectMatch[2] + +rectMatch[4]) / 2;

            // Find 2 nearest compounds to the rect center (substrate + product)
            const n1 = nearest(nodeArr, cx, cy, 200);
            if (!n1) continue;
            const filtered = nodeArr.filter(n => n.id !== n1.id);
            const n2 = nearest(filtered, cx, cy, 200);
            if (!n2) continue;

            const parts = raw.split('\t');
            const name = parts.length >= 3 ? parts[2].trim() : (rxMatches[0] || null);

            for (const rid of rxMatches) {
                edges.push({ reactionId: rid, from: n1.id, to: n2.id, name });
            }
        }
    }

    return { mapId, nodes, edges };
}

// ── Merge into mega-graph ───────────────────────────────────────────────────
const compounds = {};
const reactions = {};
let succeeded = 0;

function mergeGraph(graph) {
    const mapId = graph.mapId;
    for (const [cId, node] of graph.nodes) {
        if (!compounds[cId]) compounds[cId] = { name: node.name || cId, pathways: [] };
        const c = compounds[cId];
        if (!c.pathways.includes(mapId)) c.pathways.push(mapId);
        if (node.name && c.name === cId) c.name = node.name;
    }
    for (const edge of graph.edges) {
        if (!edge.reactionId) continue;
        const rId = edge.reactionId;
        if (!reactions[rId]) {
            reactions[rId] = { name: edge.name || rId, substrates: [], products: [], pathways: [] };
        }
        const r = reactions[rId];
        if (!r.substrates.includes(edge.from)) r.substrates.push(edge.from);
        if (!r.products.includes(edge.to)) r.products.push(edge.to);
        if (!r.pathways.includes(mapId)) r.pathways.push(mapId);
        if (edge.name && r.name === rId) r.name = edge.name;
    }
}

async function fetchConf(mapId) {
    try {
        const resp = await fetch(`${KEGG_REST}/get/${mapId}/conf`);
        if (!resp.ok) return null;
        return await resp.text();
    } catch (e) {
        return null;
    }
}

// ── Fetch in batches ────────────────────────────────────────────────────────
for (let i = 0; i < mapIds.length; i += BATCH_SIZE) {
    const batch = mapIds.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(
        batch.map(async mapId => {
            const text = await fetchConf(mapId);
            return text ? parseConf(text, mapId) : null;
        })
    );

    for (let j = 0; j < results.length; j++) {
        const done = i + j + 1;
        const mapId = batch[j];
        if (results[j].status === 'fulfilled' && results[j].value) {
            mergeGraph(results[j].value);
            succeeded++;
        }
        process.stdout.write(`\r  [${done}/${mapIds.length}] ${mapId}`);
    }

    if (i + BATCH_SIZE < mapIds.length) {
        await new Promise(r => setTimeout(r, BATCH_DELAY));
    }
}

console.log('');

const megaGraph = {
    version: 1,
    builtAt: Date.now(),
    mapCount: succeeded,
    compounds,
    reactions
};

const json = JSON.stringify(megaGraph);
const outPath = join(ROOT, 'data/kegg_mega_graph.json');
writeFileSync(outPath, json);

const rxCount = Object.keys(reactions).length;
const cmpCount = Object.keys(compounds).length;
const sizeMB = (Buffer.byteLength(json) / 1024 / 1024).toFixed(1);

console.log(`[MegaGraphBuilder] Done: ${succeeded}/${mapIds.length} maps`);
console.log(`  ${rxCount} reactions, ${cmpCount} compounds`);
console.log(`  Written to data/kegg_mega_graph.json (${sizeMB} MB)`);
