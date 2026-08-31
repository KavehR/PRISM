# Phase 6 — MetaCube and the Integration Seam

## What MetaCube Is

MetaCube is a biochemical pathway and metabolic network visualization system. It renders 3D cube grids representing reactions-in-pathways (where X = reactions, Y = pathways, Z-depth = relative abundance), KEGG metabolic network graphs, and hierarchical MetaDAG trees from metagenome samples.

It was originally a standalone application (`MGS.2a.html`) with its own jQuery UI-based GUI, then progressively integrated with PRISM's UI components (OutlinerPanel, ControlPanel, DockManager, EventBus).

The scientific domain is completely different from PRISM's: PRISM is oceanographic/geophysical visualization; MetaCube is metabolomics/genomics. They share a codebase because the same developer built both and the UI infrastructure is reusable.

---

## Current State

MetaCube works as a separate HTML entry point (`MGS.2a.html`) that imports both its own libraries (`libs/MGS.2.*.js`) and PRISM's UI modules (`src/ui/panels/OutlinerPanel.js`, `src/ui/components/ControlPanel.js`, etc.). It has its own Three.js scene, cameras, renderer, and render loop. It does not share PRISM's `APP` object directly — it creates a shim `APP` with the subset of properties MetaCube needs.

There are ~90 commits with the `(metacube):` prefix, covering the integration of PRISM UI components, cross-view highlighting via EntityRegistry, KEGG loaders, SON (Stratified Orthogonal Network) visualizations, and MegaGraph construction.

---

## Internal Architecture

### Core files

| File | Purpose |
|------|---------|
| `MGS.2a.html` | Entry point (HTML + inline init) |
| `libs/MGS.2.js` | Data model: Gene → Enzyme → Reaction → Pathway → Metabolism → Organism hierarchy |
| `libs/MGS.2.geometry.js` | Three.js rendering: InstancedMesh cube grids, pathways scene, post-processing (bloom) |
| `libs/MGS.2.GUI.js` | UI: file I/O, menu bar, settings panel, tree initialization |
| `libs/MGS.2.state.js` | `MC` singleton namespace (data, scene, ui, selection, hover, functions) |
| `libs/mc-entity-registry.js` | Centralized entity Map: keggId → Entity with bidirectional relationships |
| `libs/mc-interaction.js` | Hover/breathe/tooltip system, cross-view dimming, category highlighting |
| `libs/mc-render-panel.js` | Independent WebGL viewport panels (RenderPanel + RenderPanelManager) |
| `libs/mc-dialog.js` | Vanilla draggable/resizable dialog (replaces jQuery UI `.dialog()`) |
| `libs/kegg/KEGGLoader.js` | KEGG REST API client |
| `libs/kegg/KEGGRenderer.js` | KEGG graph → 3D mesh |
| `libs/kegg/NetworkRenderer.js` | Alternative force-directed network layout |
| `libs/kegg/MegaGraph.js` | Pre-built offline compound↔reaction↔pathway graph (~12K reactions) |
| `libs/kegg/MegaGraphBuilder.js` | Constructs MegaGraph from KEGG API |
| `libs/kegg/StringLoader.js` | STRING-DB protein interaction networks |
| `libs/kegg/ReactomeLoader.js` | Reactome pathway hierarchies |
| `css/MGS.2.css` | MetaCube-specific styles |
| `fonts/MGS2MENU.TTF` | MetaCube menu font |

### Maturity assessment

| Component | Maturity | Notes |
|-----------|----------|-------|
| Core data model (`MGS.2.js`) | Mature | Stable hierarchy, no recent changes |
| InstancedMesh rendering | Mature | Works, but geometry.js is 4000+ lines with legacy patterns |
| PRISM OutlinerPanel integration | Done | MetaDAG tree nodes render in Outliner with custom icons |
| PRISM ControlPanel integration | Done | Dataset controls rebuild on ACTIVE_DATASET_CHANGED |
| EntityRegistry | Done | Cross-view selection works, ~12K reactions pre-populated |
| Cross-view highlighting | Done | Hover in one panel highlights in another via EntityRegistry |
| KEGG loaders | Working | REST API client, network renderer, SON overlays all functional |
| MegaGraph | Working | ~8155 reactions built, neighborhood extraction works |
| RenderPanel system | Working | Independent canvases with orbit controls, tiled layout |
| File I/O | Functional but duplicated | Uses its own file picker logic, not PRISM's |
| McDialog | Working | Replaces jQuery UI dialogs, keeps CSS class names for compat |

---

## Every Point of Contact with PRISM Today

### 1. APP shim object (`MGS.2a.html`)

MetaCube creates a shim `window.APP` with these PRISM components:

```javascript
window.APP = {
    projectManager,          // PRISM's singleton
    controlPanel,            // PRISM's ControlPanel instance
    controlFactory,          // PRISM's ControlFactory
    outlinerPanel,           // PRISM's OutlinerPanel
    dockManager,             // PRISM's DockManager
    keggRenderer: null,      // MetaCube-owned
    trackingRenderer: null,  // Stub (MetaCube has no tracking)
    volumeRenderer: { unregisterDataset() {} },  // Stub
};
```

This is a **partial shim**, not the full APP object. MetaCube reaches into PRISM's project system and UI but stubs out rendering components it doesn't use.

### 2. OutlinerPanel (`src/ui/panels/OutlinerPanel.js`)

OutlinerPanel has MetaCube-specific code:

- **Icon classes** (~lines 478-526): `dataspec-metadag-sample`, `dataspec-metadag-pathway`, `dataspec-metadag-reaction`, `dataspec-metadag-item`, `dataspec-kegg-network`, `dataspec-kegg-category`, `dataspec-kegg-pathway`, `dataspec-kegg-compound`
- **Node activation** (~lines 746-762): MetaDAG clicks emit `eventBus.emit('metadag:node:selected', ...)`, KEGG clicks emit `eventBus.emit('kegg:node:selected', ...)`
- **Visibility toggles** (~lines 879-900): `_toggleMetaDAGVisibility()` and `_toggleKEGGCategoryVisibility()` emit `'metadag:visibility:changed'` and `'kegg:visibility:changed'`
- **Tree building** (~lines 1846-1877): `_buildMetaDAGChildren()` converts MetaDAG hierarchy to FancyTree nodes

This is the deepest integration — PRISM's OutlinerPanel explicitly knows about MetaCube's data model types.

### 3. Dataset.js DataSpec enum

Two MetaCube-specific enum values:
```javascript
KEGG_NETWORK: 'KEGG Network',
METAGENOME: 'Metagenome',
```

These are recognized by OutlinerPanel's icon dispatch and by any code that switches on DataSpec values.

### 4. EventBus events

MetaCube listens to and emits these events:

| Event | Direction | Purpose |
|-------|-----------|---------|
| `project:activeDataset:changed` | PRISM → MetaCube | Rebuild controls |
| `metadag:node:selected` | PRISM Outliner → MetaCube | Node selection |
| `metadag:visibility:changed` | PRISM Outliner → MetaCube | Eye toggle |
| `kegg:node:selected` | PRISM Outliner → MetaCube | KEGG entity selection |
| `kegg:visibility:changed` | PRISM Outliner → MetaCube | KEGG visibility |
| `MC_UI:ready` (window event) | MetaCube → MetaCube | Triggers scene setup |

### 5. ProjectManager

MetaCube registers its datasets in PRISM's `projectManager`:
- Calls `projectManager.addDataset()` to register MetaDAG and KEGG datasets
- Uses `projectManager.setActiveDataset()` to trigger UI rebuilds
- Relies on `projectManager.getDataset()` for lookups

### 6. DockManager

MetaCube's RenderPanel is registered with PRISM's DockManager via `applyDockableBehavior()`. The RenderPanelManager calls `dockManager` to get panel insets for tiling.

### 7. ControlPanel

MetaCube uses PRISM's ControlPanel for dataset-specific controls. The `ACTIVE_DATASET_CHANGED` handler rebuilds controls per dataset. Boolean operations UI (`mcState.ui._booleanOpsElement`) is appended to the ControlPanel for Metagenome datasets.

---

## What MetaCube Duplicates Rather Than Reuses

| Capability | PRISM has | MetaCube has | Why duplicated |
|-----------|-----------|-------------|----------------|
| File I/O | MenuBar > Import | `createFileGUI()` hidden inputs | MetaCube predates PRISM's import pipeline; not yet consolidated |
| Modal dialogs | `PrismDialog.js` | `McDialog` + `_mcModal()` | McDialog was built before PrismDialog existed; keeps jQuery UI CSS classes for visual compat |
| Rendering loop | `animate()` in prism-app.html | `RenderPanelManager` rAF loop | Intentional — MetaCube runs in separate canvases |
| Three.js scene | `APP.scene` | `mainScene`, `pathwaysScene`, per-panel scenes | Intentional — MetaCube's 3D content is unrelated to PRISM's geographic content |
| Orbit controls | `PrismOrbitControls` | Three.js stock OrbitControls per panel | MetaCube doesn't need dive-through or pole-lock removal |

---

## Integration Work Done and Deliberately Deferred

### Done
1. jQuery UI dependency removed from MetaCube (replaced with vanilla `McDialog`, PRISM `MenuBar`)
2. FancyTree outliner replaced with PRISM `OutlinerPanel` (MetaDAG tree nodes render natively)
3. Global variables migrated from `window.*` to `MC.*` namespace
4. Cross-view entity selection via `EntityRegistry`
5. Multi-viewport RenderPanel architecture (independent canvases)
6. ControlPanel integration (schema-driven controls per MetaCube dataset)
7. DockManager integration (MetaDAG panel docks/tiles with PRISM panels)

### Deliberately deferred
1. **Plugin API**: MetaCube is not yet a PRISM "plugin" in the formal sense — there's no plugin lifecycle, registration point, or isolation boundary. It's a parallel entry point that happens to import PRISM modules.
2. **Geo Mode bridge**: The killer feature — organisms from KEGG/NCBI carry georeference metadata that maps as markers on GEBCO/DEM, linking metabolic and geographic views — is planned but not started.
3. **DataSpec metadata fields**: `keggMetadata` and `metadagMetadata` are not declared in `Dataset.js`'s constructor. They would need to be added alongside `s111Metadata`, `tsMetadata`, etc.
4. **Serialization**: MetaCube datasets are not serialized to/from `.prism` project files.
5. **File I/O consolidation**: MetaCube's file picker should use PRISM's import pipeline.
6. **Dialog unification**: `McDialog` should be replaced with `PrismDialog`.

---

## Stable vs. In-Flux PRISM API Surface

### Stable enough for MetaCube to depend on

| API | Notes |
|-----|-------|
| `projectManager.addDataset()` / `getDataset()` / `setActiveDataset()` | Core project model, stable |
| `eventBus.emit()` / `eventBus.on()` | Singleton event bus, stable |
| `OutlinerPanel` tree data model (FancyTree node format) | Stable, but MetaCube-specific code is embedded in the panel |
| `ControlPanel.buildSchema()` / `ControlFactory` | Schema-driven, stable pattern |
| `DockManager` + `applyDockableBehavior()` | Stable docking interface |
| `DataSpec` enum values | Adding new values is safe; changing existing ones breaks things |
| `MenuBar` component | Stable menu structure |

### Still in flux

| API | Why |
|-----|-----|
| `Dataset` metadata fields | New metadata buckets (keggMetadata, metadagMetadata) need to be added |
| APP object structure | Properties are still being added/moved; the APP shim in MGS.2a.html would need updating |
| `.prism` project file format | No MetaCube round-trip serialization yet |
| Import pipeline | Smart importer is being expanded; MetaCube's file I/O should eventually integrate |
| Plugin lifecycle | Doesn't exist yet; MetaCube integration is the motivating use case |

---

## Provisional Decisions a Newcomer Should Not Mistake for Final

1. **The separate entry point** (`MGS.2a.html`) is a transitional state, not a design choice. The plan is for MetaCube to run as a plugin within `prism-app.html`, in a dockable window with its own scene.

2. **The APP shim** with stub volumeRenderer/trackingRenderer is a workaround, not an abstraction layer. When plugin mode arrives, MetaCube would receive a proper plugin API instead.

3. **The embedded MetaCube code in OutlinerPanel** (icon classes, event emission, tree building) is a convenience integration, not the intended plugin boundary. A proper plugin would register its node types with the Outliner via a registration API rather than being hardcoded.

4. **Two modified-but-uncommitted files** (`libs/MGS.2.GUI.js` and `libs/MGS.2.geometry.js`) appear in `git status`. These contain local work-in-progress MetaCube changes that haven't been committed. The tracked versions are the last committed state.
