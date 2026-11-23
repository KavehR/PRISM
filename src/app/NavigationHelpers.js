/**
 * NavigationHelpers.js — "Go to layer" bar, camera framing, geo-bounds
 * navigation, group placeholders, and data-info display.
 *
 * Extracted from prism-app.html to reduce the god-module.  All methods
 * read APP state through the constructor-injected reference; none mutate
 * renderer internals directly.
 *
 * @license MIT
 */

import * as THREE from 'three';
import { DataSpec, ownExaggeration } from '../project/Dataset.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { GLOBE_R, lonLatToSphere, metersToWorldY } from '../utils/CoordinateTransforms.js';

const MIN_FRAME_RADIUS = 0.05; // scene units; a point-like layer still gets a camera distance

export class NavigationHelpers {
    constructor(APP) {
        this.APP = APP;
    }

    // ================================================================
    // 3-D centre / radius queries
    // ================================================================

    /**
     * Scene centre and radius framing geographic bounds (+ `topM`/`bottomM`
     * metres when given), in the user's frame (where the camera moves):
     * placed in the current view on the plane, on the DEM globe as it is
     * turned and grown in spherical (GlobeCamera.js).
     * @param {Object} b - Bounds
     * @param {{surface: number, depth: number}} [exag] - The layer's pair (APP.exaggerationOf), else the global one
     * @returns {{center: THREE.Vector3, radius: number}}
     */
    boundsFrame(b, exag = null) {
        const APP = this.APP;
        const surface = exag?.surface ?? APP.elevationExaggerationSurface;
        const depth = exag?.depth ?? APP.elevationExaggerationDepth;
        const lon = (b.west + b.east) / 2;
        const lat = (b.south + b.north) / 2;
        if (APP.currentProjection === 'spherical') {
            // On the terrain, its lift above sea level kept as the globe grows (DEMTileRenderer.setSphereGrowth)
            const k = APP.globeCamera?.growth() ?? 1;
            const center = new THREE.Vector3(...lonLatToSphere(lon, lat, 1 + (GLOBE_R.dem - 1) / k));
            const spanDeg = Math.max((b.east - b.west) * Math.cos((lat * Math.PI) / 180), b.north - b.south);
            const radius = Math.max(MIN_FRAME_RADIUS, ((spanDeg / 2) * Math.PI * GLOBE_R.dem) / 180);
            return { center: APP.globeCamera?.toUser(center) ?? center, radius: radius * k };
        }
        const view = APP.viewportManager.getSubRectDims();
        const lonR = view.lonMax - view.lonMin;
        const latR = view.latMax - view.latMin;
        const worldY = (m) => metersToWorldY(m) * (m >= 0 ? surface : depth);
        const top = worldY(b.topM ?? 0);
        const bottom = worldY(b.bottomM ?? 0);
        const center = new THREE.Vector3(
            ((lon - view.lonMin) / lonR - 0.5) * view.scaleX,
            (top + bottom) / 2,
            ((view.latMax - lat) / latR - 0.5) * view.scaleZ
        );
        const spanX = ((b.east - b.west) / lonR) * view.scaleX;
        const spanZ = ((b.north - b.south) / latR) * view.scaleZ;
        return { center, radius: Math.max(MIN_FRAME_RADIUS, Math.hypot(spanX, spanZ, top - bottom) / 2) };
    }

    getDataset3DCenter(datasetId) {
        const APP = this.APP;
        const layer = APP.layers?.get(datasetId);
        if (layer) return this.boundsFrame(layer.getBounds(), APP.exaggerationOf?.(datasetId)).center;
        return null;
    }

    getDataset3DRadius(datasetId) {
        const APP = this.APP;
        const layer = APP.layers?.get(datasetId);
        if (layer) return this.boundsFrame(layer.getBounds(), APP.exaggerationOf?.(datasetId)).radius;
        return 0.5;
    }

    // ================================================================
    // Camera framing
    // ================================================================

    frameCameraOnTarget(center, radius) {
        const APP = this.APP;
        // The camera the user moves (on the globe the scene is drawn with its twin: GlobeCamera.js)
        const cam = APP.userCamera ?? APP.camera;
        if (!center || !cam) return;
        const controls = APP.controls;

        const fillFraction = 0.5;
        let dist;
        if (cam.isOrthographicCamera) {
            const frustumSize = (radius * 2) / fillFraction;
            APP.updateOrthoCameraFrustum(frustumSize);
            dist = 2;
        } else {
            const fovRad = (cam.fov * Math.PI) / 180;
            dist = radius / (fillFraction * Math.tan(fovRad / 2));
        }

        const dir = new THREE.Vector3().subVectors(cam.position, controls.target).normalize();
        const endPos = center.clone().addScaledVector(dir, dist);

        APP.animateCameraTo({
            position: endPos,
            target: center,
            duration: 400,
        });
    }

    // ================================================================
    // Geo-bounds navigation
    // ================================================================

    navigateToGeoBounds(west, east, south, north) {
        const APP = this.APP;
        // On the globe (Kaveh 2026-11-14, "Moves the viewport"; 2026-11-23, "Frame it, globe stays whole"): the globe
        // turns to face the layer, its centre there (the label and the Sun with it), and the camera flies in to frame
        // its area with the margin below; nothing cut, the clipping as it is
        const globe = APP.viewportManager.globe;
        if (APP.currentProjection === 'spherical' && globe) {
            globe.goTo({ west, east, south, north });
            // The globe turned under the camera at once, the camera then flying in
            APP.syncCamera?.();
            const pose = APP.globeCamera?.framePose();
            if (pose) APP.animateCameraTo?.({ ...pose, duration: 400 });
            APP.requestRender?.(2);
            return;
        }
        const cLon = (west + east) / 2;
        const cLat = (south + north) / 2;
        const lonSpan = east - west;
        const latSpan = north - south;

        const minLon = 10,
            minLat = 6;
        let halfLon = Math.max(lonSpan * 0.75, minLon / 2);
        let halfLat = Math.max(latSpan * 0.75, minLat / 2);

        APP.viewportManager.setViewportFromGeo(
            Math.max(-180, cLon - halfLon),
            Math.min(180, cLon + halfLon),
            Math.max(-90, cLat - halfLat),
            Math.min(90, cLat + halfLat)
        );

        APP.viewportManager.recreateTexture();

        // The lasso takes the selected volume's new extents
        const mesh = APP.layers?.get(APP.projectManager.activeDatasetId)?.slot?.meshPlanar;
        if (APP.lassoTool && mesh) {
            const ms = mesh.scale;
            APP.lassoTool.setVolumeHalfSize(new THREE.Vector3(ms.x / 2, ms.z / 2, ms.y / 2));
        }
    }

    // ================================================================
    // Geo-bounds queries
    // ================================================================

    getDatasetGeoBounds(datasetId) {
        const APP = this.APP;
        const layer = APP.layers?.get(datasetId);
        if (layer) {
            return { label: APP.projectManager.getDataset(datasetId)?.name ?? '', bounds: layer.getBounds() };
        }
        return null;
    }

    getGroupGeoBounds(groupKey, childIds) {
        let w = Infinity,
            e = -Infinity,
            s = Infinity,
            n = -Infinity;
        let count = 0;
        for (const id of childIds) {
            const info = this.getDatasetGeoBounds(id);
            if (info && info.bounds) {
                w = Math.min(w, info.bounds.west);
                e = Math.max(e, info.bounds.east);
                s = Math.min(s, info.bounds.south);
                n = Math.max(n, info.bounds.north);
                count++;
            }
        }
        if (count === 0) return null;
        return {
            label: `${groupKey} \u2014 ${childIds.length} dataset${childIds.length !== 1 ? 's' : ''}`,
            bounds: { west: w, east: e, south: s, north: n },
        };
    }

    // ================================================================
    // "Go to layer" status bar
    // ================================================================

    updateGoToBar() {
        const APP = this.APP;
        const pm = APP.projectManager;
        const activeId = pm.activeDatasetId;
        const activeGroupId = pm.activeGroupId;

        let info = null;
        if (activeGroupId) {
            info = this.getGroupGeoBounds(activeGroupId, pm.activeGroupChildren);
        } else if (activeId) {
            info = this.getDatasetGeoBounds(activeId);
        }

        let bar = document.getElementById('goto-layer-bar');
        if (!info) {
            if (bar) bar.style.display = 'none';
            return;
        }

        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'goto-layer-bar';
            bar.style.cssText =
                'position:fixed;top:35px;left:50%;transform:translateX(-50%);' +
                'background:rgba(12,12,29,0.9);border:1px solid #4fc3f7;border-radius:4px;' +
                'padding:6px 14px;color:#4fc3f7;font-size:12px;z-index:999;display:flex;gap:10px;align-items:center;';

            bar._label = document.createElement('span');
            bar.appendChild(bar._label);

            const self = this;
            const goBtn = document.createElement('button');
            goBtn.textContent = 'Go to layer';
            goBtn.style.cssText =
                'background:#4fc3f7;border:none;color:#111;padding:3px 10px;border-radius:3px;cursor:pointer;font-size:11px;';
            goBtn.addEventListener('click', () => {
                if (bar._bounds) {
                    const b = bar._bounds;
                    self.navigateToGeoBounds(b.west, b.east, b.south, b.north);
                    const activeId = pm.activeDatasetId;
                    const groupChildren = pm.activeGroupChildren;
                    if (activeId) {
                        const ds = pm.getDataset(activeId);
                        if (ds && !ds.visualization.visible) ds.setVisible(true);
                    } else if (groupChildren?.length > 0) {
                        for (const id of groupChildren) {
                            const ds = pm.getDataset(id);
                            if (ds && !ds.visualization.visible) ds.setVisible(true);
                        }
                    }
                    if (activeId) {
                        setTimeout(() => {
                            const center = self.getDataset3DCenter(activeId);
                            const radius = self.getDataset3DRadius(activeId);
                            if (center) self.frameCameraOnTarget(center, radius);
                        }, 200);
                    } else if (groupChildren?.length > 0) {
                        setTimeout(() => {
                            const center = new THREE.Vector3();
                            let count = 0,
                                maxRadius = 0.15;
                            for (const id of groupChildren) {
                                const c = self.getDataset3DCenter(id);
                                if (c) {
                                    center.add(c);
                                    count++;
                                }
                                const r = self.getDataset3DRadius(id);
                                if (r > maxRadius) maxRadius = r;
                            }
                            if (count > 0) {
                                center.divideScalar(count);
                                self.frameCameraOnTarget(center, maxRadius);
                            }
                        }, 200);
                    }
                }
            });
            bar.appendChild(goBtn);

            const closeBtn = document.createElement('button');
            closeBtn.textContent = '\u00d7';
            closeBtn.style.cssText =
                'background:none;border:none;color:#888;cursor:pointer;font-size:14px;padding:0 4px;';
            closeBtn.addEventListener('click', () => {
                bar.style.display = 'none';
            });
            bar.appendChild(closeBtn);

            document.body.appendChild(bar);
        }

        bar._label.textContent = info.label;
        bar._bounds = info.bounds;
        bar.style.display = 'flex';
    }

    // ================================================================
    // Group placeholders & header
    // ================================================================

    showGroupPlaceholder(groupKey, childIds) {
        if (!this.APP.controlPanel) return;
        const zone = this.APP.controlPanel.datasetContentElement;
        if (!zone) return;

        this.clearGroupPlaceholder();

        const el = document.createElement('div');
        el.id = 'group-placeholder';
        el.style.cssText = 'padding:16px 14px;color:#b0b0c0;font-size:13px;' + 'border-bottom:1px solid #252540;';

        const title = document.createElement('div');
        title.style.cssText = 'color:#4fc3f7;font-size:14px;margin-bottom:8px;letter-spacing:0.5px;';
        title.textContent = groupKey;
        el.appendChild(title);

        const desc = document.createElement('div');
        desc.style.cssText = 'color:#888;font-size:12px;';
        desc.textContent = `${childIds.length} dataset${childIds.length !== 1 ? 's' : ''} \u2014 select individual dataset for controls`;
        el.appendChild(desc);

        zone.prepend(el);
    }

    clearGroupPlaceholder() {
        document.getElementById('group-placeholder')?.remove();
    }

    clearGroupState() {
        this.clearGroupPlaceholder();
    }

    showGroupHeader(groupKey, childCount) {
        if (!this.APP.controlPanel) return;
        const zone = this.APP.controlPanel.datasetContentElement;
        if (!zone) return;
        this.clearGroupPlaceholder();

        const el = document.createElement('div');
        el.id = 'group-placeholder';
        el.style.cssText =
            'padding:8px 14px;color:#b0b0c0;font-size:12px;' +
            'border-bottom:1px solid #252540;display:flex;align-items:center;gap:8px;';

        const title = document.createElement('span');
        title.style.cssText = 'color:#4fc3f7;font-size:13px;letter-spacing:0.5px;';
        title.textContent = groupKey;
        el.appendChild(title);

        const badge = document.createElement('span');
        badge.style.cssText = 'color:#888;font-size:11px;';
        badge.textContent = `\u2014 ${childCount} dataset${childCount !== 1 ? 's' : ''}`;
        el.appendChild(badge);

        zone.prepend(el);
    }

    // ================================================================
    // Data info & elevation sync
    // ================================================================

    updateDataInfo(dataset) {
        const folder = this.APP._dataInfoFolder;
        if (!folder) return;
        folder.contentElement.innerHTML = '';
        if (!dataset) {
            folder.addLabel('No data loaded');
            return;
        }
        const add = (label, value) => {
            if (value === undefined || value === null || value === '') return;
            const row = document.createElement('div');
            row.style.cssText = 'padding: 4px 15px; color: #9ab; font-size: 11px;';
            const b = document.createElement('span');
            b.style.color = '#cde';
            b.textContent = label + ': ';
            row.appendChild(b);
            row.appendChild(document.createTextNode(String(value)));
            folder.contentElement.appendChild(row);
        };
        add('Name', dataset.name);
        add('Type', typeRegistry.get(dataset.dataSpec)?.label ?? dataset.dataSpec);
        const desc = dataset.dataMetadata?.description;
        if (desc) add('Info', desc);
        const src = dataset.dataSource;
        if (src?.path) add('Source', src.path);
        else if (src?.metadataPath) add('Source', src.metadataPath);
        // Type-specific rows (registration infoRows), then the dataset's own (dataMetadata.infoRows: [[label, value], …])
        const rows = typeRegistry.get(dataset.dataSpec)?.infoRows?.(dataset) || [];
        for (const [label, value] of rows) add(label, value);
        const own = dataset.dataMetadata?.infoRows;
        if (Array.isArray(own)) for (const r of own) if (Array.isArray(r)) add(r[0], r[1]);
        add('Projection', dataset.visualization?.projection);
        this._addReferences(folder.contentElement, dataset.dataMetadata?.references);
    }

    /**
     * Data Info's references: dataMetadata.references, [{text, url?, note?}],
     * each a line (a link when its url is a web address) and its short note.
     */
    _addReferences(parent, references) {
        if (!Array.isArray(references) || !references.length) return;
        const head = document.createElement('div');
        head.style.cssText = 'padding: 6px 15px 2px; color: #cde; font-size: 11px;';
        head.textContent = 'References';
        parent.appendChild(head);
        for (const ref of references) {
            if (!ref?.text) continue;
            const row = document.createElement('div');
            row.className = 'data-info-reference';
            row.style.cssText = 'padding: 2px 15px 4px 23px; color: #9ab; font-size: 11px;';
            if (/^https?:\/\//i.test(ref.url || '')) {
                const a = document.createElement('a');
                a.href = ref.url;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.style.color = '#4fc3f7';
                a.textContent = ref.text;
                row.appendChild(a);
            } else {
                row.appendChild(document.createTextNode(ref.text));
            }
            if (ref.note) {
                const note = document.createElement('div');
                note.style.cssText = 'color: #789; margin-top: 1px;';
                note.textContent = ref.note;
                row.appendChild(note);
            }
            parent.appendChild(row);
        }
    }

    /**
     * The Elevation folder's "(all sync)" box, for the selection (a dataset or
     * a group's): ticked, it follows the global exaggeration with every synced
     * layer; unticked, it keeps its own pair, starting from the values shown
     * (Kaveh 2026-11-13, UU-P07 at 103 / 7 beside GEBCO at 40×).
     */
    attachElevationSyncCheckbox() {
        const APP = this.APP;
        const folder = APP.controlPanel?.getFolder('Elevation');
        if (!folder) return;
        const pm = APP.projectManager;
        const selection = () => {
            const ids = pm.activeGroupChildren?.length ? pm.activeGroupChildren : [pm.activeDatasetId];
            return ids.map((id) => pm.getDataset(id)).filter(Boolean);
        };
        const synced = () => selection().every((d) => !ownExaggeration(d));
        if (folder._headerCheckbox) {
            folder.setHeaderCheckboxValue(synced());
            return;
        }
        folder.setHeaderCheckbox(
            synced(),
            (checked) => {
                for (const d of selection())
                    APP.setDatasetExaggeration?.(d.id, checked ? null : APP.exaggerationOf(d.id));
                // The sliders show the selection's pair again (its own, or the global one)
                const pair = APP.exaggerationOf?.(selection()[0]?.id);
                if (pair) {
                    APP.controlPanel.setValue('Exaggeration (surface)', pair.surface);
                    APP.controlPanel.setValue('Exaggeration (depth)', pair.depth);
                }
            },
            {
                label: '(all sync)',
                title: 'When checked, the layer follows the global exaggeration. When unchecked, the selected layer keeps its own.',
            }
        );
    }
}
