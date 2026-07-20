/**
 * McInteraction — Centralized hover/breathe/tooltip/dim system for Metacube.
 *
 * Any InstancedMesh-based scene (pathway cubes, KEGG nodes, future visualizations)
 * registers its containers here and gets uniform hover feedback.
 *
 * Usage:
 *   import { mcInteraction } from './mc-interaction.js';
 *   mcInteraction.registerScene('pathways', { cubes: meshGroup, lines: lineGroup });
 *   // In render loop:
 *   mcInteraction.tick(performance.now() / 1000);
 */
import * as THREE from 'three';

class McInteraction {
    constructor() {
        // Registered scenes: { cubes: Group, lines: Group, idField: string }
        this._scenes = new Map();

        // Breathe state
        this._targets = [];   // [{ mesh, id, origMatrix: Matrix4 }]
        this._dimmed = false;
        this._highlightCategory = null; // KEGG category to keep visible
        this._highlightIds = null;      // Set<keggId> for cross-view highlight
        this.AMPLITUDE = 0.5;
        this.FREQ = 2.0;

        // Reusable objects (zero-alloc per frame)
        this._dummy = new THREE.Object3D();
        this._pos = new THREE.Vector3();
        this._quat = new THREE.Quaternion();
        this._scl = new THREE.Vector3();

        // Tooltip DOM
        this._tooltipEl = null;
        this._tooltipKey = null;
        this._lastMouseEvt = null;
        this._crossViewLocked = false;
        this._initTooltip();
        this._initPointerTracking();
    }

    // ── Scene registration ────────────────────────────────────────────────
    registerScene(name, { cubes, lines, idField = 'rxIdList' }) {
        this._scenes.set(name, { cubes, lines, idField });
    }

    unregisterScene(name) {
        this._scenes.delete(name);
    }

    // ── Breathe: set / clear / tick ───────────────────────────────────────
    setBreatheTargets(targets, highlightCategory = null, highlightIds = null) {
        // targets: [{ mesh, id }]
        // highlightCategory: KEGG category name to keep visible
        // highlightIds: Set<keggId> for cross-view entity highlighting
        this.clearBreathe();
        this._highlightCategory = highlightCategory;
        this._highlightIds = highlightIds;
        for (let i = 0; i < targets.length; i++) {
            const t = targets[i];
            const mat = new THREE.Matrix4();
            t.mesh.getMatrixAt(t.id, mat);
            this._targets.push({ mesh: t.mesh, id: t.id, origMatrix: mat });
        }
        if (this._targets.length) {
            this._setDim(true, this._targets);
            this._dimmed = true;
        }
    }

    clearBreathe() {
        for (let i = 0; i < this._targets.length; i++) {
            const t = this._targets[i];
            t.mesh.setMatrixAt(t.id, t.origMatrix);
            t.mesh.instanceMatrix.needsUpdate = true;
        }
        this._targets.length = 0;
        this._highlightCategory = null;
        this._highlightIds = null;
        if (this._dimmed) {
            this._setDim(false);
            this._dimmed = false;
        }
        this.hideCrossTooltip();
    }

    tick(timeSec) {
        if (!this._targets.length) return;
        const s = 1.0 + this.AMPLITUDE * Math.sin(timeSec * this.FREQ * Math.PI * 2);
        for (let i = 0; i < this._targets.length; i++) {
            const t = this._targets[i];
            t.origMatrix.decompose(this._pos, this._quat, this._scl);
            this._dummy.position.copy(this._pos);
            this._dummy.quaternion.copy(this._quat);
            this._dummy.scale.set(this._scl.x * s, this._scl.y * s, this._scl.z * s);
            this._dummy.updateMatrix();
            t.mesh.setMatrixAt(t.id, this._dummy.matrix);
            t.mesh.instanceMatrix.needsUpdate = true;
        }
    }

    get hasTargets() { return this._targets.length > 0; }

    // ── Find cubes by data ID across all registered scenes ────────────────
    findCubesByDataId(dataId) {
        const results = [];
        // R-number prefix matching: clean R00289 should find MetaDAG's R00289(2.7.7.64)
        const isRnum = /^R\d{5}$/.test(dataId);
        for (const [, scene] of this._scenes) {
            if (!scene.cubes || !scene.cubes.children) continue;
            for (let c = 0; c < scene.cubes.children.length; c++) {
                const mesh = scene.cubes.children[c];
                if (!mesh.isInstancedMesh) continue;
                const ids = mesh.userData[scene.idField] || mesh.userData.rxIdList || mesh.userData.reactionIds;
                if (!ids) continue;
                for (let i = 0; i < ids.length; i++) {
                    if (ids[i] === dataId) {
                        results.push({ mesh, id: i });
                    } else if (isRnum && ids[i]?.startsWith(dataId + '(')) {
                        results.push({ mesh, id: i });
                    }
                }
            }
        }
        return results;
    }

    // ── Cross-view entity selection ────────────────────────────────────────
    selectEntity(keggId, registry) {
        if (!registry) return;

        // Primary: cubes for this entity
        const primary = this.findCubesByDataId(keggId);

        // Collect all related IDs from the entity graph
        const related = new Set();
        related.add(keggId);
        const entity = registry.get(keggId);
        if (entity) {
            for (const relId of entity.allRelated) {
                related.add(relId);
                // Also find cubes for related entities (cross-view)
            }
        }

        const cat = entity?.metadata?.category || null;
        this.setBreatheTargets(
            primary.length ? [primary[0]] : [],
            cat,
            related
        );
    }

    deselectEntity() {
        this.clearBreathe();
    }

    // ── Cross-view lock ──────────────────────────────────────────────────
    /** Lock cross-view highlights (tooltips become copiable, target panel raycasting off) */
    lockCrossView() {
        this._crossViewLocked = true;
        if (this._crossTooltipEl) {
            this._crossTooltipEl.style.pointerEvents = 'auto';
            this._crossTooltipEl.style.userSelect = 'text';
            this._crossTooltipEl.style.cursor = 'text';
        }
    }

    /** Unlock cross-view and clear highlights */
    unlockCrossView() {
        this._crossViewLocked = false;
        if (this._crossTooltipEl) {
            this._crossTooltipEl.style.pointerEvents = 'none';
            this._crossTooltipEl.style.userSelect = '';
            this._crossTooltipEl.style.cursor = '';
        }
    }

    get isLocked() { return this._crossViewLocked; }

    // ── Hover lock zone (screen-space anti-flicker) ──────────────────────
    /**
     * Check if the mouse is within a screen-space lock zone around the first
     * breathe target. Returns { inside, cx, cy, size } or null.
     * @param {THREE.Camera} camera
     * @param {THREE.Vector2} mouseNDC - mouse in NDC [-1,1]
     * @param {number} canvasW - canvas width in pixels
     * @param {number} canvasH - canvas height in pixels
     * @param {Function} [meshFilter] - optional (mesh) => bool to restrict to a specific scene
     */
    checkHoverLockZone(camera, mouseNDC, canvasW, canvasH, meshFilter) {
        if (!this._targets.length || !camera || !mouseNDC) return null;
        // Find first target passing the filter
        let t = null;
        for (let i = 0; i < this._targets.length; i++) {
            if (!meshFilter || meshFilter(this._targets[i].mesh)) {
                t = this._targets[i]; break;
            }
        }
        if (!t) return null;
        // World position of the hovered instance
        this._pos.setFromMatrixPosition(t.origMatrix);
        t.mesh.updateWorldMatrix(true, false);
        this._pos.applyMatrix4(t.mesh.matrixWorld);
        // Geometry half-extent × instance scale × mesh world scale
        if (!t.mesh.geometry.boundingBox) t.mesh.geometry.computeBoundingBox();
        const bb = t.mesh.geometry.boundingBox;
        const geoHalf = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) * 0.5;
        this._scl.setFromMatrixScale(t.origMatrix);
        const instMax = Math.max(this._scl.x, this._scl.y, this._scl.z);
        this._scl.setFromMatrixScale(t.mesh.matrixWorld);
        const meshMax = Math.max(this._scl.x, this._scl.y, this._scl.z);
        const maxWorldR = geoHalf * instMax * meshMax;
        // Project center to NDC
        const cx3 = this._pos.clone().project(camera);
        if (cx3.z <= 0 || cx3.z >= 1) return null; // behind camera
        // Screen-space radius via perspective formula
        const dist = this._pos.distanceTo(camera.position);
        if (dist < 0.01) return null;
        const fovRad = camera.fov * Math.PI / 180;
        const pxPerWorld = (1 / (dist * Math.tan(fovRad / 2))) * (canvasH / 2);
        const cubeR = maxWorldR * pxPerWorld;                      // visual rect (base cube)
        const hitR = maxWorldR * (1 + this.AMPLITUDE) * pxPerWorld; // hit-test (max pulse)
        const lockR = Math.max(hitR, 14); // min 14px for hit-test
        const vizR = Math.max(cubeR + 3, 10); // +3px padding, min 10px
        // Convert to canvas pixels
        const cx = (cx3.x * 0.5 + 0.5) * canvasW;
        const cy = (-cx3.y * 0.5 + 0.5) * canvasH;
        const mx = (mouseNDC.x * 0.5 + 0.5) * canvasW;
        const my = (-mouseNDC.y * 0.5 + 0.5) * canvasH;
        const dx = mx - cx, dy = my - cy;
        return {
            inside: dx * dx + dy * dy <= lockR * lockR,
            cx, cy, size: vizR * 2  // visual rect matches rendered cube
        };
    }

    // ── Tooltip ───────────────────────────────────────────────────────────
    showTooltip(primaryText, secondaryText, mouseEvt) {
        const key = `${primaryText}|${secondaryText}`;
        if (key !== this._tooltipKey) {
            this._tooltipKey = key;
            this._tooltipEl.innerHTML = `<b>${primaryText}</b>`
                + (secondaryText ? `<br><span style="color:#8af">${secondaryText}</span>` : '');
        }
        const evt = mouseEvt || this._lastMouseEvt;
        this._tooltipEl.style.left = (evt?.clientX ?? 0) + 14 + 'px';
        this._tooltipEl.style.top = (evt?.clientY ?? 0) + 14 + 'px';
        this._tooltipEl.style.display = '';
    }

    hideTooltip() {
        this._tooltipEl.style.display = 'none';
        this._tooltipKey = null;
    }

    // ── Dim non-hovered elements ──────────────────────────────────────────
    _setDim(dim, hoveredTargets) {
        const hoveredSet = new Set();
        if (hoveredTargets) {
            for (let i = 0; i < hoveredTargets.length; i++) {
                hoveredSet.add(`${hoveredTargets[i].mesh.uuid}:${hoveredTargets[i].id}`);
            }
        }

        for (const [, scene] of this._scenes) {
            let _sceneParticipates = false;
            // Dim cubes
            if (scene.cubes && scene.cubes.children) {
                for (let c = 0; c < scene.cubes.children.length; c++) {
                    const mesh = scene.cubes.children[c];
                    if (!mesh.isInstancedMesh) continue;
                    const attr = mesh.geometry.getAttribute('instancedOpacity');
                    if (!attr) continue;
                    const cats = (dim && this._highlightCategory)
                        ? mesh.userData.keggCategories : null;
                    const cIds = cats ? mesh.userData.compoundIds : null;
                    // Cross-view: get the ID array for this mesh (works for any scene)
                    const idArr = (dim && this._highlightIds)
                        ? (mesh.userData[scene.idField] || mesh.userData.rxIdList || mesh.userData.compoundIds)
                        : null;
                    // Respect the user's opacity slider as the ceiling
                    const base = mesh.userData._baseOpacity ?? 1.0;

                    // Pre-check: skip dim for meshes with zero relationship to hover
                    if (dim) {
                        let _related = false;
                        if (hoveredTargets) {
                            for (let t = 0; t < hoveredTargets.length; t++) {
                                if (hoveredTargets[t].mesh === mesh) { _related = true; break; }
                            }
                        }
                        if (!_related && idArr) {
                            for (let i = 0; i < idArr.length; i++) {
                                if (this._matchHighlight(idArr[i])) { _related = true; break; }
                            }
                        }
                        if (!_related && cats && cIds) {
                            for (let i = 0; i < cIds.length; i++) {
                                if (cats[cIds[i]] === this._highlightCategory) { _related = true; break; }
                            }
                        }
                        if (!_related) continue; // no dim for unrelated meshes
                        _sceneParticipates = true;
                    }

                    for (let i = 0; i < attr.count; i++) {
                        if (dim && hoveredSet.has(`${mesh.uuid}:${i}`)) {
                            attr.array[i] = base; // hovered — pulsing
                        } else if (idArr && this._matchHighlight(idArr[i])) {
                            attr.array[i] = base;
                        } else if (cats && cIds) {
                            attr.array[i] = (cats[cIds[i]] === this._highlightCategory)
                                ? base : 0.08 * base;
                        } else {
                            attr.array[i] = dim ? 0.08 * base : base;
                        }
                    }
                    attr.needsUpdate = true;
                }
            }
            // Dim lines — only in scenes that have participating cubes
            if (scene.lines && scene.lines.children) {
                for (let c = 0; c < scene.lines.children.length; c++) {
                    const line = scene.lines.children[c];
                    if (!line.material) continue;
                    if (dim && !_sceneParticipates) continue; // skip lines in unrelated scenes
                    if (line.material._origOpacity === undefined)
                        line.material._origOpacity = line.material.opacity;

                    const segCats = line.userData?.segCategories;
                    const origCol = line.userData?._origColors;
                    const colAttr = line.geometry?.getAttribute('color');

                    if (dim && this._highlightCategory && segCats && origCol && colAttr) {
                        // Per-segment category dim: bright for matching, dark for others
                        const arr = colAttr.array;
                        for (let s = 0; s < segCats.length; s++) {
                            const match = segCats[s] === this._highlightCategory;
                            const mul = match ? 1.0 : 0.08;
                            const off = s * 6; // 2 verts × 3 floats
                            arr[off]   = origCol[off]   * mul;
                            arr[off+1] = origCol[off+1] * mul;
                            arr[off+2] = origCol[off+2] * mul;
                            arr[off+3] = origCol[off+3] * mul;
                            arr[off+4] = origCol[off+4] * mul;
                            arr[off+5] = origCol[off+5] * mul;
                        }
                        colAttr.needsUpdate = true;
                        line.material.opacity = line.material._origOpacity;
                    } else if (!dim && origCol && colAttr) {
                        // Restore original colors
                        colAttr.array.set(origCol);
                        colAttr.needsUpdate = true;
                        line.material.opacity = line.material._origOpacity;
                    } else {
                        line.material.opacity = dim
                            ? line.material._origOpacity * 0.1
                            : line.material._origOpacity;
                    }
                }
            }
        }
    }

    /**
     * Check if an entity ID matches the highlight set.
     * Handles MetaDAG reaction IDs with EC suffix: "R00014(1.2.4.1)" matches "R00014".
     */
    _matchHighlight(id) {
        if (!this._highlightIds || !id) return false;
        if (this._highlightIds.has(id)) return true;
        // Strip EC suffix for R-number prefix matching
        const m = id.match(/^(R\d{5})/);
        return m ? this._highlightIds.has(m[1]) : false;
    }

    // ── Cross-panel tooltip ──────────────────────────────────────────────
    /**
     * Show a "mirror" tooltip in another panel indicating cross-view highlights.
     * @param {string} primaryText
     * @param {string} secondaryText
     * @param {HTMLElement} panelContentEl - the other panel's _contentEl to position relative to
     * @param {THREE.Vector3} [worldPos] - optional 3D position to project
     * @param {THREE.Camera} [cam] - camera of the other panel
     */
    showCrossTooltip(primaryText, secondaryText, panelContentEl, worldPos, cam) {
        if (!this._crossTooltipEl) this._initCrossTooltip();
        this._crossTooltipEl.innerHTML =
            `<b style="color:#8cf">⇄ ${primaryText}</b>`
            + (secondaryText ? `<br><span style="color:#8af">${secondaryText}</span>` : '');
        // Position at center-top of the other panel if no 3D projection
        const rect = panelContentEl.getBoundingClientRect();
        let x = rect.left + rect.width / 2;
        let y = rect.top + 30;
        if (worldPos && cam) {
            const ndc = worldPos.clone().project(cam);
            x = rect.left + (ndc.x * 0.5 + 0.5) * rect.width;
            y = rect.top + (-ndc.y * 0.5 + 0.5) * rect.height;
        }
        this._crossTooltipEl.style.left = x + 'px';
        this._crossTooltipEl.style.top = y + 'px';
        this._crossTooltipEl.style.display = '';
    }

    hideCrossTooltip() {
        if (this._crossTooltipEl) this._crossTooltipEl.style.display = 'none';
    }

    _initCrossTooltip() {
        const el = this._crossTooltipEl = document.createElement('div');
        el.id = 'mc-cross-tooltip';
        Object.assign(el.style, {
            position: 'fixed', display: 'none', pointerEvents: 'none',
            background: 'rgba(0,0,30,0.92)', color: '#adf', borderRadius: '4px',
            padding: '6px 10px', fontSize: '12px', lineHeight: '1.4',
            fontFamily: 'monospace', zIndex: '10001', maxWidth: '260px',
            border: '1px solid rgba(80,160,255,0.5)',
            whiteSpace: 'normal', wordBreak: 'break-word',
            transform: 'translate(-50%, 0)'
        });
        document.body.appendChild(el);
    }

    // ── Primary tooltip DOM ───────────────────────────────────────────────
    _initTooltip() {
        const el = this._tooltipEl = document.createElement('div');
        el.id = 'mc-hover-tooltip';
        Object.assign(el.style, {
            position: 'fixed', display: 'none', pointerEvents: 'none',
            background: 'rgba(0,0,20,0.92)', color: '#ddf', borderRadius: '4px',
            padding: '6px 10px', fontSize: '12px', lineHeight: '1.4',
            fontFamily: 'monospace', zIndex: '10000', maxWidth: '300px',
            border: '1px solid rgba(100,120,255,0.3)',
            whiteSpace: 'normal', wordBreak: 'break-word'
        });
        document.body.appendChild(el);
    }

    // ── Private: mouse tracking ───────────────────────────────────────────
    _initPointerTracking() {
        document.addEventListener('mousemove', e => { this._lastMouseEvt = e; }, { passive: true });
        document.addEventListener('pointerleave', e => {
            if (e.target && (e.target.tagName === 'CANVAS' || e.target.id === 'sceneContainer')) {
                this.clearBreathe();
                this.hideTooltip();
            }
        }, true);
    }
}

// Singleton — both existing pathway scene and KEGG scene register here
export const mcInteraction = new McInteraction();
