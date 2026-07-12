/**
 * KEGGRenderer — Renders a KEGG metabolic pathway graph as a 3D scene.
 *
 * Layout:
 *   KEGG 2D X → visual X (horizontal)
 *   KEGG 2D Y → visual Z (depth)
 *   Sub-pathway index → visual Y (vertical layers)
 *
 * Features:
 *   - Manhattan-routed pipes (no diagonals — X, Y, or Z only)
 *   - Per-sub-pathway coloring matching KEGG palette
 *   - Circular sub-pathway detection → ring marker at group location
 */
import * as THREE from 'three';
import { mcInteraction } from '../mc-interaction.js';

// ── KEGG sub-pathway colors ────────────────────────────────────────────────
const KEGG_CAT = {
    '001': 0xE8A0BF, '002': 0x7EC8E3, '003': 0xFFD580,
    '004': 0xC5E1A5, '005': 0xB39DDB, '006': 0xF48FB1,
    '007': 0xFFCC80, '008': 0x80CBC4, '009': 0xA5D6A7,
    '010': 0xFFF59D, '011': 0xEF9A9A, '012': 0x90CAF9,
    '013': 0x80DEEA, '014': 0xCE93D8, '015': 0xFFAB91,
};
function _keggHex(mapId) {
    if (!mapId) return 0xB0C4DE;
    const n = mapId.replace('map', '');
    return KEGG_CAT[n.substring(0, 3)]
        || KEGG_CAT['0' + n.substring(0, 2)]
        || 0xB0C4DE;
}

export class KEGGRenderer {
    constructor() {
        this.cubesGroup = null;
        this.pipesGroup = null;
        this.ringsGroup = null;
    }

    build(graph, scene) {
        this.dispose();
        const { nodes, edges, subPathways } = graph;
        if (!nodes.size) return null;

        const bounds = _bounds(nodes);
        const S = 100;

        const rectCol = {};
        if (subPathways) for (const r of subPathways) rectCol[r.id] = _keggHex(r.id);

        const nodeArr = [...nodes.values()];
        const count = nodeArr.length;

        // ── Phase 1: scene positions ───────────────────────────────────
        const posMap = new Map();
        for (const n of nodeArr) {
            const [px, py, pz] = _norm(n, bounds, S);
            posMap.set(n.id, { sx: py, sy: pz, sz: px });
        }

        // ── Phase 2: compound cubes ────────────────────────────────────
        this.cubesGroup = new THREE.Group();
        this.cubesGroup.name = 'kegg-cubes';

        const geo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
        const mat = new THREE.MeshBasicMaterial({
            transparent: true, opacity: 0.85,
            side: THREE.DoubleSide, depthWrite: false
        });
        mat.onBeforeCompile = _patchOpacity;

        const im = new THREE.InstancedMesh(geo, mat, count);
        im.frustumCulled = false;
        im.renderOrder = 2;
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.instanceColor = new THREE.InstancedBufferAttribute(
            new Float32Array(count * 3), 3);
        im.geometry.setAttribute('instancedOpacity',
            new THREE.InstancedBufferAttribute(new Float32Array(count).fill(1.0), 1));

        const rxIdList = new Array(count);
        const basePos = new Array(count);
        const names = {};
        const dummy = new THREE.Object3D();
        const col = new THREE.Color();

        for (let i = 0; i < count; i++) {
            const n = nodeArr[i];
            const p = posMap.get(n.id);
            dummy.position.set(p.sx, p.sy, p.sz);
            dummy.updateMatrix();
            im.setMatrixAt(i, dummy.matrix);
            col.setHex(rectCol[n.subPathway] || 0xB0C4DE);
            im.setColorAt(i, col);
            rxIdList[i] = n.id;
            basePos[i] = { x: p.sx, y: p.sy, z: p.sz };
            names[n.id] = n.name;
        }

        im.instanceMatrix.needsUpdate = true;
        im.instanceColor.needsUpdate = true;
        Object.assign(im.userData, {
            rxIdList, compoundIds: rxIdList,
            basePositions: basePos, isKegg: true, keggNames: names
        });
        this.cubesGroup.add(im);
        scene.add(this.cubesGroup);

        // ── Phase 3: Manhattan-routed pipes (plain LineSegments) ───────
        this.pipesGroup = new THREE.Group();
        this.pipesGroup.name = 'kegg-pipes';

        const verts = [];
        const vertColors = [];
        let edgeCount = 0;
        const fc = new THREE.Color(), tc = new THREE.Color(), mc = new THREE.Color();

        for (const e of edges) {
            const fp = posMap.get(e.from), tp = posMap.get(e.to);
            if (!fp || !tp) continue;

            const fN = nodes.get(e.from), tN = nodes.get(e.to);
            fc.setHex(rectCol[fN?.subPathway] || 0xB0C4DE);
            tc.setHex(rectCol[tN?.subPathway] || 0xB0C4DE);

            // Manhattan route: Z (KEGG X) → X (KEGG Y) → Y (vertical)
            const ax = fp.sx, ay = fp.sy, az = fp.sz;
            const bx = tp.sx, by = tp.sy, bz = tp.sz;

            const legs = [];
            if (Math.abs(az - bz) > 0.01)
                legs.push(ax, ay, az, ax, ay, bz);
            if (Math.abs(ax - bx) > 0.01)
                legs.push(ax, ay, bz, bx, ay, bz);
            if (Math.abs(ay - by) > 0.01)
                legs.push(bx, ay, bz, bx, by, bz);

            if (!legs.length) continue;

            const nSegs = legs.length / 6;
            for (let li = 0; li < nSegs; li++) {
                const off = li * 6;
                verts.push(legs[off], legs[off+1], legs[off+2],
                           legs[off+3], legs[off+4], legs[off+5]);
                const t = nSegs === 1 ? 0.5 : li / (nSegs - 1);
                mc.copy(fc).lerp(tc, t);
                vertColors.push(mc.r, mc.g, mc.b, mc.r, mc.g, mc.b);
            }
            edgeCount++;
        }

        console.info(`[KEGGRenderer] ${count} cubes, ${edgeCount} edges, ${verts.length / 6} pipe segments`);

        if (verts.length) {
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
            g.setAttribute('color', new THREE.Float32BufferAttribute(vertColors, 3));
            const pipeMat = new THREE.LineBasicMaterial({
                vertexColors: true,
                transparent: true,
                opacity: 0.5,
                depthWrite: false
            });
            const lines = new THREE.LineSegments(g, pipeMat);
            lines.userData.isKegg = true;
            this.pipesGroup.add(lines);
        }
        scene.add(this.pipesGroup);

        // ── Phase 4: detect circular sub-pathways → ring markers ──────
        this.ringsGroup = new THREE.Group();
        this.ringsGroup.name = 'kegg-rings';
        _buildRings(nodeArr, posMap, rectCol, bounds, S, this.ringsGroup);
        scene.add(this.ringsGroup);

        // ── Register with mcInteraction ────────────────────────────────
        mcInteraction.registerScene('kegg', {
            cubes: this.cubesGroup,
            lines: this.pipesGroup,
            idField: 'compoundIds'
        });

        const box = new THREE.Box3().setFromObject(this.cubesGroup);
        return box.getCenter(new THREE.Vector3());
    }

    dispose() {
        mcInteraction.unregisterScene('kegg');
        for (const grp of [this.cubesGroup, this.pipesGroup, this.ringsGroup]) {
            if (!grp) continue;
            grp.parent?.remove(grp);
            grp.traverse(o => {
                o.geometry?.dispose();
                const m = o.material;
                if (m) (Array.isArray(m) ? m : [m]).forEach(x => x.dispose());
            });
        }
        this.cubesGroup = null;
        this.pipesGroup = null;
        this.ringsGroup = null;
    }
}

// ── Ring markers for circular sub-pathways ─────────────────────────────────
function _buildRings(nodeArr, posMap, rectCol, bounds, S, group) {
    // Group nodes by sub-pathway
    const spGroups = new Map();
    for (const n of nodeArr) {
        if (!n.subPathway) continue;
        if (!spGroups.has(n.subPathway)) spGroups.set(n.subPathway, []);
        spGroups.get(n.subPathway).push(n);
    }

    for (const [spId, members] of spGroups) {
        if (members.length < 6) continue;

        // Centroid in KEGG 2D
        let cx = 0, cy = 0;
        for (const n of members) { cx += n.x; cy += n.y; }
        cx /= members.length;
        cy /= members.length;

        // Distance distribution from centroid
        const dists = members.map(n =>
            Math.sqrt((n.x - cx) ** 2 + (n.y - cy) ** 2));
        const mean = dists.reduce((s, d) => s + d, 0) / dists.length;
        if (mean < 30) continue;

        const variance = dists.reduce((s, d) => s + (d - mean) ** 2, 0) / dists.length;
        const cv = Math.sqrt(variance) / mean;
        if (cv >= 0.36) continue;

        // Circular group detected — draw a ring at group center + Y layer
        console.info(`[KEGG] Ring for ${spId} (${members.length} nodes, CV=${cv.toFixed(2)})`);

        // Ring radius in scene units
        const rangeX = (bounds.x1 - bounds.x0) || 1;
        const R = (mean / rangeX) * S * 0.55;

        // Group center in scene coords
        const ref = posMap.get(members[0].id);
        const centerY = ref.sy; // all same sub-pathway → same Y
        const centerSZ = ((cx - bounds.x0) / rangeX) * S;
        const rangeY = (bounds.y1 - bounds.y0) || 1;
        const centerSX = ((cy - bounds.y0) / rangeY) * S;

        // Build ring as a circular THREE.Line in the horizontal plane (XZ)
        const ringPts = [];
        const SEGS = 48;
        for (let i = 0; i <= SEGS; i++) {
            const a = (i / SEGS) * Math.PI * 2;
            // Ring in scene coords: scene X = depth, scene Z = horizontal
            // XZ plane at Y = centerY
            ringPts.push(new THREE.Vector3(
                centerSX + R * Math.sin(a),
                centerY,
                centerSZ + R * Math.cos(a)
            ));
        }

        const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
        const hex = rectCol[spId] || 0xB0C4DE;
        const ringMat = new THREE.LineBasicMaterial({
            color: hex,
            transparent: true,
            opacity: 0.7,
            depthWrite: false,
            linewidth: 1
        });
        const ring = new THREE.Line(ringGeo, ringMat);
        ring.renderOrder = 3;
        group.add(ring);
    }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function _bounds(nodes) {
    let x0 = Infinity, x1 = -Infinity,
        y0 = Infinity, y1 = -Infinity,
        z0 = Infinity, z1 = -Infinity;
    for (const n of nodes.values()) {
        if (n.x < x0) x0 = n.x; if (n.x > x1) x1 = n.x;
        if (n.y < y0) y0 = n.y; if (n.y > y1) y1 = n.y;
        if (n.z < z0) z0 = n.z; if (n.z > z1) z1 = n.z;
    }
    return { x0, x1, y0, y1, z0, z1 };
}

function _norm(node, b, s) {
    return [
        ((node.x - b.x0) / ((b.x1 - b.x0) || 1)) * s,
        ((node.y - b.y0) / ((b.y1 - b.y0) || 1)) * s,
        ((node.z - b.z0) / ((b.z1 - b.z0) || 1)) * s * 0.6
    ];
}

function _patchOpacity(shader) {
    shader.vertexShader = shader.vertexShader
        .replace('#include <common>',
            '#include <common>\nattribute float instancedOpacity;\nvarying float vIO;\n')
        .replace('#include <begin_vertex>',
            '#include <begin_vertex>\nvIO = instancedOpacity;\n');
    shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>',
            '#include <common>\nvarying float vIO;\n')
        .replace('#include <dithering_fragment>',
            'gl_FragColor.a *= vIO;\n#include <dithering_fragment>\n');
}
