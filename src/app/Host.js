/**
 * Host.js - The layer host of an app (contract: HostContract.js). Each field
 * reads the app's state when asked, so the host follows the app.
 */
import { DEMEngine } from '../rendering/renderers/DEMEngine.js';

/**
 * @param {Object} app - The app state the host reads: scene, camera,
 *   renderer, currentProjection, viewportManager, elevationExaggeration-
 *   Surface/Depth, timelineAnimator, timelinePanel, volumeRenderer,
 *   demEngine (made on first use), and the services' providers when present
 * @returns {Object} The host to hand a LayerList
 */
export function createHost(app) {
    return {
        get scene() {
            return app.scene;
        },
        projection: () => app.currentProjection || 'planar',
        view: () => app.viewportManager.getSubRectDims(),
        exaggeration: () => ({ surface: app.elevationExaggerationSurface, depth: app.elevationExaggerationDepth }),
        // The engine every DEM layer shares (workers, tile cache, GPU atlas)
        get dems() {
            return (app.demEngine ??= new DEMEngine({ renderer: app.renderer }));
        },
        timeline: {
            register: (adapter) => app.timelineAnimator?.registerRenderer(adapter),
            unregister: (adapter) => app.timelineAnimator?.unregisterRenderer(adapter),
            setTimeRange: (range, options) => app.timelinePanel?.setTimeRange(range, options),
            progress: () => app.timelineAnimator?.progress ?? 0,
            // The range the timeline shows ({min, max} epoch ms)
            range: () => app.timelinePanel?.timeRange ?? null,
            // 'sync' (each track's campaign from its start) or 'chrono' (dates)
            mode: () => (app.timelinePanel?.showAllCampaigns === false ? 'chrono' : 'sync'),
        },
        // The shared volume engine (volume layers each own a slot)
        get volumes() {
            return app.volumeRenderer;
        },
        // A GeoJSON saved to the user's disk (Convert to Static): stored handle or file picker
        localGeoJson: (datasetId, filename) => app._readGeoJsonFile?.(datasetId, filename),
        // What the user sees through, for screen-space sizes.
        camera: () => app.camera,
        canvas: () => app.renderer?.domElement,
        // More frames while a layer animates on its own (particle flow)
        requestRender: (frames, ms) => app.requestRender?.(frames, ms),
        // A layer's values changed (new tiles, another window): their readers follow
        dataChanged: (datasetId) => {
            app.rawDataPanel?.dataChanged?.(datasetId);
            app.gradientManager?.dataChanged?.(datasetId);
        },
        // The item under the pointer: its Raw Data row lights up
        hovered: (item) => app.rawDataPanel?.hovered?.(item),
        status: (text, level) => app.remoteDataPanel?._setStatus?.(text, level),
        // The volume earthquake dots line up with ({levelsKm, topM, bottomM}), else null
        depthReference: () => app.volumeDepthReference?.() ?? null,
        // Vector fields cull below the reference terrain's sea floor unless the app turns it off
        seabedMasking: () => app.seabedMaskingEnabled !== false,
    };
}
