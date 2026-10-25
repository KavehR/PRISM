/**
 * NetworkRenderer — Generic 3D network renderer for SON visualization.
 *
 * Accepts any normalized graph:
 *   { nodes: Map<id, {id, name, x, y, z?, category?}>,
 *     edges: [{from, to, reactionId?, name?}],
 *     subPathways?: [...], categories?: Map }
 *
 * Layout: 2D X→visual X, 2D Y→visual Z, category index→visual Y.
 * Pipes: Manhattan-routed with smooth Bezier-filleted corners.
 */
import * as THREE from 'three';
import { mcInteraction } from '../mc-interaction.js';
import { MC } from '../MGS.2.state.js';
import { projectManager } from '../../../src/project/ProjectManager.js';

const DEFAULT_NODE_COLOR = 0xB0C4DE;

export class NetworkRenderer {
    /**
     * @param {Object} [categoryColors={}] - { categoryName: hexColor }
     * @param {number} [defaultColor=0xB0C4DE]
     */
    constructor(categoryColors = {}, defaultColor = DEFAULT_NODE_COLOR) {
        this._categoryColors = categoryColors;
        this._defaultColor = defaultColor;
        this.cubesGroup = null;
        this.pipesGroup = null;
        this.cyclesGroup = null;
    }

    build(graph, scene, { skipLayout = false } = {}) {
        this.dispose();
        const { nodes, edges } = graph;
        if (!nodes.size) return null;

        const bounds = _bounds(nodes);
        const S = 100;
        const catColors = this._categoryColors;
        const defColor = this._defaultColor;

        const _colorOf = (node) => {
            const cat = node?.category;
            return (cat && catColors[cat]) || defColor;
        };

        const nodeArr = [...nodes.values()];
        const count = nodeArr.length;

        // ── Scene positions ─────────────────────────────────────────────
        const posMap = new Map();
        for (const n of nodeArr) {
            const [px, py, pz] = _norm(n, bounds, S);
            posMap.set(n.id, { sx: py, sy: pz, sz: px });
        }

        if (!skipLayout) {
            _springLayout(nodeArr, edges, posMap, this.constructor.name);
        }

        // ── Node cubes ──────────────────────────────────────────────────
        this.cubesGroup = new THREE.Group();
        this.cubesGroup.name = 'network-cubes';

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
        im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
        im.geometry.setAttribute('instancedOpacity',
            new THREE.InstancedBufferAttribute(new Float32Array(count).fill(1.0), 1));

        const idList = new Array(count);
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
            col.setHex(_colorOf(n));
            im.setColorAt(i, col);
            idList[i] = n.id;
            basePos[i] = { x: p.sx, y: p.sy, z: p.sz };
            names[n.id] = n.name;
        }

        im.instanceMatrix.needsUpdate = true;
        im.instanceColor.needsUpdate = true;
        Object.assign(im.userData, {
            rxIdList: idList, compoundIds: idList,
            basePositions: basePos, isKegg: true, keggNames: names,
            keggCategories: Object.fromEntries(
                nodeArr.map(n => [n.id, n.category || '']))
        });
        this.cubesGroup.add(im);
        scene.add(this.cubesGroup);

        // ── Manhattan pipes ─────────────────────────────────────────────
        this.pipesGroup = new THREE.Group();
        this.pipesGroup.name = 'network-pipes';

        const verts = [];
        const vertColors = [];
        const segCats = [];
        let edgeCount = 0;
        const fc = new THREE.Color(), tc = new THREE.Color(), mc = new THREE.Color();

        for (const e of edges) {
            const fp = posMap.get(e.from), tp = posMap.get(e.to);
            if (!fp || !tp) continue;

            const fN = nodes.get(e.from), tN = nodes.get(e.to);
            fc.setHex(_colorOf(fN));
            tc.setHex(_colorOf(tN));
            const fCat = fN?.category, tCat = tN?.category;
            const eCat = (fCat && fCat === tCat) ? fCat : (fCat || tCat || null);

            const pts = _manhattanSmooth(fp, tp);
            if (pts.length < 2) continue;

            for (let j = 0; j < pts.length - 1; j++) {
                const a = pts[j], b = pts[j + 1];
                verts.push(a.x, a.y, a.z, b.x, b.y, b.z);
                const t = pts.length <= 2 ? 0.5 : j / (pts.length - 2);
                mc.copy(fc).lerp(tc, t);
                vertColors.push(mc.r, mc.g, mc.b, mc.r, mc.g, mc.b);
                segCats.push(eCat);
            }
            edgeCount++;
        }

        console.info(`[${this.constructor.name}] ${count} cubes, ${edgeCount} edges, ${verts.length / 6} segments`);

        if (verts.length) {
            const colorArr = new Float32Array(vertColors);
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
            g.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
            const pipeMat = new THREE.LineBasicMaterial({
                vertexColors: true, transparent: true,
                opacity: 0.5, depthWrite: false
            });
            const lines = new THREE.LineSegments(g, pipeMat);
            lines.userData.isKegg = true;
            lines.userData.segCategories = segCats;
            lines.userData._origColors = new Float32Array(colorArr);
            this.pipesGroup.add(lines);
        }
        scene.add(this.pipesGroup);

        this.cyclesGroup = new THREE.Group();
        this.cyclesGroup.name = 'network-cycles';
        scene.add(this.cyclesGroup);

        mcInteraction.registerScene('kegg', {
            cubes: this.cubesGroup,
            lines: this.pipesGroup,
            idField: 'compoundIds'
        });

        const box = new THREE.Box3().setFromObject(this.cubesGroup);
        return box.getCenter(new THREE.Vector3());
    }

    // ── Visibility ──────────────────────────────────────────────────────

    setCategoryVisible(categoryName, visible) {
        const im = this.cubesGroup?.children?.[0];
        if (!im?.isInstancedMesh) return;
        const cats = im.userData.keggCategories;
        const ids = im.userData.compoundIds;
        const opacityAttr = im.geometry.getAttribute('instancedOpacity');
        if (!cats || !ids || !opacityAttr) return;

        if (!this._hiddenInstances) this._hiddenInstances = new Set();
        const baseOpacity = this._compoundOpacity ?? 1.0;
        for (let i = 0; i < ids.length; i++) {
            if (cats[ids[i]] === categoryName) {
                if (visible) {
                    this._hiddenInstances.delete(i);
                    opacityAttr.array[i] = baseOpacity;
                } else {
                    this._hiddenInstances.add(i);
                    opacityAttr.array[i] = 0.0;
                }
            }
        }
        opacityAttr.needsUpdate = true;
        this._updatePipeVisibility();
    }

    setPathwayVisible(pathwayId, visible) {
        const im = this.cubesGroup?.children?.[0];
        if (!im?.isInstancedMesh) return;
        const nodeArr = im.userData.compoundIds;
        const opacityAttr = im.geometry.getAttribute('instancedOpacity');
        if (!nodeArr || !opacityAttr) return;

        const keggDatasetId = MC.data._keggDatasetId;
        if (!keggDatasetId) return;
        const ds = projectManager.getDataset(keggDatasetId);
        if (!ds?.keggMetadata?.hierarchy) return;

        const compIds = new Set();
        for (const cat of ds.keggMetadata.hierarchy) {
            for (const pw of cat.pathways) {
                if (pw.id === pathwayId) {
                    for (const c of pw.compounds) compIds.add(c.id);
                }
            }
        }

        if (!this._hiddenInstances) this._hiddenInstances = new Set();
        const baseOpacity = this._compoundOpacity ?? 1.0;
        for (let i = 0; i < nodeArr.length; i++) {
            if (compIds.has(nodeArr[i])) {
                if (visible) {
                    this._hiddenInstances.delete(i);
                    opacityAttr.array[i] = baseOpacity;
                } else {
                    this._hiddenInstances.add(i);
                    opacityAttr.array[i] = 0.0;
                }
            }
        }
        opacityAttr.needsUpdate = true;
        this._updatePipeVisibility();
    }

    /** @private */
    _updatePipeVisibility() {
        const im = this.cubesGroup?.children?.[0];
        const pipes = this.pipesGroup?.children?.[0];
        if (!im?.isInstancedMesh || !pipes) return;

        const opacityAttr = im.geometry.getAttribute('instancedOpacity');
        const ids = im.userData.compoundIds;
        if (!opacityAttr || !ids) return;

        const opMap = {};
        for (let i = 0; i < ids.length; i++) opMap[ids[i]] = opacityAttr.array[i];

        const colorAttr = pipes.geometry.getAttribute('color');
        const orig = pipes.userData._origColors;
        if (!colorAttr || !orig) return;

        const segCats = pipes.userData.segCategories;
        for (let s = 0; s < segCats.length; s++) {
            const base = s * 6;
            const catVisible = segCats[s] ? !this._isCategoryHidden(segCats[s]) : true;
            const factor = catVisible ? 1.0 : 0.05;
            for (let k = 0; k < 6; k++) colorAttr.array[base + k] = orig[base + k] * factor;
        }
        colorAttr.needsUpdate = true;
    }

    /** @private */
    _isCategoryHidden(categoryName) {
        const im = this.cubesGroup?.children?.[0];
        if (!im?.isInstancedMesh) return false;
        const cats = im.userData.keggCategories;
        const ids = im.userData.compoundIds;
        if (!cats || !ids) return false;
        const hidden = this._hiddenInstances;
        for (let i = 0; i < ids.length; i++) {
            if (cats[ids[i]] === categoryName && !(hidden && hidden.has(i))) return false;
        }
        return true;
    }

    // ── Opacity / Scale ─────────────────────────────────────────────────

    setCompoundOpacity(v) {
        const im = this.cubesGroup?.children?.[0];
        if (!im?.isInstancedMesh) return;
        const opacityAttr = im.geometry.getAttribute('instancedOpacity');
        if (!opacityAttr) return;
        this._compoundOpacity = v;
        im.userData._baseOpacity = v;
        const hidden = this._hiddenInstances;
        for (let i = 0; i < opacityAttr.array.length; i++) {
            if (hidden && hidden.has(i)) continue;
            opacityAttr.array[i] = v;
        }
        opacityAttr.needsUpdate = true;
    }

    getCompoundOpacity() { return this._compoundOpacity ?? 1.0; }

    setPipeOpacity(v) {
        const pipes = this.pipesGroup?.children?.[0];
        if (pipes?.material) pipes.material.opacity = v;
        this._pipeOpacity = v;
    }

    getPipeOpacity() { return this._pipeOpacity ?? 0.5; }

    setGridOpacity(v) {
        const gridGroup = MC?.scene?.gridGroup;
        if (gridGroup) {
            for (let i = 0; i < gridGroup.children.length; i++)
                gridGroup.children[i].material.opacity = v;
        }
        this._gridOpacity = v;
    }

    getGridOpacity() { return this._gridOpacity ?? 0.08; }

    setScale(x, y, z) {
        if (this.cubesGroup) this.cubesGroup.scale.set(x, y, z);
        if (this.pipesGroup) this.pipesGroup.scale.set(x, y, z);
        if (this.cyclesGroup) this.cyclesGroup.scale.set(x, y, z);
        this._scale = { x, y, z };
    }

    getScale() { return this._scale ?? { x: 1, y: 1, z: 1 }; }

    // ── Sample overlay (Metabolic Footprint) ────────────────────────────

    setOverlay(samples, sharedColor, dimOpacity = 0.08) {
        const im = this.cubesGroup?.children?.[0];
        if (!im?.isInstancedMesh) return;
        const ids = im.userData.compoundIds;
        const opacityAttr = im.geometry.getAttribute('instancedOpacity');
        if (!ids || !opacityAttr) return;

        if (!this._overlayBaseColors) {
            this._overlayBaseColors = new Float32Array(im.instanceColor.array);
        }

        const compSamples = new Map();
        for (let s = 0; s < samples.length; s++) {
            for (const cid of samples[s].compoundIds) {
                if (!compSamples.has(cid)) compSamples.set(cid, []);
                compSamples.get(cid).push(s);
            }
        }

        const col = new THREE.Color();
        const hidden = this._hiddenInstances;
        let exclusive = new Array(samples.length).fill(0);
        let shared = 0;

        for (let i = 0; i < ids.length; i++) {
            if (hidden?.has(i)) continue;
            const hits = compSamples.get(ids[i]);
            if (hits && hits.length > 0) {
                if (hits.length === 1) {
                    col.copy(samples[hits[0]].color);
                    exclusive[hits[0]]++;
                } else {
                    col.copy(sharedColor);
                    shared++;
                }
                im.setColorAt(i, col);
                opacityAttr.array[i] = 1.0;
            } else {
                opacityAttr.array[i] = dimOpacity;
            }
        }

        im.instanceColor.needsUpdate = true;
        opacityAttr.needsUpdate = true;
        this._overlayActive = true;
        this._overlayStats = { exclusive, shared, total: ids.length };

        const excStr = samples.map((s, i) => `${s.name}-only: ${exclusive[i]}`).join(', ');
        const unmatched = ids.length - shared - exclusive.reduce((a, b) => a + b, 0);
        console.info(`[${this.constructor.name}] Overlay: ${excStr}, shared: ${shared}, unmatched: ${unmatched}`);
    }

    clearOverlay() {
        if (!this._overlayActive) return;
        const im = this.cubesGroup?.children?.[0];
        if (!im?.isInstancedMesh || !this._overlayBaseColors) return;

        im.instanceColor.array.set(this._overlayBaseColors);
        im.instanceColor.needsUpdate = true;

        const opacityAttr = im.geometry.getAttribute('instancedOpacity');
        const base = this._compoundOpacity ?? 1.0;
        const hidden = this._hiddenInstances;
        for (let i = 0; i < opacityAttr.array.length; i++) {
            opacityAttr.array[i] = (hidden?.has(i)) ? 0.0 : base;
        }
        opacityAttr.needsUpdate = true;
        this._overlayActive = false;
        this._overlayBaseColors = null;
    }

    get overlayActive() { return !!this._overlayActive; }

    // ── Cleanup ─────────────────────────────────────────────────────────

    dispose() {
        mcInteraction.unregisterScene('kegg');
        for (const grp of [this.cubesGroup, this.pipesGroup, this.cyclesGroup]) {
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
        this.cyclesGroup = null;
    }
}

// ── Manhattan routing with smooth Bezier corners ────────────────────────────
function _manhattanSmooth(fp, tp) {
    const R = 0.8;
    const ax = fp.sx, ay = fp.sy, az = fp.sz;
    const bx = tp.sx, by = tp.sy, bz = tp.sz;
    const dz = Math.abs(az - bz), dx = Math.abs(ax - bx), dy = Math.abs(ay - by);

    const corners = [];
    const A = new THREE.Vector3(ax, ay, az);
    const B = new THREE.Vector3(bx, by, bz);

    if (dz > 0.01 && dx > 0.01 && dy > 0.01) {
        corners.push(
            { pt: new THREE.Vector3(ax, ay, bz), from: 'z', to: 'x' },
            { pt: new THREE.Vector3(bx, ay, bz), from: 'x', to: 'y' }
        );
    } else if (dz > 0.01 && dx > 0.01) {
        corners.push({ pt: new THREE.Vector3(ax, ay, bz), from: 'z', to: 'x' });
    } else if (dz > 0.01 && dy > 0.01) {
        corners.push({ pt: new THREE.Vector3(ax, ay, bz), from: 'z', to: 'y' });
    } else if (dx > 0.01 && dy > 0.01) {
        corners.push({ pt: new THREE.Vector3(bx, ay, bz), from: 'x', to: 'y' });
    } else {
        return [A, B];
    }

    const pts = [A.clone()];
    let prev = A;
    for (let ci = 0; ci < corners.length; ci++) {
        const c = corners[ci];
        const next = ci < corners.length - 1 ? corners[ci + 1].pt : B;
        const d1 = prev.distanceTo(c.pt);
        const d2 = c.pt.distanceTo(next);
        const r = Math.min(R, d1 * 0.4, d2 * 0.4);

        if (r < 0.05) {
            pts.push(c.pt.clone());
        } else {
            const approach = c.pt.clone().sub(prev).normalize().multiplyScalar(-r).add(c.pt);
            const depart = next.clone().sub(c.pt).normalize().multiplyScalar(r).add(c.pt);
            pts.push(approach);
            const curve = new THREE.QuadraticBezierCurve3(approach, c.pt.clone(), depart);
            const arcPts = curve.getPoints(4);
            for (let k = 1; k < arcPts.length; k++) pts.push(arcPts[k]);
        }
        prev = c.pt;
    }
    pts.push(B.clone());
    return pts;
}

// ── Helpers ─────────────────────────────────────────────────────────────────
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

function _springLayout(nodeArr, edges, posMap, rendererName = 'NetworkRenderer') {
    const N = nodeArr.length;
    if (!N) return;

    const px = new Float32Array(N), py = new Float32Array(N), pz = new Float32Array(N);
    const ox = new Float32Array(N), oy = new Float32Array(N), oz = new Float32Array(N);
    const idIdx = new Map();

    for (let i = 0; i < N; i++) {
        const p = posMap.get(nodeArr[i].id);
        px[i] = ox[i] = p.sx;
        py[i] = oy[i] = p.sy;
        pz[i] = oz[i] = p.sz;
        idIdx.set(nodeArr[i].id, i);
    }

    const edgeIdx = [];
    for (const e of edges) {
        const a = idIdx.get(e.from), b = idIdx.get(e.to);
        if (a !== undefined && b !== undefined) edgeIdx.push(a, b);
    }
    const nEdges = edgeIdx.length / 2;

    const TARGET = 2.0, ATTRACT = 0.02, RESTORE = 0.006, DAMPING = 0.85, ITERS = 80;
    const vx = new Float32Array(N), vy = new Float32Array(N), vz = new Float32Array(N);

    for (let iter = 0; iter < ITERS; iter++) {
        for (let e = 0; e < nEdges; e++) {
            const i = edgeIdx[e * 2], j = edgeIdx[e * 2 + 1];
            const dx = px[j] - px[i], dy = py[j] - py[i], dz = pz[j] - pz[i];
            const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.001;
            if (dist <= TARGET) continue;
            const f = ATTRACT * (dist - TARGET) / dist;
            vx[i] += f * dx; vy[i] += f * dy; vz[i] += f * dz;
            vx[j] -= f * dx; vy[j] -= f * dy; vz[j] -= f * dz;
        }
        for (let i = 0; i < N; i++) {
            vx[i] -= RESTORE * (px[i] - ox[i]);
            vy[i] -= RESTORE * (py[i] - oy[i]);
            vz[i] -= RESTORE * (pz[i] - oz[i]);
        }
        for (let i = 0; i < N; i++) {
            vx[i] *= DAMPING; vy[i] *= DAMPING; vz[i] *= DAMPING;
            px[i] += vx[i]; py[i] += vy[i]; pz[i] += vz[i];
        }
    }

    for (let i = 0; i < N; i++) {
        const p = posMap.get(nodeArr[i].id);
        p.sx = px[i]; p.sy = py[i]; p.sz = pz[i];
    }
    console.info(`[${rendererName}] Spring layout: ${ITERS} iterations, ${nEdges} edges`);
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
