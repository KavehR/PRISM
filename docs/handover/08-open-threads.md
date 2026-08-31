# Phase 8 — Open Threads

## Work in Progress That Is Half-Done

### 1. prism-app.html is still a god module (~7600 lines)

A series of extractions (AutoLoaders, DatasetEventRouter, NavigationHelpers, IHOSurfaceManager) reduced it from ~10K+ lines, but it still contains:
- All adapter factory functions (IHO gradients, seismicity adapter, MEDSEA loaders)
- Auto-load orchestration wiring
- Timeline adapter creation for every dataset type
- Elevation exaggeration fan-out
- Depth ruler
- All the bundle loader registrations (~400 lines)
- Inline event handlers that should be in DatasetEventRouter

The roadmap targets ~2000 lines. The extraction is maybe 60% done.

### 2. MetaCube plugin architecture

MetaCube runs as a parallel entry point (`MGS.2a.html`). The plan is to make it a PRISM plugin with:
- Plugin lifecycle (register, activate, deactivate, dispose)
- Dockable window with its own scene
- Geo Mode bridge (KEGG organisms → geographic markers on GEBCO)
- Registration-based Outliner node types (instead of hardcoded)

PRISM's OutlinerPanel already has ~150 lines of MetaCube-specific code (icon classes, event emission, tree building). This needs to become plugin-registered. The PRISM Outliner integration (Phase B) and ControlPanel integration (Phase D) are done, but the plugin boundary and Geo Mode are not started.

### 3. Two uncommitted MetaCube files

`libs/MGS.2.GUI.js` and `libs/MGS.2.geometry.js` show as modified in git status. These contain local changes that haven't been committed. The nature of the changes is unknown from git status alone.

### 4. GPU Tile Atlas (DEMTileRenderer)

Phases 1-3 done: `TileAtlas` class, GLSL3 shaders, renderer wiring. Three phases remain:
- Phase 4: LOD fallback (use coarser tile from atlas when fine tile isn't loaded)
- Phase 5: Spherical projection atlas
- Phase 6: CPU fallback flag (for browsers without OES_texture_float_linear)

The atlas works for planar GEBCO rendering. Spherical and fallback paths are incomplete.

### 5. DEM zoom stabilization

15 commits shipped addressing zoom transition glitches. Residual wobble/flicker persists at certain zoom level boundaries. Root cause analysis exists in `memory/project_dem_zoom_stabilization.md` but the fix is incomplete.

### 6. `getInitialValue` on all bridges

Only the DEM bridge implements `getInitialValue()` (which lets ControlFactory read live renderer state into sliders at build time). Volume, Tracking, IHO, TS, Coastline, WMS/WFS/WCS/SOS bridges all need it for complete hydration fidelity when loading .prism project files.

### 7. OPeNDAP `actual_range` bug

A 4-bug chain where HYCOM OPeNDAP currents import corrupts UU-P07 because `DASParser` ignores coordinate variables without `actual_range` attributes. Affects every non-ERDDAP DAP2 server. Documented in `memory/project_opendap_currents_bugs.md`.

---

## Known Bugs

### 1. Earthquake timeline dead after Convert-to-Static

After downloading a .prism file with "Convert to Static" and reloading it, the earthquake timeline doesn't play. Root cause: `_seismicityMaterials` state after the dispose/reload cycle. Documented in `memory/project_rds_enforcement.md`.

### 2. DEM zoom transition wobble

At certain zoom level boundaries, DEM tiles exhibit a 1-2 pixel wobble/shimmer during smooth zoom. Related to the `_renderedOffset` / `getOffsetDelta()` pipeline in DEMTileRenderer. 15 commits of fixes have reduced but not eliminated it.

### 3. WMS tile drift during fast pan

The WMS overlay composite can drift by 1 tile during fast panning sequences. The 40-commit fix chain handles most cases, but rapid pan→zoom→pan sequences can still produce a 1-frame misalignment.

---

## Known Limitations

### No build system

The app uses native ES modules with no bundler. This means:
- No tree shaking (all imports load fully)
- No minification of first-party code
- No TypeScript
- No source maps for vendored libraries
- Module count affects cold-load time (~100+ HTTP requests on first load)

This is deliberate — the developer values zero-config development over build optimization.

### Single-threaded texture extraction

Volume texture extraction runs on a Web Worker (`ViewportWorker`), but the worker can only process one extraction at a time (`_workerSeq` + `_pendingExtractDims`). During rapid pan/zoom, extractions queue up and the texture lags behind the viewport by 1-2 frames. The `_budgetSkippedTexture` flag handles the catch-up.

### No offline support

The app requires a running HTTP server (XAMPP Apache). No service worker, no cache manifest, no offline mode. The CORS proxy (`api/cors-proxy.php`) also requires the server for cross-origin data fetching.

### Browser support

Chrome/Chromium only (tested). Firefox works visually but is not tested automatically. Safari and Edge are untested. The app uses WebGL2, ES modules, import maps, `showOpenFilePicker`, and other modern APIs that may not work in all browsers.

### Memory management

There is no global memory budget. Loading many large datasets (multiple GEBCO tiles + UU-P07 + streamed volumes + S-111 + TS stations) can exhaust GPU memory. The only protection is the `WebGL context lost` handler in SceneFactory, which shows an overlay and attempts recovery.

---

## Deliberately Deferred Items

### GitHub repo hygiene

Per the roadmap, these are deferred until the R&D priorities (data streams, import formats, MetaCube plugin) are mature:
- Code of Conduct, SECURITY.md
- Issue templates, PR template
- CI workflow (GitHub Actions)
- README for public consumption

### Documentation

No user-facing documentation exists. No API documentation. The CLAUDE.md file and memory files serve as the de facto documentation, but they're written for an AI pair programmer, not for humans.

### prism.ciesm.org deployment

The production server exists and is accessible, but the deployment pipeline is manual (SSH + rsync). No automated deployment.

### Discord / community

Planned but not started. Part of the ship plan that's deferred behind R&D priorities.

---

## Decisions Made Provisionally and Never Revisited

### 1. Y-axis convention

Y=0 is sea level. Positive Y is up (above sea level). `WORLD_Y_PER_METER ≈ 8.33e-8` is derived from `VOLUME_SCALE.y / SCENE_DEPTH_METERS` where `SCENE_DEPTH_METERS = 6,000,000`. The 6M meter envelope was chosen to fit any dataset from atmosphere to deep mantle. This constant has never been revisited — changing it would require recalibrating every renderer's vertical positioning.

### 2. Elevation exaggeration defaults (103x surface, 250x depth)

These values produce a visually pleasing result for the Mediterranean at typical zoom levels. They are not physically motivated. Changing them would only affect the default appearance, not correctness.

### 3. Import map as cache-busting mechanism

The import map was chosen over URL hashing or ETags because it's the simplest zero-build approach. The version numbers are bumped manually. This works but means cache-bust versions can become stale if the developer forgets to bump them after a change.

### 4. FancyTree for the Outliner

jQuery + FancyTree is a heavyweight dependency for a tree widget. It was chosen because it provides lazy loading, drag-and-drop, and tri-state checkboxes out of the box. The MetaCube integration plan calls for replacing FancyTree with PRISM's own OutlinerPanel implementation, but this hasn't happened yet for PRISM proper — FancyTree remains.

### 5. CORS proxy as PHP

The CORS proxy is a PHP script running on Apache. It was chosen because the dev environment is XAMPP (Apache + PHP). In production (Rocky Linux + Apache), it works the same way. There's been no discussion of replacing it with a Node.js proxy or a CDN-based solution.

---

## Things a Newcomer Would Reasonably Assume Are Finished

### 1. The import pipeline

`DataImportPanel.js` exists (1180 lines) and handles CSV and XLSX imports for tracking data. A newcomer might assume it handles all import formats. It does not — volume (NRRD, NetCDF), GeoPackage, shapefile, and other scientific formats are either partially implemented or TODO.

### 2. The spin-off system

`SpinoffPanel.js` (2634 lines) and `SpinoffGenerator.js` exist and can produce standalone HTML files. But the generated spin-offs only cover a subset of dataset types (Volume, DEM, Coastline, Tracking). IHO surfaces, S-111 currents, TS water columns, WMS/WFS/WCS/SOS layers, and GeoTectonic features are not included in spin-offs.

### 3. The project file format

`.prism` files (ZIP format, `prism-project/v1` and `v2`) can save and load projects. But not all state round-trips correctly — MetaCube datasets are not serialized, not all bridges implement `getInitialValue` for hydration, and the earthquake timeline has a known reload bug.

### 4. The undo/redo system

`HistoryManager` and `DatasetHistoryManager` exist with a HistoryPanel UI. But the undo/redo coverage is incomplete — not all state changes are captured as history entries.

### 5. The multi-protocol Remote Data Stream

All 8 protocol adapters exist (ERDDAP, OPeNDAP, THREDDS, WMS, WFS, WCS, SOS, CMEMS). They all appear in the protocol dropdown. But their maturity varies: ERDDAP is battle-tested, OPeNDAP works for most servers, and the OGC services (WMS/WFS/WCS/SOS) handle the common cases but may fail on non-standard server responses.
