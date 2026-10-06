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
import { DataSpec } from '../project/Dataset.js';
import { typeRegistry } from '../types/TypeRegistry.js';
import { ihoBoundsCenterOnSphere } from './IHOHelpers.js';
import { GLOBE_R, LEGACY_PLANAR_Y, lonLatToSphere, metersToWorldY } from '../utils/CoordinateTransforms.js';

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
     * metres when given): placed in the current view on the plane, on the
     * DEM globe in spherical.
     * @returns {{center: THREE.Vector3, radius: number}}
     */
    boundsFrame(b) {
        const APP = this.APP;
        const lon = (b.west + b.east) / 2;
        const lat = (b.south + b.north) / 2;
        if (APP.currentProjection === 'spherical') {
            const center = new THREE.Vector3(...lonLatToSphere(lon, lat, GLOBE_R.dem));
            const spanDeg = Math.max((b.east - b.west) * Math.cos((lat * Math.PI) / 180), b.north - b.south);
            return { center, radius: Math.max(MIN_FRAME_RADIUS, ((spanDeg / 2) * Math.PI * GLOBE_R.dem) / 180) };
        }
        const view = APP.viewportManager.getSubRectDims();
        const lonR = view.lonMax - view.lonMin;
        const latR = view.latMax - view.latMin;
        const worldY = (m) =>
            metersToWorldY(m) * (m >= 0 ? APP.elevationExaggerationSurface : APP.elevationExaggerationDepth);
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
        if (layer) return this.boundsFrame(layer.getBounds()).center;
        const ds = APP.projectManager.getDataset(datasetId);
        if (ds?.dataSpec === DataSpec.VOLUMETRIC_3D) {
            const slot = APP.volumeRenderer?._datasetSlots?.get?.(datasetId);
            const m = slot?.meshPlanar || APP.volumeRenderer?.meshPlanar;
            return m ? new THREE.Vector3().setFromMatrixPosition(m.matrixWorld) : null;
        }
        const mgr = APP.ihoSurfaceManager;
        if (datasetId === APP.s102DatasetId && mgr._s102Mesh) {
            if (APP.currentProjection === 'spherical' && mgr._s102Meta?.bounds) {
                return ihoBoundsCenterOnSphere(mgr._s102Meta.bounds);
            }
            return mgr._s102Mesh.position.clone();
        }
        const s104Layers = mgr.s104Layers;
        if (datasetId === APP.s104DatasetId && s104Layers.length > 0) {
            if (APP.currentProjection === 'spherical') {
                const p = new THREE.Vector3();
                for (const l of s104Layers) p.add(ihoBoundsCenterOnSphere(l.geoBounds));
                return p.divideScalar(s104Layers.length);
            }
            const p = new THREE.Vector3();
            for (const l of s104Layers) p.add(l.mesh.position);
            return p.divideScalar(s104Layers.length);
        }
        if (datasetId === APP.s111DatasetId && APP.s111Renderer.layers.length > 0) {
            return new THREE.Vector3(0, LEGACY_PLANAR_Y.volumeTop, 0);
        }
        if (APP.tsRenderer.stations[datasetId]?.mesh) {
            return APP.tsRenderer.stations[datasetId].mesh.position.clone();
        }
        if (datasetId === APP.projectManager.trackingDatasetId) {
            const tr = APP.trackingRenderer;
            if (tr?._positionMesh) return new THREE.Vector3().setFromMatrixPosition(tr._positionMesh.matrixWorld);
            return new THREE.Vector3(0, LEGACY_PLANAR_Y.volumeTop, 0);
        }
        return null;
    }

    getDataset3DRadius(datasetId) {
        const APP = this.APP;
        const layer = APP.layers?.get(datasetId);
        if (layer) return this.boundsFrame(layer.getBounds()).radius;
        const ds = APP.projectManager.getDataset(datasetId);
        if (ds?.dataSpec === DataSpec.VOLUMETRIC_3D) {
            const slot = APP.volumeRenderer?._datasetSlots?.get?.(datasetId);
            const m = slot?.meshPlanar || APP.volumeRenderer?.meshPlanar;
            if (!m) return 0.5;
            return Math.max(m.scale.x, m.scale.y, m.scale.z) * 0.5;
        }
        if (datasetId === APP.s102DatasetId && APP.ihoSurfaceManager._s102Mesh) {
            const m = APP.ihoSurfaceManager._s102Mesh;
            return Math.max(m.scale.x, m.scale.y, m.scale.z) * 0.5;
        }
        if (APP.tsRenderer.stations[datasetId]?.mesh) {
            const m = APP.tsRenderer.stations[datasetId].mesh;
            return Math.max(m.scale.x, m.scale.y, m.scale.z) * 0.6;
        }
        if (datasetId === APP.s111DatasetId || datasetId === APP.s104DatasetId) {
            return 0.15;
        }
        return 0.5;
    }

    // ================================================================
    // Camera framing
    // ================================================================

    frameCameraOnTarget(center, radius) {
        const APP = this.APP;
        if (!center || !APP.camera) return;
        const cam = APP.camera;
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

        if (APP.demRendererGEBCO) APP.demRendererGEBCO._lastResolutionChangeTime = 0;
        if (APP.demRendererVGG) APP.demRendererVGG._lastResolutionChangeTime = 0;
        APP.viewportManager.recreateTexture();
        APP.layerSync.updateCoastlines();
        if (APP._updateDepthRulerPositions) APP._updateDepthRulerPositions();
        setTimeout(() => {
            APP.s111Renderer.updatePositions();
            APP.ihoSurfaceManager.updateS102Position();
            APP.ihoSurfaceManager.updateS104Positions();
            APP.tsRenderer.updatePositions();
            APP.layerSync.updateCoastlines();
        }, 150);

        if (APP.lassoTool && APP.volumeRenderer?.meshPlanar) {
            const ms = APP.volumeRenderer.meshPlanar.scale;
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
        if (datasetId === APP.s111DatasetId && APP.s111Renderer.layers.length > 0) {
            let w = Infinity,
                e = -Infinity,
                s = Infinity,
                n = -Infinity;
            for (const l of APP.s111Renderer.layers) {
                w = Math.min(w, l.geoBounds.west);
                e = Math.max(e, l.geoBounds.east);
                s = Math.min(s, l.geoBounds.south);
                n = Math.max(n, l.geoBounds.north);
            }
            return {
                label: `S-111 Currents \u2014 ${APP.s111Renderer.layers.length} layer(s)`,
                bounds: { west: w, east: e, south: s, north: n },
            };
        }
        if (datasetId === APP.s102DatasetId && APP.ihoSurfaceManager._s102Meta) {
            return { label: 'S-102 Bathymetry', bounds: APP.ihoSurfaceManager._s102Meta.bounds };
        }
        const s104Layers = APP.ihoSurfaceManager.s104Layers;
        if (datasetId === APP.s104DatasetId && s104Layers.length > 0) {
            let w = Infinity,
                e = -Infinity,
                s = Infinity,
                n = -Infinity;
            for (const l of s104Layers) {
                w = Math.min(w, l.geoBounds.west);
                e = Math.max(e, l.geoBounds.east);
                s = Math.min(s, l.geoBounds.south);
                n = Math.max(n, l.geoBounds.north);
            }
            return {
                label: `S-104 Water Level \u2014 ${s104Layers.length} layer(s)`,
                bounds: { west: w, east: e, south: s, north: n },
            };
        }
        if (datasetId === APP.projectManager.trackingDatasetId) {
            return { label: 'Yelkouan Tracking', bounds: { west: 10, east: 42, south: 30, north: 47 } };
        }
        if (APP.tsRenderer.stations[datasetId]?.meta) {
            const sm = APP.tsRenderer.stations[datasetId].meta;
            const lon = sm.station.lon,
                lat = sm.station.lat;
            return { label: sm.station.name, bounds: { west: lon - 1, east: lon + 1, south: lat - 1, north: lat + 1 } };
        }
        const ds = APP.projectManager.getDataset(datasetId);
        if (ds?.dataSpec === DataSpec.S111_CURRENT && ds.dataMetadata?.bounds?.lon && ds.dataMetadata?.bounds?.lat) {
            const [west, east] = ds.dataMetadata.bounds.lon;
            const [south, north] = ds.dataMetadata.bounds.lat;
            return { label: ds.name, bounds: { west, east, south, north } };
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
        this.APP.tsRenderer.deactivateCompositeTimeline();
        if (this.APP.dataAnalysisPanel) this.APP.dataAnalysisPanel.clearMHWGroupMode();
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
        // Type-specific rows (registration infoRows)
        const rows = typeRegistry.get(dataset.dataSpec)?.infoRows?.(dataset) || [];
        for (const [label, value] of rows) add(label, value);
        add('Projection', dataset.visualization?.projection);
    }

    attachElevationSyncCheckbox() {
        const APP = this.APP;
        const folder = APP.controlPanel?.getFolder('Elevation');
        if (!folder || folder._headerCheckbox) return;
        folder.setHeaderCheckbox(
            APP._elevationAllSync,
            (checked) => {
                APP._elevationAllSync = checked;
            },
            {
                label: '(all sync)',
                title: 'When checked, exaggeration applies to all layers. When unchecked, only the selected layer.',
            }
        );
    }
}
