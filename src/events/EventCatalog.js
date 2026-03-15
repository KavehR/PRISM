/**
 * EventCatalog.js - Centralized registry of all EventBus event names and payload shapes.
 *
 * Import from here instead of scattered constants to prevent typos and
 * make the event flow discoverable. Each event documents its payload shape.
 *
 * @license MIT
 */

// ============================================================================
// APPLICATION LIFECYCLE
// ============================================================================

/** @event app:init — Application initialization started */
/** @event app:ready — Application fully initialized and ready */
/** @event app:error — Unrecoverable application error. Payload: { error } */

export const AppEvents = {
    INIT: 'app:init',
    READY: 'app:ready',
    ERROR: 'app:error',
};

// ============================================================================
// PROJECT MANAGEMENT
// ============================================================================

/**
 * @event project:new — New project created (all state reset)
 * @event project:loading — Project file being loaded. Payload: { fileName }
 * @event project:loaded — Project loaded from file. Payload: { filePath, project }
 * @event project:saved — Project saved to file. Payload: { filePath }
 * @event project:modified — Project state changed (dirty flag)
 * @event project:dataset:added — Dataset added to project. Payload: { dataset }
 * @event project:dataset:removed — Dataset removed. Payload: { datasetId, dataset }
 * @event project:dataset:selected — Dataset selected in outliner. Payload: { datasetId }
 * @event project:activeDataset:changed — Active dataset switched. Payload: { datasetId, previousDatasetId }
 */
export { ProjectEvents } from '../project/ProjectManager.js';

// ============================================================================
// DATASET
// ============================================================================

/**
 * @event dataset:data:loaded — Dataset binary/tile data loaded. Payload: { datasetId }
 * @event dataset:visualization:changed — Visualization settings changed. Payload: { datasetId, settings }
 * @event dataset:visibility:changed — Visibility toggled. Payload: { datasetId, visible }
 * @event dataset:name:changed — Dataset renamed. Payload: { datasetId, oldName, newName }
 */
export { DatasetEvents } from '../project/Dataset.js';

// ============================================================================
// HISTORY (UNDO/REDO)
// ============================================================================

/**
 * @event history:changed — History stack changed
 * @event history:undo — Undo executed. Payload: { command }
 * @event history:redo — Redo executed. Payload: { command }
 * @event history:command:added — New command recorded. Payload: { command }
 * @event history:command:deleted — Command removed. Payload: { commandId }
 * @event history:branch:created — History branch created. Payload: { branchId, parentId, commands }
 */
export const HistoryEvents = {
    CHANGED: 'history:changed',
    UNDO: 'history:undo',
    REDO: 'history:redo',
    COMMAND_ADDED: 'history:command:added',
    COMMAND_DELETED: 'history:command:deleted',
    BRANCH_CREATED: 'history:branch:created',
};

// ============================================================================
// RENDERING
// ============================================================================

/**
 * @event render:start — Render frame started
 * @event render:complete — Render frame completed
 * @event render:error — Render error. Payload: { error }
 */
export const RenderEvents = {
    START: 'render:start',
    COMPLETE: 'render:complete',
    ERROR: 'render:error',
};

/**
 * @event volume:projectionChange — Volume projection switched. Payload: { type }
 * @event volume:renderModeChange — Volume render mode changed. Payload: { mode }
 * @event volume:clippingUpdate — Volume clipping updated. Payload: { values }
 * @event volume:textureUpdate — Volume texture replaced. Payload: { texture }
 */
export const VolumeEvents = {
    PROJECTION_CHANGE: 'volume:projectionChange',
    RENDER_MODE_CHANGE: 'volume:renderModeChange',
    CLIPPING_UPDATE: 'volume:clippingUpdate',
    TEXTURE_UPDATE: 'volume:textureUpdate',
};

/**
 * @event coastline:dataLoaded — Coastline data loaded
 * @event coastline:projectionChange — Coastline projection changed. Payload: { projection }
 * @event coastline:visibilityChange — Coastline visibility toggled. Payload: { visible }
 * @event coastline:regenerated — Coastline mesh regenerated
 */
export const CoastlineEvents = {
    DATA_LOADED: 'coastline:dataLoaded',
    PROJECTION_CHANGE: 'coastline:projectionChange',
    VISIBILITY_CHANGE: 'coastline:visibilityChange',
    REGENERATED: 'coastline:regenerated',
};

// ============================================================================
// TIMELINE & ANIMATION
// ============================================================================

/**
 * @event timeline:play — Timeline playback started. Payload: { progress }
 * @event timeline:pause — Timeline playback paused. Payload: { progress }
 * @event timeline:progressChange — Timeline progress changed. Payload: { progress, isManual }
 * @event timeline:durationChange — Timeline duration changed. Payload: { duration }
 * @event timeline:speedChange — Speed multiplier changed. Payload: { speed }
 * @event timeline:modeChange — Campaign mode toggled. Payload: { showAllCampaigns }
 */
export { TimelineEvents } from '../ui/panels/TimelinePanel.js';

/**
 * @event animator:progressUpdate — Animator progress tick. Payload: { progress }
 * @event animator:playbackStart — Animator started. Payload: { progress }
 * @event animator:playbackStop — Animator stopped. Payload: { progress }
 * @event animator:playbackComplete — Animator reached end
 */
export { AnimatorEvents } from '../rendering/controllers/TimelineAnimator.js';

// ============================================================================
// TOOLS
// ============================================================================

/**
 * @event lasso:stateChange — Lasso tool state changed. Payload: { state }
 * @event lasso:modeChange — Lasso mode changed. Payload: { mode }
 * @event lasso:pathUpdated — Lasso path updated. Payload: { path }
 * @event lasso:clippingUpdate — Lasso clipping applied. Payload: { vertices }
 * @event lasso:cleared — Lasso selection cleared
 */
export const LassoEvents = {
    STATE_CHANGE: 'lasso:stateChange',
    MODE_CHANGE: 'lasso:modeChange',
    PATH_UPDATED: 'lasso:pathUpdated',
    CLIPPING_UPDATE: 'lasso:clippingUpdate',
    CLEARED: 'lasso:cleared',
};

// ============================================================================
// DATA LOADING
// ============================================================================

/**
 * @event data:load:start — Data loading started. Payload: { source, type }
 * @event data:load:progress — Loading progress. Payload: { percent, loaded, total }
 * @event data:loaded — Data fully loaded. Payload: { data, metadata }
 * @event data:load:error — Loading failed. Payload: { error, source }
 */
export const DataLoadEvents = {
    START: 'data:load:start',
    PROGRESS: 'data:load:progress',
    LOADED: 'data:loaded',
    ERROR: 'data:load:error',
};

// ============================================================================
// UI
// ============================================================================

/**
 * @event ui:panel:opened — Panel opened. Payload: { panelName }
 * @event ui:panel:closed — Panel closed. Payload: { panelName }
 * @event projection:changed — Projection switched. Payload: { type: 'planar'|'spherical' }
 * @event camera:moved — Camera position changed. Payload: { position, target }
 * @event viewport:changed — Viewport resized. Payload: { width, height }
 * @event selection:changed — Selection changed. Payload: { selection }
 */
export const UIEvents = {
    PANEL_OPENED: 'ui:panel:opened',
    PANEL_CLOSED: 'ui:panel:closed',
    PROJECTION_CHANGED: 'projection:changed',
    CAMERA_MOVED: 'camera:moved',
    VIEWPORT_CHANGED: 'viewport:changed',
    SELECTION_CHANGED: 'selection:changed',
};

// ============================================================================
// ERDDAP CONNECTOR
// ============================================================================

/**
 * @event erddap:dataset:imported — ERDDAP dataset imported. Payload: { dataset, schema }
 */
export { ERDDAPConnectorEvents } from '../ui/panels/ERDDAPConnectorPanel.js';
