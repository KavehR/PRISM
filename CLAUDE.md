# PRISM Project Guidelines

## Project Overview
PRISM (Platform for Real-time Interactive Scientific Multi-dimensional visualization) is a WebGL-based 3D volumetric data visualization application built with Three.js.

## Accessibility — Persist Kaveh's Ideas Immediately (VERY IMPORTANT)

Typing is costly for Kaveh. The moment I understand a new idea, spec, or
TODO from him, I write it down immediately **in the same turn** — to
`roadmap.md` for feature TODOs, a memory file for cross-session context, or
both. Never defer, never paraphrase a detailed spec down to a one-liner,
never rely on conversation memory. A session crash / drop loses verbatim
intent, and making Kaveh re-type is a real burden. See
`memory/feedback_capture_ideas.md` for the full rule.

## Browser & test policy
- **Tests:** Chrome only, via `npm run test:*`.
- **Firefox:** visual verification only, opt-in via
  `claude --mcp-config .claude/firefox.mcp.json`.
- See `memory/feedback_testing.md` for full policy.

## Sources of truth
- **Git** (`git log`, commit messages, diffs) is the canonical record of what changed and why.
- **`/memory`** (user-level) holds durable preferences, feedback, and cross-session project context.
- **The user's current message** is the authoritative statement of current intent.

Do not introduce a fourth source (session journals, running logs, narrative prompt archives). They go stale, compete with git/memory for authority, and prime future sessions on outdated plans.

## Session Splitting
When a task is too large for one session, split it and prepare a self-contained restart prompt for the next session. Include: (1) what was done (cite commits), (2) what remains, (3) which files/lines to touch, (4) any gotchas discovered. Start the next session with `/effort max` and paste the prompt.

## Testing Protocol

### Automated Test Suite (`@playwright/test`)
PRISM uses Playwright for automated UI/integration testing.

### When to run tests
After edits to `src/**`, `prism-app.html`, or shader files (`**/*.glsl`, `**/*.vert`, `**/*.frag`), run the matching `npm run test:<category>` — controls for rendering/shaders, panels for UI, camera for camera code.
After routine fixes: the fast lane (`npm run test:fast`) plus the heavy files of the area the change touches. The whole suite (`npm test`, both lanes) at milestones: the end of a pass or phase, before a release, or when Kaveh asks. The heavy files and their areas: `HEAVY` in `playwright.config.mjs`.
Do NOT run tests after edits to: `memory/**`, `docs/**`, any `.md` file, `.claude/**`, config files, or comment-only changes.
Never run two `npm test` invocations concurrently.

```bash
npm test                  # Run all 1,166 tests in 231 files (every folder below except stress; ~19 min at 3 workers on the GPU, ~1.1 h on SwiftShader; counts 2026-10-27)
npm run test:fast         # Fast lane: every file but the heavy ones (HEAVY in playwright.config.mjs)
npm run test:heavy        # Heavy lane: the HEAVY files only (flight page, spin-off page, boots, layers, camera)
npm run test:smoke        # 33 smoke tests (app loads, globals, example recipes)
npm run test:controls     # 59 control tests (schema-driven UI per dataset type)
npm run test:panels       # 249 panel tests (Remote Data protocols, docking, data analysis)
npm run test:camera       # 104 camera tests (camera transitions, bathymetric flight)
npm run test:projection   # 11 projection tests
npm run test:import       # 37 import tests
npx playwright test tests/unit   # 526 unit tests (no npm script)
npx playwright test tests/visual # screenshot tests of panels and dialogs (references beside the file, ≤ 0.1% of pixels may differ; an intended look change: add --update-snapshots, renew in the same commit)
npm run test:stress       # 6 stress tests (separate config, not part of npm test)
npm run test:report       # Open HTML test report
```

**Prerequisites**: XAMPP Apache must be running (serves app at `http://localhost/prism/`). Chromium browser installed via `npx playwright install chromium`.

**Test Process Discipline (Windows 11):**
- **DEFAULT: multi-worker** — `npm test` runs parallel chrome-headless-shell workers. `--workers=1` is NO LONGER the default — only add it as an emergency fallback if a specific run actually misbehaves. Orphans of a killed run are cleaned at the next session start (hooks below).
- **STILL BANNED:** never launch **multiple `npm test` invocations concurrently** — the ban is on parallel *commands*, not parallel workers within one command. In-flight concurrent commands pin CPU/RAM and can destabilize the system.
- Always wait for one test run to complete before starting another. Use `run_in_background: true` + Monitor for long runs; don't issue multiple foreground invocations.
- **Low priority (not on CI):** `tests/global-setup.mjs` (both configs) drops the runner to BelowNormal before its workers start; workers and browsers inherit it. Chrome raises its own GPU process (headless WebGL draws there) to AboveNormal at launch, so every 5 s any chrome-headless-shell above BelowNormal is moved down.
- **GPU (since 2026-10-26):** on Windows off CI, headless Chromium draws WebGL on the graphics card (`GPU` flags in `playwright.config.mjs`: ANGLE / Direct3D 11); CI and other systems keep SwiftShader (the CPU). A test that passes on SwiftShader but fails on the GPU likely leaned on slow frames: report it, don't paper over it.
- **No Playwright-MCP browser checks while a test run is going:** the MCP browser competes for the CPU and pushes tests into load timeouts; wait for the run to end.
- If the system becomes sluggish mid-run: let it finish if possible; else `powershell -Command "Get-Process -Name 'chrome-headless-shell','node' -ErrorAction SilentlyContinue | Stop-Process -Force"` (note: also kills MCP servers, which relaunch automatically).
- The 2 persistent Node.js processes that relaunch after kill are MCP servers managed by the Claude Code harness — they are expected and harmless.

### Playwright MCP Cleanup
```bash
powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1            # safe during a run: orphan test browsers/workers + unused temp folders
powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -TempOnly  # unused temp folders only
powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -Kill      # between sessions — also kills MCP servers
```
Hooks in `.claude/settings.json`:
- **SessionStart** (startup) runs the default mode: stops test browsers and workers whose launching process is gone — never a live run, an MCP server or itself — and deletes the `%TEMP%\playwright*` folders only while no test browser or test run is alive.
- **SessionEnd** runs `-TempOnly`: the same folder rule; stops nothing.
- Audit log `%TEMP%\prism-cleanup.log` (rotated at 200 KB). Preservation regex covers both `@playwright/mcp` and `@playwright\mcp` so harness nodes are never touched.
- Hook `matcher` matches tool names (`Bash`), not commands; a command rule goes in the hook's `if` (`"if": "Bash(npm test*)"`). A `"shell": "powershell"` hook runs as `pwsh -Command <text>`, so its text is in its own process's command line.

Prefer `npm test` over MCP browser tools for structural checks — only use MCP browsers for visual/rendering verification.

### Test Directory Structure
```
tests/
├── global-setup.mjs             # Test runs yield the CPU (BelowNormal; Chrome's GPU process moved down)
├── fixtures/
│   └── prism-app.fixture.mjs   # Shared fixture: navigates, waits for init, collects errors
├── helpers/
│   ├── app-helpers.mjs          # Reusable evaluate helpers (activateDataset, getVisibleFolders, etc.)
│   └── known-errors.mjs         # Known error patterns to filter (lz4, ResizeObserver, favicon)
├── smoke/                       # App initialization tests
├── controls/                    # Schema-driven control tests per dataset type
│   ├── global-controls.spec.mjs
│   ├── volume-controls.spec.mjs
│   ├── dem-controls.spec.mjs
│   ├── coastline-controls.spec.mjs
│   ├── tracking-controls.spec.mjs
│   └── rapid-switching.spec.mjs
├── camera/                      # Camera stability and transition tests
│   └── camera-transitions.spec.mjs
└── panels/                      # Dockable panel tests
    ├── erddap-panel.spec.mjs
    └── docking.spec.mjs
```

### Adding a New Test
1. Create `tests/<category>/your-test.spec.mjs`
2. Import the shared fixture: `import { test, expect } from '../fixtures/prism-app.fixture.mjs';`
3. Use `prismPage` (not `page`) — it provides a fully-loaded PRISM page with console error collection
4. Use helpers from `app-helpers.mjs` for common operations (dataset switching, folder inspection)
5. Run `npm test` to verify

### Shared Fixture (`prismPage`)
- Navigates to `/prism/prism-app.html`
- Installs `bundledId(key)` in the page (`tests/helpers/bundled.mjs`): the app keeps no ids for its bundled data, tests find it by source (`src/app/BundledData.js`, keys `uup07`, `gebco`, `vgg`, `yelkouan`, `coastlines`, `coastlinesHD`, …). Self-booting specs call `installBundledIds(page)` before `page.goto`
- Waits for `APP.controlPanel` and the bundled UU-P07, Yelkouan and GEBCO datasets (30s timeout)
- Collects console errors into `page._prismConsoleErrors`
- After each test, logs unexpected errors (filtered through `known-errors.mjs`)

### Visual / Rendering Testing
Automated tests verify structural correctness (folders, controls, panels exist with right content). **Visual and rendering concerns require manual verification** by the user in a live browser — the test suite cannot assess look-and-feel, shader output, or interaction ergonomics.

### Common Manual Test Scenarios
- New Project (File > New Project or Ctrl+N)
- Import Data (File > Import Data or Ctrl+I) with `data/sat_world.bin`
- Outliner panel (1 or Ctrl+Shift+1) for dataset management
- History panel (2 or Ctrl+Shift+2) for undo/redo
- Performance Monitor (3 or Ctrl+Shift+3), Remote Data Stream (4 or Ctrl+Shift+4), Gradient Editor (5 or Ctrl+Shift+5), Data Analysis (6 or Ctrl+Shift+6)
- Panel shortcuts use `e.code` (physical key) — both alpha and numpad digits work
- Plain digit shortcuts are skipped in input fields; Ctrl+Shift always fires
- NEVER use F-keys or Ctrl+H for shortcuts — they conflict with browser defaults (F5=reload, Ctrl+H=history)
- Projection switching (Planar/Spherical)
- Visibility toggles in Outliner

## Vendor Library Protection (Three.js)
Modifications to Three.js source (`libs/three.js-master/src/`), build outputs (`libs/three.js-master/build/`), addons, or internal behavior require:
1. Exceptional necessity justification: why no supported public API, PRISM-owned material, or PRISM-owned helper can achieve the goal
2. Prior written proposal covering: alternatives considered, affected files, risks, and maintenance costs
3. Review by Shyrka through Kaveh — agents cannot supply this review themselves
4. Kaveh's explicit specific authorization — generic task or filesystem approval is insufficient

Scope: source files, bundled builds, addons, internal hooks, disguised overrides (prototype/private-closure patches, runtime module rewriting, loader interception, hidden copied renderers). Supported public APIs and PRISM-owned materials/helpers (e.g. companion meshes, custom shaders, application-side geometry) are permitted without this gate.

## Key Files
- `prism-app.html` - Main application entry point (bridge functions, init, event wiring)
- `src/project/Dataset.js` - Dataset model with `getControlSchema()` and `inferControlSchema()`
- `src/project/ProjectManager.js` - Dataset registry and active dataset management
- `src/rendering/renderers/VolumeRenderer.js` - Volume rendering
- `src/rendering/renderers/CoastlineRenderer.js` - Coastline overlay
- `src/rendering/renderers/DEMTileRenderer.js` - DEM tiled renderer (GEBCO, VGG)
- `src/rendering/renderers/S111Renderer.js` - S-111 surface current arrows, trails, coordinate helpers
- `src/rendering/renderers/TSRenderer.js` - Tropical Signals DVR water column, multi-station registry
- `src/ui/components/ControlPanel.js` - Visualization controls (global + dataset zones)
- `src/ui/components/ControlFactory.js` - Schema-to-UI factory (per-dataset controls)
- `src/ui/DockManager.js` - Windows' layout coordinator: docks (bottom/top panels respect left/right insets), front order, minimized tabs, maximized windows
- `src/ui/mixins/DockablePanelMixin.js` - A panel's window behaviour: title-bar buttons, drag, resize, dock
- `src/ui/panels/OutlinerPanel.js` - Dataset browser panel (a type's child rows: registration `outliner.activate(d, node, event)` when clicked, `outliner.hover(d, node, entering)` when hovered)
- `src/ui/panels/HistoryPanel.js` - Undo/redo history panel
- `src/ui/panels/ConsolePanel.js` - Console window (prism-app only): what the page logged, captured from its start by the script at the top of prism-app.html (`window.prismConsole`); status bar button, Windows > Console
- `src/ui/panels/SpinoffPanel.js` - Create Spin-off dialog (Phase 5: precision controls)
- `src/ui/panels/TimelinePanel.js` - Animation timeline (dockable, auto-docks bottom)
- `src/ui/panels/RemoteDataPanel.js` - Remote Data Stream panel (multi-protocol, replaces ERDDAPConnectorPanel)
- `src/ui/panels/DataAnalysisPanel.js` - Sting Ray-Probe Profiler (volume/DEM depth sampling)
- `src/data/adapters/ProtocolAdapter.js` - Abstract protocol adapter interface
- `src/data/adapters/ERDDAPAdapter.js` - ERDDAP protocol adapter (wraps ERDDAPLoader)
- `src/data/loaders/ERDDAPLoader.js` - ERDDAP API client
- `playwright.config.mjs` - Test configuration
- `tests/fixtures/prism-app.fixture.mjs` - Shared test fixture

## Shader Debugging with Spector.js
**IMPORTANT**: When ANY rendering issue occurs (visual artifacts, incorrect output, black screen, missing geometry, wrong colors, shader errors), proactively use Spector.js to capture a frame and inspect the WebGL state before asking the user for more details.

1. **Spector.js is available** at `libs/spectorjs/spector.bundle.js`

2. **prism-app.html loads it when its address carries `?spector`** (e.g. `http://localhost/prism/prism-app.html?spector`) and exposes `window._spector`; open the capture UI from the console with `_spector.displayUI()`. Other pages (MetaCube's plugins/metacube/index.html, spin-offs) don't load it — add this there temporarily:
   ```html
   <script src="libs/spectorjs/spector.bundle.js"></script>
   <script>
       var spector = new SPECTOR.Spector();
       spector.displayUI(); // Shows floating UI to capture frames
   </script>
   ```

3. **What Spector.js captures**:
   - All WebGL draw calls in a frame
   - Shader source code (vertex + fragment)
   - Uniform values at each draw call
   - Texture states and framebuffer contents
   - WebGL state (blending, depth test, etc.)

4. **Where the shaders live**:
   - Volume (ISO/MIP), coastline and DEM shaders are inline GLSL strings in `VolumeRenderer.js`, `CoastlineRenderer.js` and `DEMTileRenderer.js`
   - IHO surface shaders are files in `src/rendering/shaders/iho/` (`surface.vert.glsl`, `surface-sphere.vert.glsl`, `surface.frag.glsl`), fetched at runtime by `FieldSurface.js`
   - Modules' volume effects (`typeRegistry.registerVolumeEffect`, e.g. the earthquake shockwave in `src/modules/seismology/shockwave.js`) sit once in both volume shaders, each behind its `VOLUME_EFFECT_<ID>` define, switched on per volume when first used

## Architecture Notes
- **APP object state**: No id slots for bundled data: code and tests find it by source (`src/app/BundledData.js`: `bundledDataset(projectManager, 'gebco')`, `isBundled(ds, 'uup07')`). Viewport state (sourceRegion, viewportSize, fractionalOffset, keys, moveSpeed) lives on `viewportManager` (not APP). Volume textures: `volumeTexture` and `sphericalTexture` live on `VolumeRenderer` (use `createPlanarTexture()`, `createSphericalTexture()`, `applyProjectionTexture(mode)`). Raw world data (`worldData`) lives on `viewportManager`. Both managers are exposed as `APP.projectManager` and `APP.viewportManager` for cross-module access.
- **Dataset visibility** is controlled exclusively via the Outliner panel's eye toggle. There is no separate Display folder — the Outliner is the single authority for show/hide.
- VolumeRenderer visibility is controlled via `setProjection()`, not `.visible`
- CoastlineRenderer visibility is controlled via `setVisible()` method
- Datasets are managed by ProjectManager singleton
- EventBus is used for component communication
- Volume shaders use raymarching for ISO-surface and MIP rendering
- **Threshold sliders** use normalized 0-1 range (matching `VolumeRenderer.setRangeMin/Max`). The `'K'` formatter in ControlFactory converts 0-1 to display Kelvin. Never use physical value ranges (e.g., -400/400) for slider min/max.
- **Init activation order**: Coastline auto-activated during `initCoastlineRenderer()` before handler exists. Volume activated in `autoLoadTestData()` after handler. `OutlinerPanel._onDatasetSelected()` always fires `setActiveDataset` (no skip-if-same-ID).
- Site uses WordPress + Elementor — do NOT block wp-admin paths in security configs
- **Viewport-relative coords**: CoastlineRenderer and TrackingRenderer both use: lat/lon → [0,1] viewport-normalized → `(norm - 0.5) * meshScale` for scene position.
- **Module caching**: no `?v=` version numbers; browsers re-check `src/` on every visit (`src/.htaccess`). The one import map (libraries by name) is `src/app/importMap.json`; `node tools/import-map.mjs` writes it into prism-app.html, MetaCube's page (plugins/metacube/index.html), the flight, the Yelkouan page and the spin-off template; tests take theirs from the same file (`importsFor`). Every library pages load is vendored in `libs/` (a clone runs without `npm install`; root `node_modules/` = dev tools only); `tests/unit/import-map.spec.mjs` checks both.
- **Heavy data (data home)**: tile pyramids, volumes, tracks and the like are not in git. `data/home.json` names their paths and the server holding them (prism.ciesm.org/app/). `readDataHome()` (`src/utils/appUrls.js`) runs once at each page's start: an install with its own copy (the check file, a GEBCO z0 tile) reads everything from itself; a fork reads those paths from the data home, and settings, bundles, examples, metadata and `api/*.php` from itself. `data/.htaccess` sends the cross-origin header. `tests/unit/heavy-data.spec.mjs` keeps them out of git (no tracked file over 5 MB); `tests/panels/data-home.spec.mjs` boots a fork against 127.0.0.1.
- **Plugins**: `data/plugins.json` (`prism-plugins/v1`) lists the install's plugins, one `plugins/<id>/` folder each (its `plugin.json`: name, description), and in `off` those it keeps unticked until a browser ticks them (Hello world); prism-app (only) imports each light entry `plugins/<id>/index.js` at start (`src/app/Plugins.js`, before the boot restores datasets), but those off in this browser (its own choice, else the install's `off`): it registers its types (and its Visualization Controls sections: `typeRegistry.registerControlSection({id, applies, build, refresh?})`, placed by PRISM under the selection's folders, built once and kept; a schema entry's `folderOpen: true` opens its group's folder; a type without map layers saved in project files brings its datasets back itself: registration `reopen(dataset)` → whether it did, read by `src/app/Bundles.js` — MetaCube's rows: the project's `.mgp` embedded, the network by source and id) and may export `load(scope)` (its scope for this load: `scope.dispose(fn)`, `scope.listen(target, type, fn)`; PRISM runs them at switch-off, after `unload`, newest first; the next load hands a new scope), `menu` (a top-level menu, before About), `onAction(action, item, app)` and `unload(app)` (switched off in the page; `false` keeps it on). Logo > Plugin Manager… (prism-app only) lists them, a checkbox each: unticked, `unload` runs and its menu goes; ticked, it loads and its menu comes back; the choice stays in this browser (localStorage `prism.plugins.off` / `prism.plugins.on`) and wins over the install's. Core never imports a plugin. MetaCube = `plugins/metacube/` (its own page `index.html`; `start.js` runs what its modules do once opened; styles scoped to `.metacube` elements). Its MetaCube > Create > Organism window (`mc-organism-panel.js`; search and identity across KEGG, NCBI, OBIS and GBIF: `mc-organism-sources.js`; a KEGG genome's rows: `mc-kegg-metabolism.js`, shared with `tools/venn_convert.js`) adds organisms to the open project, opening their metabolism in the MetaSON view (was SON; its header names the network's source endpoint: KEGG, Reactome, STRING, its row in that Outliner folder; a selection in it, the Outliner or the MetaCube view locks it until an empty click in either view, a box below its header naming it: `_sonLock` in MGS.2.GUI.js; KEGG's global map, their reactions lit; a species without a KEGG genome: its nearest relative's, `organism.relative`) and the MetaCube view (was MetaDAG; its header names its samples' source: MetaDAG, KEGG) once one brings reactions. Its Geo markers (`mc-geo-markers.js`, contract §8): a sample's organism (`sample.organism`) brings its species' NCBI BioSample sites, OBIS and GBIF records (`mc-occurrences.js`; GBIF's without OBIS's) as vector-features rows, one per source (`dataMetadata.ownHeights`: points at their GeoJSON altitude in metres, Placement Data, never under the ground; `pointSize`; `taxon`: source, id, species name), linked both ways by the species' name (layer `blink()`; `VECTOR_FEATURES_CLICKED` when a feature's tooltip is pinned, layers' `hoverClicked`); a row's species picture (`dataMetadata.picture`: Wikipedia's from Commons, `mc-pictures.js`) and a GBIF record's own photo (feature `_picture`) show in the point tooltips (`featureTooltipHTML`: fields as text, `_` fields hidden); tests stand NCBI in (`tests/helpers/ncbi.mjs`) and the other sources (`tests/helpers/organisms.mjs`).
- **Examples saved again**: an example opened from the Examples menu (JSON `data/examples/<key>.prism`) is `projectManager.example` ({file, data, baseline}); File > Save offers **Example** first (`saveExample`, `src/project/ExampleFile.js`): its own file as read (recipes, texts, name, author) with the view (its clipping box only when it cuts something: the arrow keys leave one on the frame's edges) and selection shown and the control values changed since it opened, as `settings` ({bundle: {entry name: {control id: value}}}, added to its own; no entries, no panel layout; JSON written as by hand). The bundle loader starts the datasets from them (`Bundles.step(name, {settings})`; each dataset a bundle adds knows its entry: `_bundleEntry`); an older step's eye leaves one the settings set. The ZIP example (earthquakes-uup07) saves as a project.
- **Outliner groups**: Datasets with `dataMetadata.group` are nested under a group folder in the Outliner. Known groups: "CIESM C1" (globe), "CNES / NASA" (satellite), "CIESM HMS" (bird), "IHO S-111" (anchor), "IHO S-102" (anchor), "IHO S-104" (anchor), "CIESM Tropical Signals" (palm). Group icons mapped in `OutlinerPanel._buildTreeData()`. A sub-folder inside the group: the type's tree `subgroup` (TS stations, GEOTRACES sections), else the dataset's own `dataMetadata.subgroup` (saved with `GROUP_FIELDS`): one eye shows and hides its rows, a click selects them as a group (C6's "Tsunami flood risk": Depth colours + Outlines, Kaveh 2026-11-11 "One eye for both").
- **Dataset names**: "UU-P07 - Mantle Temperature Anomalies" (volume), "SWOT - VGGA 2025" (DEM), "Yelkouan Tracking" (tracking), "S-111 Surface Currents" (IHO S-111 group), "S-102 Bathymetry" (IHO S-102 group), "S-104 Water Level" (IHO S-104 group)
- **activeGroupId**: `projectManager.activeGroupId` / `activeGroupChildren` — mutually exclusive with `activeDatasetId`. Click group node in Outliner → `setActiveGroup(key, childIds)` fires `ACTIVE_GROUP_CHANGED`. Click dataset → clears group. Eye toggles on groups cascade to all children (tri-state). "Go to layer" aggregates all children bounds. Multi-child groups get merged controls (`createMergedBridge`) and a composite timeline. Single-child groups early-return to per-dataset paths (no group header). `_clearGroupState()` consolidates cleanup (placeholder + composite timeline) — both handlers call it at the top.
- **Zoom behavior**: `ViewportManager.zoomViewport()` preserves ROI aspect ratio after clamping and stores `_zoomCenter` so zoom-out/zoom-in returns to the same location. Panning and `setViewportFromGeo` clear the stored center.
- **Globe data viewport** (Kaveh 2026-11-14): `viewportManager.globe` (`GlobeViewport.js`): a centre frame (quaternion) + box = the plane's view (Kaveh 2026-11-15, "One data viewport for both": `width` × `height` in degrees, 2:1 at the world view, handed over as the plane draws it: `planeView()`, the continuous sizes; the clipping box's own size when it is not the view); keys move the data, the mouse the camera (Kaveh 2026-11-15, "Globe turns, camera stays"): on the globe the arrows turn the globe under the camera as Blender's turntable ("Like the mouse": left / right about the polar axis, up / down about the centre's east, over the poles, sideways reversed past one; its up's angle from north saved as `heading`), + / − (off since Kaveh 2026-11-18: `GlobeViewport.zoomKeys = false`; "just unfold the sphere towards the planar projection's plane shape", to design) narrow / widen its box by the plane's rule (its height following its width, at most 180°) = the shared clipping box (`setGlobeClippingToViewport`: west past east across 180°, a polar cap every longitude) and grow the globe k times about the centre ("Globe grows, camera stays": `growth()`, k = max(1, 2 / the box's longer side in radians), ≤ ~29); `matrix()` = W (the globe's frame → the user's: the whole globe centred on the grid, its data viewport centre facing the front, +Z, north +Y, east +X: Kaveh 2026-11-16, "like a Front one"; grown about the centre's sea-level point, which stays at (0, 0, 1): "Box stays in front"). The user's switch (Projection dropdown: `setProjection(mode, {user: true})`) takes the camera to the Front pose (on the Z axis at the grid's level, facing the centre) and back to its plane pose on Planar; a view restored by code keeps its camera. The layers stay in the globe's frame: `GlobeCamera.js` ("V: a render camera") draws them with `app.camera` = W⁻¹ × `app.userCamera` each frame (`app.syncCamera`, after input and on the orbit's 'change'; near / far / ortho frustum ÷ k), the user's camera on the plane; pose code (CameraMotion, applyView, saved views, framing, orbit swaps) moves `app.userCamera`; picking and screen sizes use `app.camera`; the grid and the target marker hang under `app.userRoot` (W⁻¹ on the globe); a pick for the orbit's pivot goes back to the user's frame (`app.globeCamera.toUser`); layers declaring `grows` get `setGrowth(k)` and divide their relief and lift above sea level by k ("Like the plane": DEM `setSphereGrowth`; the others `src/layers/grownGlobe.js` `grownRadius`: one radius = their globe group scaled, relief = their radius formula; volumes' shells and earthquakes `globePerMetre`: true Earth depths until the plane's scale is the shallower, Kaveh 2026-11-16 "Like the plane", the quakes where the volume shows their depth on both projections: GeoTectonicRenderer `_depthMetres`, on the globe placed each frame by their shader from their own metres `aDepthM` and the uniform `uPerMetre`, the CPU positions for picks only: no lag behind the volume while + is held), and every globe layer declaring `globeBox` (`setGlobeBox`, given again on each return to the globe) is drawn, hovered and labelled only inside the box (Kaveh 2026-11-16, "Inside the box only": `GlobeBoxClip`, a discard by longitude / latitude patched into its materials with `onBeforeCompile`, fat lines `FAT_LINE_POINT`; picks `has` / `hasAt`; the terrain's hover and probe test the box too). A key never moves the camera; the Orbit Mode applies on both projections, Auto-Center on every page and example from the start (`DEFAULT_ORBIT_MODE`, ControlFolders.js: SceneFactory's Prism orbit takes the page's pivot; Blender's turntable: drags sideways about world Y, up / down about the level right, sideways reversed while upside down (`_startRotate`); its pivot the volume voxel under the pointer, on the globe `VolumeLayer.globeVoxelAt`); back on the plane the camera's up returns to north (`planeUpright`); centre label + corners on the surface (`CornerLabels._updateGlobe`); the light: the terrain's Lighting Mode (Kaveh 2026-11-16, its Rendering folder, both projections): "From Camera" (the app's default, set by DemLayer; the renderer's own default is Sun, the flight's) = Light Azimuth on screen (0 up, 90 right) and Elevation from the screen towards the camera, read in the camera's frame (DEM shaders `uLightFromCamera`, IHO `viewLight`, `APP.sunLight` turned with `app.camera`: App.js `towardsLight`), "Sun" = Light Azimuth / Elevation from the data viewport centre's horizon on the globe (DEM sphere `uSunDirection`, IHO `sunDirection`, `APP.sunLight`), the plane's own light on the plane; layers declaring `sunlit` get `setSun({frame, direction, view})`; Render Mode (Wireframe) on the globe too; a switch hands it over (to the globe: what the plane shows, its view cut by the clipping box, the clipping then set to that box: Kaveh 2026-11-16 "What the plane shows", an example's narrowed area kept; back: the plane takes its box only once it `moved` there; an untouched round trip loses nothing); Go to layer on the globe moves it (framed in the user's frame: `boundsFrame`); files saved on the globe keep it (`view.globe`).
- **Windows (dock)**: `DockManager` + `DockablePanelMixin` (spec + decisions: roadmap.md). Every non-modal window has − □ ×. A drag: 100 px thumbnail under the mouse (`DRAG_THUMB`), dashed outline at the true size where it lands (`showFloatPreview`), or a dock preview; the mouse alone decides the zone (`DOCK_ZONE` 24 px from a page edge; in the 3-D view along a docked window's inner edge; over a docked window it floats); the title bar stays under the mouse, a moved window keeps its exact size, Esc cancels. Levels: docked 1000, floating 1200 + rank (`_stack`, a press anywhere raises: `raise`), tabs 1900, under the menus (9000). Minimized = `display: none` + a named tab on the 3-D view (`addTab`), restored where it was; maximized = `entry.maximized` (where it goes back to), exactly the 3-D view's rectangle, docked windows too, kept there by `recalculateLayout`; never saved (`getLayoutState` writes what it goes back to, + `z`, `minimized`). Panel fields: `windowTitle` (tab name), `followsSelection` (code shows and hides it with the data: stays minimized through that: Timeline, gradient editor). A Windows entry on an open floating window not in front brings it forward (`panel.toggle` wrapped, `_dockMixin.bringForward()`); `setHome` + `resetLayout` = Windows > Reset Layout (app only); `addFreeWindow` = a window the dock does not place (MetaCube's McDialog); `userPlaced` = code that places a window by default leaves it alone.
- **Camera animation**: `animateCameraTo()` / `_tickCameraAnimation()` in prism-app.html — smooth lerp with ease-in-out quadratic. Used by `switchCameraView()` (400ms) and `_frameCameraOnTarget()` (400ms). Controls disabled during animation. `APP.switchCameraView` and `APP.animateCameraTo` exposed on APP object.
- **Camera stability rules**: (1) Arrow/zoom keys suppressed when INPUT/SELECT/TEXTAREA focused (`ViewportManager.setupKeyboardControls`). (2) `ACTIVE_DATASET_CHANGED` must NEVER move camera — only "Go to layer" repositions. (3) Ortho toggle accounts for `camera.zoom` in frustum↔distance conversion.
- **Elevation exaggeration**: Global "Elevation" folder has two sliders — "Exaggeration (surface)" and "Exaggeration (depth)" (max 1000x). `APP.setElevationExaggeration(mult)` sets both and fans out to DEM renderers, IHO surfaces, volumetric slots, earthquake dots, and the depth ruler. ALL datasets participate — positive altitudes use surfExag, negative use depthExag. Default 40× both (`DEFAULT_EXAGGERATION`, App.js; Kaveh 2026-11-13, was 103 / 250); every new project (File > New, each example opened, before its own view) starts from it. The "(all sync)" box is per dataset (`dataset.elevation`: `{allSync: true}` follows the global pair; `{allSync: false, surface, depth}` its own: `ownExaggeration`, `APP.setDatasetExaggeration`, `APP.exaggerationOf`; LayerList gives each layer its pair; saved in entries `elevation` and examples' `settings` `elevation`): the UU-P07 examples keep UU-P07 at 103 / 7 beside GEBCO at 40×. USGS earthquakes track `elevationExaggerationDepth` via `GeoTectonicRenderer.setSeismicityExaggeration()`.
- **Depth-Glue invariant** (planar): every dataset participating in shared exag maps metres → world-Y through the *same* `WORLD_Y_PER_METER × exag` factor, so −5000 m on a DEM sits at the same world-Y as −5000 m of a streamed NCOM volume at every multiplier. Enforced by: (a) DEM `settings.rescaleY = WORLD_Y_PER_METER × exag` (set at init, scaled by `setElevationExaggeration`); (b) `DemLayer._sync` pins `planeMesh.scale.z = 1.0` so viewport zoom does not re-scale the vertical axis; (c) `ViewportManager.updateMeshScale` writes `meshScale.z = |topM−bottomM| × WORLD_Y_PER_METER × exag` per volumetric slot. Regression test: `tests/controls/exaggeration-sync.spec.mjs` — "Depth-Glue invariant". Spherical path uses a different base (`sphericalRescaleY ≈ 5e-6`) tuned for globe visibility and is not part of the planar glue contract.

## Coastlines HD Tile Pyramid
- `tools/coastline_tiles.py` — Converts OSM shapefile (870K features, 1.3GB) into JSON tile pyramid
- `data/CoastlinesHD/tiles/{z}/{x}/{y}.json` — 18,295 tiles, z0-z9, Douglas-Peucker simplification per zoom
- `tools/coastline_json_to_bin.cjs` — then each tile's `.bin` copy (read first) and `index.json`, the tiles that exist (a square without coastline has none; 66 KB): the renderer asks only for those, without it for every square in view. Run it again whenever the tiles are made again; the index is heavy data beside the tiles (out of git, on the server with them)
- Tile scheme: lon tiles = 2^z, lat tiles = 2^(z-1), each tile is a JSON array of linestrings
- z0-2 tiles are large (30-60MB) — browser should use existing `coastlines.json` for overview, HD tiles for z3+
- `src/rendering/renderers/CoastlineTileRenderer.js` — browser-side tile loader, viewport-reactive, tile cache, 100ms debounce
- **Merged LineSegments**: all linestrings per rebuild are collected into a single `THREE.LineSegments` (1 draw call instead of ~870K). Planar uses flat `verts[]` array; spherical uses pre-allocated `Float32Array`.
- **Spherical**: the globe's data viewport box's tiles at the plane's level for a view that wide (`_globeTiles`; the whole globe z3, 32 tiles, 4.2M points), cut at the box by the layer's `GlobeBoxClip`. `cameraPosition` is Three.js built-in (auto-updates per frame for view-dependent opacity fade).
- **Planar cutoff**: lonRange > 180° bails to low-res fallback. Below that, z3-z9 via `zoomForViewport()`.
- Outliner: "Coastlines HD" dataset (DataSpec.COASTLINES), visibility toggle, viewport via its layer (CoastlineLayer)

## DEM Renderer
- `src/rendering/renderers/DEMTileRenderer.js` — All DEM shader and renderer logic
- `prism-app.html` — Visibility wiring, planar scale fix
- **Elevation normalization**: Shader defaults to `mean ± stdDevMult * stdDev`. Set `normMin`/`normMax` in metadata JSON to override with explicit physical bounds. GradientManager reads the same fields for label computation.
- **Data Resolution** (Kaveh 2026-11-13): Auto = the level whose 2048 plane covers the view, never below `AUTO_MIN_LEVEL` 5 (DemLayer; the world: 512 tiles on an 8192 plane). A fetch of more than 64 tiles (renderer option `coarseFirst`: a start, a jump) climbs a ladder (Kaveh 2026-11-13, "level 3 as a welcoming quick event"): the first coarser level of at most 64 tiles, a level up at a time, then its own (the world: level 3's 32, level 4's 128, level 5's 512: `_coarseLadder`), the first shown whole (a missing tile with nothing under it would show flat at the mean), the finer ones' tiles as they arrive (`_fetchShown`: a commit at most every 250 ms, each re-baking the heights), from the view's centre out (`centreFirst`); a picked level counts "up to" what the view allows (`getMaxZoomForPlane` / `getMaxPlaneSize`: as many tiles as the atlas holds with a third more for the levels under them (`WINDOW_ROOM`), 16,384 a side with the app's 6,656 slots, 8,192 with 2,048; the status bar says "(picked N)" when capped). The atlas is the wanted path (`_atlasWanted`, the GPU Atlas row): a render with more tiles than it holds falls back to the CPU for that render only. The app's DEMs keep no CPU snapshot on the atlas (`releaseSnapshotOnAtlas`). A plane resize rescales the mesh, never rebuilds it (`_builtSegments`: the tiled default mesh's whole count); DemLayer sizes and places the mesh from the plane as drawn (`_renderedPlaneSize`, set at each commit like `_renderedZoom`): a new size shows with its tiles (Kaveh 2026-11-14: the world half-size for a few frames; `tests/controls/dem-plane-resize.spec.mjs`). The whole sphere (the globe without the GPU atlas) keeps its whole-world level (≤ 4, memory cap); the globe's patch takes levels as the plane
- **Height bake** (option `bakeHeights`, the app's DEMs; Kaveh 2026-11-13 "Bake the heights"): at each atlas commit one GPU pass (`_bakeMeshHeights`, MRT RGBA32F + R32F, shaders `BAKE_*_GLSL` sharing `ATLAS_UNIFORMS_GLSL` / `ATLAS_SAMPLE_GLSL` with the atlas vertex shader) writes each mesh point's height and its four neighbours (texel (i, j) = point (i, j), grid `_meshGrid`); the atlas vertex shader reads them (`useBake`) instead of five scattered atlas lookups a point every frame: the world's 8192 plane 19 ms → 2.4 ms a frame on the GPU, same image (`tests/controls/dem-height-bake.spec.mjs`). Per-fragment sampling still reads the atlas. Measure GPU time with `EXT_disjoint_timer_query_webgl2` (Chrome's `gl.finish()` does not wait)
- **Globe patch** (Kaveh 2026-11-15, "A: patch over the box"; option `globePatch`, the app's DEMs): on the globe with the GPU atlas the terrain is the plane's engine over what the camera sees inside the globe's data viewport box (its level, tiles, atlas, height bake; Kaveh 2026-11-18, "Globe Detail by Distance", A "Visible patch": `GlobeVisible.js` `visibleBox`, the sea-level horizon cut by the screen's edges, from the camera drawn with, handed by GlobeCamera.sync (capability `globeView`: `setGlobeView`); DemLayer `_repatch`: grown a fifth a side ("Margin around the box", never past the window its level draws), cut at the data viewport box, a new box only when what is seen leaves it, one 0.7 its size would do or its level changes; its level (Kaveh 2026-11-18 / 19, DemLayer `GLOBE_LEVELS`): past the baseline L7 the finer of the plane's rule +2 (the box with its margin) and crisp: two GEBCO samples per screen pixel on the ground under the camera (GlobeCamera hands `pixel` from the canvas's rows; over the Alps at 1,000 rows L8 from ~1,500 km, L9 ~1,000); L7 while the whole globe is more than half the 3-D view's height on screen (GlobeCamera hands `size`, its diameter over the view's height; the switch's Front pose 0.57), L6 from there (~16,600 km), a level less each time it halves (L5 ~38,000 km, L4 ~82,000, L3 ~170,000), never below L3; one 16,384 window must hold what is seen (L7 180°, L8 90°, L9 45°, a pole on screen: L6): the app's atlas holds 6,656 tiles, 1.63 GB of heights (DEMEngine `ATLAS_SLOTS`), its CPU tile cache up to 6,500 (`maxTiles`; Kaveh 2026-11-19, "Bigger caches"), a tile the atlas holds is never fetched again whatever the cache dropped (Firefox: 4,096 tiles, its device memory unknown); its fetches (Kaveh 2026-11-19, "Cut the cost now"): its box's tiles and one around only (`_patchTileBox`; the window's others show what the atlas has, else their parent), once it has shown a level the coarse-first ladder's coarsest step alone (`_patchShown`), no idle prefetch (the switch's view ~5,800 tiles, an L8 step over the Alps ~1,300, L9 ~1,700); a superseded render asks for none of its tiles left (`_fetchTilesRaw` reads its render's signal; those in flight still land), and a held pick's coarse globe is asked for before its window, past the in-flight budget (`_loadUnderlay`, `urgent`); a picked Data Resolution level as is: past what one window holds it is held over the window it fills around the ground in the middle of the screen (`groundAtMiddle`), the coarse globe at L3 drawn underneath with a hole there ("Hold it in the centre": DEMTileRenderer `setUnderlay`, its own world texture `_loadUnderlay`, never the plane's state); the wheel there steps by the camera's height, "Step by height": a fifth of its height above sea level a notch, never below 1 km (GlobeCamera `wheelStep` through the orbit's `wheelDistance`; the plane keeps 0.3 a notch); a window of every longitude closes on itself at 180°: the patch's tile range takes its last column and the pixel past each side, `_patchTileRange` (the plane's stops at its last pixel: a wall at the antimeridian, Kaveh's seam); `tests/controls/globe-detail.spec.mjs`): GlobeCamera.sync hands the box to the layers when it changes (capability `globeBox`: `setGlobeBox`), DemLayer drives the engine from it (`_globeView`: east past 180° across it; `_patchView` for the drape), the atlas vertex shader places each mesh point on the sphere (`uGlobe`; `geoAffine`: a mosaic pixel's lon / lat at the commit's zoom, `setGeoAffine`; normal in the point's horizon, one-sided past a pole) at `globeRadius` + height × `globeRescale*` (the globe's growth: `applySphereRelief`), its model matrix unused; `planeEngine` (plane, or the patch) gates the planar engine, `drawsPatch(mode)`; the whole sphere (SphereGeometry, Sphere Detail, globe texture) only without the atlas (GPU Atlas off: `onPatchChanged`). The clip box in the drawn window's UV on the copy nearest it (`_planarClip`: across 180°); the per-tile drape reads as on the plane; a picture: the globe's on the patch (`_planeOverlay` / `_globeOverlay` slots, placed by lon / lat); hover and the probe on the analytic raised sphere (`globeSurfaceHit`). Planar Detail shows on the patch, Sphere Detail on the whole sphere. `tests/controls/globe-patch.spec.mjs`
- **Plane light** (Kaveh 2026-11-16, "Fix both now"): the atlas vertex shader's up is the mosaic row above (north): its normal's north slope `splitDisp(down) - splitDisp(up)` (it had the CPU path's sign, whose texture runs south up: the relief lit mirrored N-S); Lighting Mode Sun on the plane through the mesh's own axes without their scale (`PLANE_LIGHT_GLSL` `planeToView`: through modelViewMatrix the light tipped overhead)
- **CPU height reads on the atlas** (`demValueAt` → `sampleAtMosaic`: the currents' smoke, hover, stings, placement): tiles remembered by number until the tile cache changes (`sampleEntry`; LRUCache `version`, `peek`: no text key, no reordering); the smoke asks ~1M a second (Kaveh 2026-11-13, "Fast tile reads"; `tests/unit/dem-tile-reads.spec.mjs`)
- **The drape follows the committed mosaic**: `meshGeoBounds` and `overlayPanOffset` are set where a mosaic is committed (`commitMeshGeo` / `applyMeshGeo`, per material), never from the view: between commits the view runs ahead and the mesh only slides (`getOffsetDelta`)
- See memory file `history_dem.md` for detailed session history and UV pipeline documentation

## IHO S-111 Surface Currents
- `src/data/loaders/S111Loader.js` — Loads .bin+.json intermediate format
- `DataSpec.S111_CURRENT` in `Dataset.js` — with `supportsTimeline`, `supportsHierarchy`
- `src/rendering/renderers/S111Renderer.js` — Visualization (line arrows), coordinate mapping, tooltip, timeline adapter
- `prism-app.html` — Outliner/Timeline wiring, event handlers, auto-load orchestration
- `tools/s100_convert.py` — Python converter: HDF5 → .bin+.json (111 files in `data/IHO/converted/`)
- **Outliner hierarchy**: "IHO S-111" (anchor) → "S-111 Surface Currents" → period groups "Jun 1-4 (N) 2025 (SHOM)", eye toggles at every level
- **Timeline binding**: `setProgress()` adapter registered with `TimelineAnimator`, replaces `setInterval`
- **Coordinate pipeline**: MUST match CoastlineRenderer: `normX = (lon - lonMin) / lonRange`, `normY = (latMax - lat) / latRange` (inverted!), then `(norm - 0.5) * scale`
- **Filename parsing**: `_s111ParseFilename()` extracts tier + period from `s111_111FR00_START_END_AREACODE_dcf2` pattern (hardcoded for June 2025 IHO data)
- **Screen-space arrows**: Fixed 15px size via `worldPerPx = f(distToArrowGridCenter)` — MUST use distance to arrows, not orbit target. Render loop calls `updateS111Positions()` every frame for camera tracking.
- **Motion trails**: Curved wake behind each arrow using direction history ring buffer (4 slots). ShaderMaterial with per-vertex alpha (depthTest:false, renderOrder:999). "Motion Trails" slider in Timeline panel: 0-200px (10x).
- **Arrow tooltip**: `S111TooltipProvider` registered with `TooltipDispatcher` — raycasts LineSegments, maps hit vertex to grid cell, shows speed/direction/time/position. 200ms live refresh during animation. `computeBoundingSphere()` after each redraw.
- **Auto-load**: One S-111 file auto-loads during init for dev testing (after `autoLoadTestData()`)
- **Visibility events**: `s111:visibility:changed` for sub-layer toggles, `dataset:visibility:changed` for top-level
- Dataset ID stored as `APP.s111DatasetId`

## IHO S-102 Bathymetric Surface
- `src/data/loaders/S102Loader.js` — Loads .bin+.json (4000×3000 Float32 depth grid)
- `DataSpec.S102_BATHYMETRY` in `Dataset.js` — projections: planar + spherical
- `prism-app.html` — 3D displacement surface (ShaderMaterial), bathymetric gradient, viewport sync
- `tools/s102_convert.py` — Python converter: HDF5 → .bin+.json (single mosaic in `data/IHO/converted/`)
- **Planar renderer**: PlaneGeometry(1,1,512,384) with `rotation.x = -PI/2`, Float32 DataTexture for elevation
- **Spherical renderer**: twin mesh built by `_makeIHOSphereGeom(west, east, south, north, wSegs, hSegs, radius)` — BufferGeometry whose vertices bake sphere-surface coords (S-111 convention) at `_IHO_SPHERE_R = 1.005`. Shares the same elevation `DataTexture` and UV layout as the planar twin, so S-104 timeline animation lights up both projections via one `.needsUpdate`
- **Planar shader**: `src/rendering/shaders/iho/surface.vert.glsl` — vertex displacement in local Z
- **Spherical shader**: `src/rendering/shaders/iho/surface-sphere.vert.glsl` — radial displacement, neighbours sampled in sphere-UV space for lighting
- **Fragment shader**: shared `surface.frag.glsl` (gradient, noData discard, diffuse lighting)
- **Positioning**: planar uses `s111LonToSceneX/s111LatToSceneZ`; spherical has absolute sphere coords baked in (no scale/translate needed)
- **Y position (planar only)**: 0.253 (above DEM at 0.251-0.252, below S-104 at 0.254)
- **Auto-load**: `s102_bathy.bin` auto-loads during init (after S-111)
- **Projection swap**: `setProjection` handler + Outliner visibility handler show the correct twin per `APP.currentProjection`; both call `_s102Mesh.visible = ... && mode==='planar'`, `_s102SphereMesh.visible = ... && mode==='spherical'`
- Dataset ID stored as `APP.s102DatasetId`, meshes as `_s102Mesh` (planar) + `_s102SphereMesh` (spherical), materials likewise

## IHO S-104 Water Level
- `src/data/loaders/S104Loader.js` — Loads .bin+.json (50×50 × 96 timestep Float32 height grid)
- `DataSpec.S104_WATER_LEVEL` in `Dataset.js` — projections: planar + spherical; with `supportsTimeline`, `supportsHierarchy`
- `prism-app.html` — Animated displacement surface, water level gradient, timeline adapter
- **Binary layout**: all height frames concatenated (frame0, frame1, ..., frame95), each = nLon×nLat Float32
- **Time animation**: `setStep(step)` copies frame data into the shared elevation DataTexture via `.set()` + `needsUpdate` — both planar and sphere materials see the new frame
- **Planar + sphere twin per layer**: each `_s104Layers[i]` holds `.mesh`/`.material` (planar) and `.sphereMesh`/`.sphereMaterial` (spherical), built from `_makeIHOSphereGeom` against that layer's `geoBounds`
- **Timeline adapter**: `_createS104TimelineAdapter()` animates any layer whose planar *or* sphere mesh is visible — `if (!layer.mesh.visible && !layer.sphereMesh?.visible) continue;`
- **Positioning**: same coordinate system as S-102/S-111 (planar); spherical uses baked-in sphere coords
- **Y position (planar only)**: 0.254 (above S-102)
- **Auto-load**: 3 files from first period (Dec 1-5) auto-load during init
- Dataset ID stored as `APP.s104DatasetId`, layers in `_s104Layers[]`

## IHO surface-sphere geometry + exaggeration sync
- `_makeIHOSphereGeom(w, e, s, n, wSegs, hSegs, R)` in `prism-app.html` — single helper used by both S-102 and every S-104 layer to build a sphere-segment BufferGeometry over a geographic bbox. UVs identical to planar (u=west→east, v=south→north), so the elevation DataTexture samples the same row/column regardless of projection
- `_ihoSphericalRescaleY()` — reads GEBCO's live `settings.sphericalRescaleY` so IHO surfaces track the global Elevation > Exaggeration slider at the same rate as the GEBCO globe
- `_ihoBoundsCenterOnSphere(bounds)` — center of a bbox projected onto `_IHO_SPHERE_R`; used by "Go to layer" when the spherical projection is active
- `setIHOElevationExaggeration(v)` fans out to planar `updateS102Position`/`updateS104Positions` AND the sphere materials' `rescaleY` uniforms in one pass

## Data Analysis Panel (Sting Ray-Probe Profiler)
- `src/ui/panels/DataAnalysisPanel.js` — Dockable panel, shortcut `6`, Windows > Data Analysis
- **Hover mode**: raycasts volume mesh (entry+exit), marches through 3D texture CPU-side (Float32Array `z*W*H + y*W + x`), displays 1D depth profile in canvas graph colored by gradient texture
- **Click mode**: pins persistent "sting" lines through volume — `THREE.Line` with `depthTest:false, depthWrite:false, renderOrder:9999` (always visible through volume shader)
- **CSS2DObject labels**: "Sting N" at entry point (ray beginning), clickable for selection (`pointer-events:auto`)
- **Physical units**: volume values converted via `getVolumeUnitInfo(APP)` → dataset `valueRange` metadata (default -400..+400K); DEM values in meters (raw elevation)
- **Spherical projection**: selects `meshSpherical`/`sphereMesh` when `APP.currentProjection === 'spherical'`; world-space ray march converts via `lon=atan2(x,z)`, `lat=asin(y/r)`, `depth=(outerR-r)/rRange` matching `sampleShell()` in `spherical.frag.glsl`. Constants inlined (not imported from VolumeRenderer).
- **DEM sampling**: falls back to `DEMTileRenderer.currentAssembledData` via UV hit on `planeMesh` (planar) or `sphereMesh` (spherical)
- **Translation gizmo**: Click sting label → select → 3 ArrowHelpers (red X, green Y, blue Z) at entry point. Drag to translate sting, `_sampleVolumeAtRay()` re-samples in real-time. Gradient-colored curve during drag, solid after release.
- **Gizmo sizing**: `updateGizmoScale()` called per-frame from animate loop — constant screen-space size (60px) via `worldPerPx` formula
- **Hover highlight**: Arrow turns yellow-orange (`0xffcc44`), 1.6x uniform scale. Cursor: `pointer` on hover, `grabbing` on drag.
- **Geo labels**: Floating div shows lon/lat/depth color-coded by axis, updates in real-time during drag. `_entryToGeo()` converts world→geographic (planar via inverse matrix + viewport, spherical via atan2/asin)
- **Performance**: pre-allocated Matrix4/Vector3, rAF-throttled graph redraws, inline lerp
- **Panel layout**: the "Sting Ray-Probe" folder, then the analysis sections modules register (`typeRegistry.registerAnalysisSection({id, build, applies, refresh?, playhead?, dispose?})`): built under the probe (one registered later at the next selection), shown while `applies`, redrawn on selection/show/dock (`refreshSections()`), given the timeline playhead (`setPlayhead`)
- **Canvas resize handles**: `wrapWithResizeHandles(canvas, minH, maxH)` adds top/bottom drag bars (5px, cyan hover highlight)
- **Marine Heat Waves**: module `src/modules/marine-heatwaves/` — OFF until its science is validated (no page imports it). Detection (Hobday et al. 2016: P90, ≥5 consecutive days) NOT_ESTABLISHED; binned station temperature graph, depth selector, playhead coupled to the timeline
- `APP.dataAnalysisPanel` — panel instance on APP object

## CIESM Tropical Signals (TS Water Column)
- `src/data/loaders/TSLoader.js` — Loads metadata JSON + period .bin files
- `DataSpec.TS_WATER_COLUMN` in `Dataset.js` — with `supportsTimeline`, planar-only
- `src/rendering/renderers/TSRenderer.js` — DVR raymarching shader, positioning, height exaggeration, timeline adapters, composite timeline
- `prism-app.html` — Event handlers, visibility wiring, auto-load orchestration
- **Data layout**: `data/TS/converted/` — `la_spezia_wc.json` + 8 per-period `.bin` files (Float32, frameCount × numDepths)
- **3D texture**: Single `Data3DTexture(1, 1, numDepths)` shared across all 8 periods — `setTSPeriodFrame()` swaps data via `.set()` + `needsUpdate`
- **Timeline adapter**: `_createTSTimelineAdapter()` — visibility-guarded (`if (!_tsMesh?.visible) return`), prevents cross-dataset animation
- **Timeline dates**: Epochs stored in SECONDS in JSON, multiplied by 1000 for JS Date. `snapToHour: true` passed to `setTimeRange()` for HH:00 display
- **Outliner hierarchy**: "CIESM Tropical Signals" (🌴) → country folder (e.g., 🇮🇹 Italy) → station dataset → 8 period entries. Clicking a period calls `APP.setTSActivePeriod(idx)`
- **Country sub-groups**: `dataMetadata.country` field → `_buildTreeData()` nests within group by country. `COUNTRY_CODES` maps to flag CSS classes (`dataspec-flag-it`, etc.)
- **Controls**: Interpolation (nearest/linear), Opacity, Size on screen (1–2000 px, default 10: each column's footprint, kept per frame; one value for every station, both bridges set them all), Height Exaggeration (1-2000×) via `createTSBridge()`
- **Multi-station registry**: `_tsStations[datasetId]` holds per-station state (meta, periods, mesh, material, texture, heightExag). `_switchTSStation(datasetId)` swaps active-station pointers. `_loadTSStation(jsonFile)` loads any station generically.
- **Converters**: `tools/ts_convert.py` (La Spezia XLS), `tools/ts_convert_malta.py` (Malta CSV), `tools/ts_convert_cyprus.py` (Cyprus XLS/XLSX), `tools/ts_convert_turkey.py` (Turkey French HOBO CSV)
- **10 stations**: Italy (La Spezia), Cyprus (Cavo Greco), Malta (Qawra, Marsalforn, Qbajjar), Turkey (Ayvalik, Bodrum, Gokceada, Keldag, Saros) — `data/TS/converted/`
- **Per-frame position sync**: `updateTSPosition()` called every frame in animation loop (same pattern as S-111's `updateS111Positions()`), ensuring stations stay at correct geographic positions through all viewport changes (keyboard pan/zoom, mouse, programmatic)
- Active station ID: `APP.tsDatasetId`, periods: `APP._tsPeriods`, metadata: `APP._tsMeta`, completion flag: `APP._tsLoadComplete`

## GEOTRACES stations (Examples > C3)
- Module `src/modules/geotraces/` (type `geotraces-station`, `DataSpec.GEOTRACES_STATION`): one dataset + layer per station of a section file; Outliner GEOTRACES (🧪) › section (sub-group, open: registration `subgroupExpanded`) › leg folders › "Station 08 · 64PE370" rows (two digits: rows sort by name)
- Data: `tools/geotraces_convert.py` → `data/GEOTRACES/<section>/` (heavy data: out of git, data home): `section.json` (`prism-geotraces/v1`: legs, stations with position, cast times, deepest sample; parameters with label, unit, range = 2nd–98th percentile, file) + `<PARAM>.json` bottles `[station, depth m, value, cast]` (cast 0 ultraclean CTD, 1 rosette, 2 brine sampler). GA04N's 3 legs (64PE370, 64PE373 Black Sea, 64PE374: 68 stations, 23 parameters: CTD, nutrients, dissolved Fe Al Mn Zn Ni Cd Co Pb Y La, Fe ligands, Hg + MeHg, δ66Zn δ60Ni) from the GEOTRACES IDP2025 (`--idp` its `GEOTRACES_IDP2025_Seawater.nc`, its `infos/` notes beside it: originators; kept: SeaDataNet QC 0 1 2 5, bottles of sure depth; credits = the Fair Data Use citation + acknowledgement); `--bottle` + `--casts`: leg 1 alone from NIOZ's bottle file + BODC's cast list; `--bundle` writes `data/bundles/geotraces.json` (one entry per station)
- `GeotracesLayer.js`: the column (shared with TSLayer: `src/layers/stationColumn.js`) from sea level to the station's deepest sample, its bottles resampled to 512 levels (each holds to halfway to its neighbours; the first up to the surface when ≤ 25 m; linear or nearest), 0..1 over the parameter's range (Colour scale Auto = the parameter's own: log over more than two decades, the Black Sea's anoxic water holding 10–5000× the Mediterranean's nutrients and metals; Linear; Logarithmic), RG texture (value × coverage, coverage: no colour where no sample reaches); Parameter, Colour scale, Interpolation, Size on screen shared by every station (bridges set them all), Opacity per station; hover tooltip (station, cast times, value of the nearest bottle); Sting Ray-Probe
- Timeline (registration `timeSpan`: the section's span; a station's sampling = its `span`, the IDP's casts' middle ± half its duration, else its first cast → 3 h after its last): a station fills from the surface down over its casts (+3 h, at least 1.5 % of the timeline, done by its end), grey before; recipe step `timeline.setProgress` (the example opens at the end, Play starts over)

## Names layers (Examples > C6, World Tsunami Risk)
- Module `src/modules/names/` (type `names`), one dataset per row, each with its eye: Places (Countries, Capitals, Cities from `data/PlaceLabels/places.json`, Natural Earth) and Seafloor features (nine families of the 90 GEBCO generic terms in `data/UnderseaFeatures/features.json`: GEBCO Gazetteer + EMODnet mud volcanoes). `families.js` holds the rows and the term → family table (every term in exactly one family: `tests/unit/names.spec.mjs`). Bundle `data/bundles/names.json`, entries `dataSource: {type: 'names', path, show}` (`show`: a place kind or a family id)
- Labels: the Bathymetric Flight's engine, shared: `src/ui/labels/LabelBoard.js` (the columnar names file, presentation, rank placement against a `LabelCollider` shared between boards, the DOM pool) and `src/ui/styles/labels.css` (main.css imports it; the flight's page links it). The flight's `FeatureLabels.js` extends it with its pivot projection and info card (its VR layer reads the board's fields: keep their names)
- `NamesBoard.js`: one stage per 3-D view (keyed by its scene): `.names-layer` over the canvas, a board per names file (places placed first), names projected in the first member layer's `tick()` (before the render): on the plane inside the data viewport only, on the globe its near side only, at the file's GEBCO height × the shared exaggeration (`placedY` / `placedR`). Labels take no mouse: `hoverPick` finds the name under the pointer (tooltip: name, kind, position, population, GEBCO height, source; the name underlined)
- Controls: Opacity, Text size (×0.5–2). Data Info: "Names: N" (`infoRows`) and its sources as References
- Data Info's References (`NavigationHelpers._addReferences`): any dataset's `dataMetadata.references`, `[{text, url?, note?}]`, a link when the url is http(s), the note under it; its own rows: `dataMetadata.infoRows`, `[[label, value], …]`, after the type's
- A places row may name a people file (`dataSource.people`, `prism-tsunami-people/v1`: Capitals and Cities name `data/Tsunami/people.json`): its places' tooltips add the people of the tsunami flood zone within its radius, by depth band (a file it cannot read: nothing added)

## World Tsunami Risk: the tsunami model (C6 phase 3, `tools/tsunami/`)
- Offline, Node only (MIT, no new library; geotiff.js and h5wasm already vendored), `@license MIT` each. Catalogue `tools/tsunami/scenarios.json` (`prism-tsunami-scenarios/v1`: 51 events, the largest on record per tsunami-making zone with NOAA's magnitudes and places, each source cited: `references`): kinds `ffm` (USGS `basic_inversion.param`: a row is its sub-fault's upper corner on the strike's starting side, centred by `readUsgsParam`), `slab` (`slab2.mjs`: Slab2 interface, Thingbaijam 2017 interface scaling, μ 4e10; columns `step` apart along the slab's top, from the 20-km contour's points walked up the dip (Kaveh 2026-11-12, "Fix, both groups": spaced on the contour they fanned out and bunched at curved trenches); uniform slip, or `options.slip: 'herp2017'`: the three levels of Japan's Tsunami Recipe (HERP 2017 §1.2, `TSUNAMI_RECIPE`: 4× the mean on each column's tenth nearest the trench, 2× on the next fifth, 0.2/0.7 on the rest, each patch cut into 4 strips down its dip, each column its moment, `recipeSlip`) where the mean is 10 m or less (Kaveh 2026-11-12, "Recipe, potential only": the potential catalogue's segments ask for it, the recorded set stays uniform)), `fault` (published rectangles: `rectangles.mjs` `centredFault`, point `at` centroid | top-centre | top-start, `depthAt` centroid | top), `mechanism` (`mechanismFault`), `efsm20` (`efsm20.mjs`: EFSM20 crustal faults, Leonard 2014 interplate scaling, width ≤ the fault's, length ≤ its trace)
- `okada.mjs` (Okada 1985, Table 2 checked), `grid.mjs` (2′ world grid from the GEBCO tiles, z6), `swe.mjs` + `swe-worker.mjs` (linear long waves, spherical C-grid leapfrog, workers + Atomics barrier; ~22 s per simulated hour on 22 workers), `run.mjs` (each scenario alone: `<id>.coast.f32`, `.ref.f32` (highest wave at each coastal cell's reference point ~50 m deep, `coast.mjs` `coastReference`), `.arrival.f32`; resumable)
- From the coast inland: `coast.mjs` `shoreHeight` (Green's law to 1 m, stopped where the wave reaches McCowan's 0.78 of the depth), `flood.mjs` (Hills & Mader 1997 X_max as a loss of depth d^(4/3) per metre, Dijkstra on the water level, ground of level 9; sea = ground ≤ high water; the flood starts only from the open sea, `openSea`: sea joined to water below −10 m or to a coastal cell's own pixel, never a pond or polder inland), `ground.mjs` + `ground-worker.mjs` (the flood's ground, Kaveh 2026-11-11 "DeltaDTM under the flood": GEBCO's level-9 tiles with DeltaDTM's bare ground on coastal land (Pronk et al. 2024, CC BY 4.0, 1″ COG tiles + masks from 4TU): per pixel its cells by mask, mostly ocean → sea, else the land cells' mean, GEBCO's above DeltaDTM's 30 m cap, under lakes/rivers alone and outside it → `<out>/9/x/y.bin` (heights, where they differ from GEBCO's) + `<y>.cls` (`CLASS`: land, sea, inland water, tidal, low; 0 = no DeltaDTM, its height tells) + `ground.json`; barriers at 30 m, Kaveh 2026-11-11 "Fix it now" then "Hold until overtopped": `--high-water`, first per DeltaDTM tile `fillLevels` (priority flood from its ocean at 1″: each cell's lowest sea level that reaches it; rivers, lakes and tile edges no path) → `lowCells` (`<out>/low/*.bin.gz`: per pixel its land cells ≤ high water, tidal (filled at high water) or held (gate = the lowest crest)) → a pixel mostly low is tidal (sea at high water: Georgetown, whose wall DeltaDTM does not see) or low (land behind a wall, dyke or ridge, `<y>.gate`: the flood enters only above the crest, floodGrid `gate`; the Nile depressions); read with `--ground` by risk.mjs and population.mjs, GEBCO's tiles where none: `groundReader`, `classReader`, `gateReader`, `isLand`, `isSeaAtHighWater`; risk-worker floods land only, starts from the open sea only), `record.mjs` (each event against its record, Kaveh 2026-11-11 "Raise each to its record": NOAA NCEI run-ups at the coast within 1,000 km (not tide gauges, DART, seiches), ≥ 20 and their median over the run's shore height above 1 → its waves × that median, never lowered → `record.json`; `--fetch` from NOAA's hazard service; risk.mjs `--record`), land roughness n = 0.017 calibrated on 2011 (on DeltaDTM's ground, open-sea starts: Tohoku's run alone floods 324 km² of Miyagi at mean sea level, 338 km² at high water, reaches ~3.9 km inland at Arahama, covers Sendai airport; GSI mapped 327 km²; `bundle.mjs` `CALIBRATION`), `tide.mjs` (EOT20 high water: max(M2+S2, K1+O1), land and the river cells whose tide no sea has (`riverTide`: Amazon, St. Lawrence) filled from the nearest sea; `readHighWater` / `highWaterAt` read it, longitudes wrapping by 360° ÷ step), `risk.mjs` + `risk-worker.mjs` (the worst of all runs per coast → flood per level-9 tile, blocks of 16 × 16 per worker → `data/Tsunami/risk/{z}/{x}/{y}.png` levels 0–9 + `index.json`, `data/Tsunami/risk.json`), `tiles.mjs` (flat bands, Kaveh 2026-11-11 "too dimmed between colors": green from 0.3 m, yellow from 1 m, red from 2 m, clear below; depth bytes of 2 cm; PNG via node:zlib; parent tiles keep the deepest), `population.mjs` (GHS-POP 2025 30″ per depth band, each cell's people on its land pixels (`landPeople`: ground above high water, the same `--high-water` and `--ground` as risk.mjs), world and per place within 50 km → `data/Tsunami/people.json`), `outlines.mjs` (the bands' edges, Kaveh 2026-11-11 "Outlines over clear bands": marching squares on risk.mjs's level-9 depth bytes (`--depth`) at each band's first byte, crossings halfway between pixel centres (where the drape's colour changes), joined across tiles, Douglas-Peucker to half a pixel per level → `data/Tsunami/outlines/{z}/{x}/{y}.bin` (prism-line-tile/v1, the overlay grid) + `index.json` + `outlines.json`), `origins.mjs` (Kaveh 2026-11-11 "red lines for each faults" and "the 2D triangular shape of the wave": each rupture's top edge (`ruptureTrace`: the shallowest sub-fault per stretch, drawn against the strike, the side it dips under on the left; cut at the date line) → `faults-thrust.geojson` / `faults-other.geojson` (`mechanismOf` the rake); each tsunami's wave (Kaveh 2026-11-12, "C: real wave speed"; `fronts.mjs` `waveFronts`: from its moved plate (|uplift| ≥ a tenth of its most, sea cells, its hinge closed: `morph`) to the coastal cells where it is the worst (1 m or more, ≤ 1,500 km of its fault line), those reached by the time holding 80 % of their weight (shore²); travel times at √(g h) on the runs' 2′ grid (`travelSearch`: Dijkstra over 16 neighbours, no corner of land cut, resumable); its shape = the water a cell's time from the plate plus its time on to one of those coasts fits that coast's budget (1.1 × its arrival + 3 min: a second search back from the coasts, budgets as negative starts), fading at its edge; a raster per wave, 2′, rows from the north, 4 byte planes: along (time ÷ its reach), shape, moved plate, way (time ÷ (time + time on to the nearest of its coasts): each coast reddens as its wave arrives), the shape 2 cells under the land; 3–4 arrows where the wave is halfway to its coasts, along its time's rise (`frontArrows`)) → `waves.json` (prism-tsunami-waves/v2: per wave its box, size, offset, minutes (its reach), arrows; none for a tsunami the worst nowhere) + `fronts.bin` (the rasters, deflate-raw; the page inflates them with DecompressionStream)), `bundle.mjs` (→ `data/bundles/tsunami.json`: the risk layer "Depth colours" with its Data Info rows and references and its "Outlines", both in the sub-folder "Tsunami flood risk" (`FLOOD_FOLDER`, one eye for both; without outlines the risk row alone, named so), the faults (vector-features rows from a bundled GeoJSON: `dataSource {type: 'geojson', path}`, `dataMetadata.lineStyle` {color, decor 'tooth'}: VectorFeaturesLayer), the waves). `data/Tsunami/` is heavy data (`.gitignore`, `data/home.json`). Two parallel Outliner groups (Kaveh 2026-11-11, "Two parallel groups"): "Recorded tsunamis" (scenarios.json, the largest on record per zone) and "Potential tsunamis" (`scenarios-potential.json`, "Largest credible per zone": 53 earthquakes, each zone's largest magnitude from a national or regional hazard model, else a zone study, else GEM's preferred value (`tier`), never below the recorded; `cautious`: the disputed ones' lower value, shown just below the magnitude in the faults' and waves' tooltips (magnitudes with one decimal, Kaveh 2026-11-12 "Always one decimal": origins.mjs `magnitudeText`, WaveFansLayer); `year` null; slab sources may give `path` + `options.length`, a whole segment: slab2.mjs `slabRupture` `length`), each with Tsunami flood risk › Depth colours + Outlines, its faults and its waves; the potential set runs into its own folder and its products go to `data/Tsunami/potential/`; risk.mjs and origins.mjs take `--also <scenarios.json> --also-runs <folder>`: the recorded runs count too (`mapScenarios`; same coastal cells checked), so the potential map never shows less than what happened, and origins draws only its own catalogue's faults and cones (`worstOf` in waves.json: their tooltip's "the worst of all 104"); bundle.mjs adds the potential group when `data/Tsunami/potential/` has risk.json and people.json (`potentialEntries`, `mapRows` shared; its Data Info's Slip row counts the faults laid with the recipe: origins.mjs's hidden `_recipe`). Module `src/modules/tsunami/`: type `wave-fans` (WaveFansLayer: each wave's raster a DataTexture over its box (a quad on the plane, a grid on the globe), 1 m above sea level under the exaggeration; its fronts red crests at the wave's own times (three across its way, `pow(band, 3)`: clear between them), each reddening to 70 % as it nears its coast, the moved plate pulsing as each leaves it, arrows flashing in turn; drawn with the terrain, renderOrder 1.5/1.6 before SceneFactory's depth clear (2), so land hides them; one 30-a-second timer asks the frames of every shown wave layer (Kaveh 2026-11-12, "Cap at 30 frames/s"; `tick` only moves the time); hover priority 30, after the faults: a wave or arrow names its earthquake, magnitude, place and arrival in the faults' tooltip (`featureTooltipHTML`), only where it shows: inside the data viewport, the globe's near side, not under land, past its clear start or on its plate (`fanShapes.js` `fansAt` on the rasters)) and type `flood-outlines` (FloodOutlinesLayer: the line tiles loaded for the view, the drape's level on the plane (`lineTiles.js` `planarLevel`), the terrain's globe level on the globe; each band's colour over a dark edge, LineSegments2 of constant pixel width (Line Width control); on the ground, drawn after the depth clear in the Outliner's order, the plane clipped to the data viewport, the globe to its near side by a horizon plane moved each frame). Tests `tests/unit/tsunami-*.spec.mjs`

## Draped overlays: stacks and tile pyramids (C6 phase 2)
- The terrain (DEMTileRenderer) takes one overlay, plane and globe; `src/layers/WmsLayer.js` gives it the shown draped layers: one alone paints it as always (its composite, its opacity on the `overlayOpacity` uniform); several are drawn into one image by `DrapeStack`, bottom to top by render order (the Outliner's; the latest made above among equals), each at its opacity, black under an opaque bottom layer, clear under a transparent one (`overlayKeepsGround`: the GEBCO ramp shows through). `layer.paintsTerrain`: shown on its terrain, alone or stacked; `layer.terrainOverlayOpacity`: 1 for a stack
- **Per-tile drape** (Kaveh 2026-11-14): on a plane drawn from the terrain's GPU atlas, shown draped layers that all come in tiles (1–4: Blue Marble, the tsunami Depth colours, tiled WMS servers; a picture or WMTS among them: the picture path for all) are read tile by tile in the atlas shader, no picture made. `src/rendering/DrapeAtlas.js`: RGBA8 array texture, 256-px tiles with mipmaps, premultiplied, 1536 tiles = 512 MB ("Cap at 512 MB"), one per WebGL canvas, made on first use. `src/layers/DrapeTiles.js`, one per terrain: at each terrain commit (its 'tiles' notice, same task) each layer's level = the terrain's committed zoom + 1 (Data Resolution's pick instead; its maxZoom), lowered together until the tiles under the view fit (the whole world at level 5: "Mipmaps, world at level 5"); more than 64 to fetch: a coarse level whole first; per layer a map (slot, else nearest parent + levels up). The shader finds the overlay grid from the heights' own mosaic pixel (`drapeAffine`; the overlay grid at level z = GEBCO's tile grid, rows offset 2^z/4): no drift; `textureGrad` from the continuous coordinate: no seams. WMSOverlayRenderer `perTile`: `requestTiles`, `onTileArrived`, `onTilesWanted`, no canvas; `layer.drapeTiles` (levels, atlas). The globe too ("Globe too, after the plane"): its shader GLSL3 (the drape's uniforms and `drapeTiles()` shared with the atlas shader: `DRAPE_UNIFORMS_GLSL`, `DRAPE_TILES_GLSL`), each layer's whole box at the globe's level + 1 (`globeLevel()`; the world at level 5), the grid from the fragment's longitude and latitude (`globeAffine`), its gradients from the unwrapped longitude (no seam at 180°), the tiles facing the camera fetched first; the same atlas and keys (tiles carry over); `setDrapeTiles({globe})` sets one material, the other reads none; `readsTiles(dem, mode)`: the plane while on the atlas, the globe always (its patch reads as the plane: `dem._patch`, `drawsPatch`). The flight keeps its picture (later). `tests/unit/drape-tiles.spec.mjs`, `tests/controls/drape-tiles.spec.mjs`, `tests/controls/globe-resolution.spec.mjs`
- A tile pyramid of PRISM's data is a `wms` dataset with `wmsMetadata.tiles` (a path with `{z}`, `{x}`, `{y}`, read through `dataUrl`: heavy data, data home), `tileIndex` (`prism-tile-index/v1`: `{format, zooms: {z: [y·2^z + x, …]}}`, the tiles it has; nothing is asked for before it is read; a tile it lacks is known empty: never fetched, drawn clear), `maxZoom` (its deepest level) and `transparent` (clear ground), plus `tileMode` and `drapeOnTerrain`. Its tiles follow the overlay grid (`WMSOverlayRenderer._tilesForBounds`): level z has 2^z × 2^(z−1) tiles of 256 px, x from 180°W, y from 90°N, PNG north up. `tests/unit/wms-drape.spec.mjs`
- A tile set kept on another grid is a `wms` dataset with `wmsMetadata.tileGrid` (the path of its tiles.json, `prism-tile-grid/v1`: `tiles` with {level}, {row}, {col}, `tileSize`, `west`/`north`, `span0` (a level-0 tile's side, degrees), `matrices`; nothing asked before it is read): each overlay tile cut in the page from the set's tiles at the coarsest level as fine as its pixels (`src/rendering/renderers/tileGrid.js` `gridPieces`, at most 2 × 2, on whole pixels so neighbours share their edges: no seams; WMSOverlayRenderer `_loadGridTile`, the last 256 source tiles kept). A draped layer's composite is 4096 px (`DRAPE_CANVAS_SIZE`, WmsLayer): its Auto level one finer than the terrain's on its 2048 plane (`_tileZoom` follows the canvas), a picked level as far as the canvas holds it (`_levelFor`). NASA's Blue Marble (`data/bundles/blueMarble.json`, maxZoom 8): PRISM's own copy of GIBS's WMTS 500m tiles as they are (512 px JPEG, levels 0–7, 17,073 tiles, ~350 MB), `node tools/bluemarble.mjs --out data/BlueMarble` (resumable), heavy data `data/BlueMarble/` (data home); Kaveh 2026-11-12 "Our own copy": GIBS's WMS answered in 46–150 s or 504 and forbids caching (no-store). `tests/unit/tile-grid.spec.mjs`

## Particle Trajectories (JellyWatch)
- Type `particles` (`src/types/particles.js`): Lagrangian simulation runs as OceanParcels writes them (Zarr, trajectory × obs), read by `src/data/loaders/TrajectoryLoader.js` through `src/data/decoders/ZarrReader.js` (formats 2 and 3; Blosc LZ4/zlib decoded in JS, `blosc.js`; Zstd, zarr-python 3's default, by fzstd vendored in `libs/fzstd`)
- `src/layers/ParticleLayer.js` + `src/rendering/renderers/ParticleRenderer.js`: positions computed on the CPU for the time shown, two draw calls (dots coloured by `colorBy` through the dataset's ramp, a cross where a particle died, sized apart; trails of its last hours, fat lines (three's LineSegments2, as the tracks): a width in pixels); currents' arrows 9 / trails 10 / dots 11 inside the root group, after the DEM's depth clear (SceneFactory); never under the ground; nothing outside the data viewport (planar); drawn at full opacity from the start (restore and Import Data set 1; a Dataset's own default is 0.8)
- `particleMetadata`: `fields` (tooltip), `colorBy`, `deadWhen` (default alive = 0), release table (`release`, row i = particle i) → `groupBy` groups (an Outliner eye each, `hiddenGroups`), `releaseFields` (tooltip), `clock` (timeline counts days back, e.g. "before the bloom"; no bundled run uses it); `currents` {path template with {choice}: a PRISM currents grid file per run (format 'currents', daily fields), `label`, `title`} → arrows (an S111Renderer drawing into the particles' group), their days blended (u, v linearly) at the time shown, while `visualization.currents`, in PRISM's speed ramp (SPEED_STOPS) up to every run's 95th percentile (the file's `speed.scale`, as the MEDSEA currents), their own opacity (Vectors opacity; the particles' is Individuals opacity); a set of runs `runs` {path / release / name templates with {choice}, `choices` → Visualization Controls > Simulation dropdowns, a value's `set` overrides its runs' settings, `pick`}
- Registration `timeSpan(dataset)` → {range, options.clock}: read by `DatasetEventRouter`; `TimelinePanel.setTimeRange(range, {clock})` shows the clock instead of dates
- Registration `timelineRow(app, mount)` → a type's row on the timeline, made once (`Timeline.js` typeRow), shown by `DatasetEventRouter` for the type's datasets (`row.sync(dataset)`); the particles' (`src/ui/components/ParticleTimelineRow.js`): Currents (when `particleMetadata.currents`; control `currents`, `panel: 'timeline'`: saved and replayed like the others, not in Visualization Controls), Size 1–90 px, Dead size 1–90 px, Trail 0–240 h and Width 1–10 px = Rendering's Point Size (default 21 px), Dead Size (29 px), Trail and Trail Width (1 px), kept in step both ways
- File > Import Data: Zarr stores in a picked folder (`src/data/import/zarrStores.js`, by their metadata files) or in a zip, picked alone (Select File...) or in a folder (zarr-python's ZipStore, a .zarr folder zipped; read in place, ZIP64 too: `src/data/decoders/zipEntries.js`; a zip without a store is not listed; the panel says what each button opens) → `zarrImport.js`: gridded variables as NetCDF rows (`netcdfImport.js` `gridRows` / `netcdfDataset` take any reader; Subset… too), a particle run (lon, lat, time over trajectory × obs) as one particles row holding the store
- Example: Examples > C5 > "Jellywatch - Simulation (Dr. C. Barrier)" (`data/examples/jellywatch-simulation.prism`, bundle `data/bundles/jellywatch.json`, BUNDLED key `jellywatch`); data `data/JellyWatch/` (Céline Barrier's 64 runs as delivered, 956 MB, heavy data: out of git, data home; Simulation > Released from: "9 source zones" or "41 bloom sites", her "backtracking" runs drifting forward, as she confirmed 2026-10-28); their currents `data/JellyWatch/currents/` (`tools/jellywatch_currents.py`: the forcing reanalysis MEDSEA_MULTIYEAR_PHY_006_004 v202511, daily, at 5.5 m, 1/3°, the 32 release periods, 133 MB)

## Tracking Arrow Mode
- `TrackingRenderer.setArrowMode(enabled)` — toggles between positions/segments and S-111 style arrows + motion trails
- **Arrow mesh**: Single `THREE.LineSegments` with ShaderMaterial (per-vertex `color` + `alpha` attributes), 204 verts per bird (4 arrow + 200 trail)
- **Screen-space arrows**: Fixed pixel size via `worldPerPx` (same approach as S-111), `_arrowScale` multiplier
- **Motion trails**: Last N actual GPS waypoints as fading line segments (alpha 0.7→0), `_trailLength` controls visible count (0-100)
- **Tooltip**: `TrackingTooltipProvider` handles both modes — arrow mode raycasts `_arrowMesh`, maps vertex via `getArrowBirdInfo(vertexIndex)` → bird data
- **Timeline UI**: "Arrows & Trails" checkbox + Trail/Size sliders in timeline header, shown only when tracking dataset is active
- **Per-frame**: `refreshArrows()` called from animate loop for camera-dependent sizing; zero-allocation inner loop (colors cached in `_birdRGB`)
- `_syncTimelineForDataset()` manages widget visibility (S-111 trail slider vs tracking arrow toggle)

## Unified Tooltip System (M9)
- `src/ui/TooltipDispatcher.js` — single mousemove handler, single raycaster, 50ms throttle, priority-ordered provider registry
- `src/ui/TooltipManager.js` — shared DOM show/hide/position (used internally by dispatcher)
- `src/ui/providers/TrackingTooltipProvider.js` — tracking points + arrow mode hover
- `src/ui/providers/S111TooltipProvider.js` — S-111 arrow hover with 200ms live-refresh during animation
- **Single tooltip DOM element**: `#prism-tooltip` in prism-app.html (replaces per-dataset elements)
- **Provider contract**: `{ id, priority, isActive(), getTargets(raycaster, camDist), onHit(hit, event), onMiss(), onRefresh?() }`
- **Priority order**: S-111 (10) → Tracking (20) — lower number = tested first
- **To add a new tooltip**: create provider in `src/ui/providers/`, register with `APP.tooltipDispatcher.register(provider)`
- `APP.tooltipDispatcher` exposed on APP object

## Curtain Clipping Mode
- `ClippingManager.setCurtainEnabled(datasetId, enabled)` — toggle per-dataset curtain participation (max 2)
- **Curtain model**: Single dividing plane per axis pair: A.East↔B.West, A.North↔B.South, A.Bottom↔B.Top
- **Per-dataset state**: `curtain.stateA` / `stateB` store independent clipping values; `_updateUniformsCurtain()` routes to correct renderer
- **Linked sliders**: `_mirrorCurtainEdge()` bidirectionally syncs inner edges; `sliderCb()` factory handles curtain-aware callbacks
- **Dialogs**: `PrismDialog.js` — Promise-based reusable modal. Presets: `showThirdDatasetDialog()`, `showDeactivationDialog()`
- **UI**: "Curtain Mode" toggle in Geographic Clipping folder (only for clippable datasets)
- **Bridge sync**: `ControlBridges.syncGlobalControls()` syncs curtain toggle + slider values on dataset switch
- `APP.clippingManager` exposed on APP object for bridge access
- **TODO**: Improvements needed for consistency/clarity of curtain mode UX (see roadmap.md)

## Remote Data Stream (Operation DATA STREAMS)
- `src/ui/panels/RemoteDataPanel.js` — Multi-protocol cascading panel (Protocol → Server → Dataset → Parameter → Extents → Time)
- `src/data/adapters/ProtocolAdapter.js` — Abstract adapter interface: fetchServers, fetchDatasets, fetchParameters, getExtents, abort
- `src/data/adapters/ERDDAPAdapter.js` — ERDDAP adapter wrapping `ERDDAPLoader.js` (first protocol, others coming)
- **Panel ID**: `erddap-connector` (backward compat), DOM ID: `erddap-connector-panel`
- **APP references**: `APP.remoteDataPanel` (primary), `APP.erddapPanel` (backward compat alias)
- **Events**: `RemoteDataEvents.DATASET_IMPORTED` = `'erddap:dataset:imported'` (same event name for compat)
- **Protocol registry**: ERDDAP (active), OPeNDAP/THREDDS/WMS/WFS/WCS/SOS/Copernicus Marine (stubs)
- **Menu**: File > "Remote Data Stream..." (`file:remote-data`), Windows > "Remote Data Stream" (`window:remote-data`), shortcut 4
- **Cascade flow**: each dropdown enables the next on selection; spinners during fetch; "Custom URL..." option in server dropdown
- **Extents**: lat/lon/depth sliders + date pickers appear dynamically based on dataset dimensions
- **Probe/depth caches** (Phase 3): `_probeCache` keyed `server|dataset|paramId` memoises value-range resolution (probe result or heuristic); `_depthCoordCache` (datasetId → number[]) shares the depth axis across probe + stream. Both flush in `_resetFrom` when `idx ≤ 1` (protocol or server change); dataset hops preserve them.
- **Double-click re-access**: Outliner dblclick on a streamed dataset (detected via `dataMetadata.remoteQuery`) emits `remote:reconfigure` → panel seeds cascade from stored query and swaps action button to "Apply". Apply runs `_diffRemoteQuery(newQ, origQ)` — subset (all axes contained ∧ strides ≥ ∧ param unchanged) updates dataset in place via `_applySubsetInPlace` (no re-stream); superset shows confirmation dialog → re-stream on confirm, old dataset removed only after success. `_reaccessSeeding` gates programmatic cascade nudges from auto-exiting. `_createStreamedFrameAdapter(frames)` is the shared timeline-adapter factory used by both `_finalizeStream` and `_applySubsetInPlace`.
- `ERDDAPLoader.js` preserved unchanged — adapter wraps it

## Spin-off Pipeline
- Phases 1-5: DONE. Metadata-only architecture with precision per-dataset controls.
- Generator: `src/ui/generators/SpinoffGenerator.js` — assembles standalone HTML from config
- Publish endpoint: `api/publish-spinoff.php` — saves to `programs/` directory, returns URL
- Flow: Generate → POST to PHP → file saved → new tab opens at published URL
- Supports: Coastlines, DEM (GEBCO with proper mosaic scaling), Tracking (timeline/tooltip), Volume (binary data + 3D texture)
- **Exclusion levels**: section (MENUS/DATASETS/GLOBAL SETTINGS/ABOUT), group (Rendering/Appearance/Clipping), individual controls, per-dataset clipping (W/E/S/N/Top/Bottom)
- **Live Preview**: real-time exclusion feedback in 3D scene, Outliner, ControlPanel, gradient editor
- **Shared constant**: `CLIP_CONTROL_LABELS` exported from `ClippingManager.js`
- See memory file `history_spinoff.md` for details

## PRISM API page (website)
- `tools/api-tree.mjs` reads every tracked `src/` file (ESLint's parser) into one tree for the website's Documentation > PRISM API page: folders, files, classes, functions, methods and exported constants, with their doc comments, parameters and lines. `node tools/api-tree.mjs` writes `../prism_web/src/data/prism-api.json`; then build the website (`npx astro build` in prism_web). Run both again when `src/` changes
- Public: exported names, an exported object's functions (`PRISM.boot`), a class exported or reached through its exported instance (`projectManager`) and its methods; internal (dimmed on the page): the rest, `_x` and `#x` members. A file's own comment: the first block before any code, or one naming the file after its imports; without one, the comment on its first top-level call (a type registration). `tests/unit/api-tree.spec.mjs`

## Shared App Modules (`src/app/`)
Both prism-app.html and spin-offs import the same shared modules — zero code duplication:
- `ViewportManager.js` — viewport state, coordinate helpers, texture creation, mesh scaling, keyboard nav, zoom
- `GlobeViewport.js` — the globe's data viewport: centre frame, box, arrows over the poles, growth and turn (W), Sun
- `GlobeCamera.js` — the camera the globe is drawn with (W⁻¹ × the user's camera), the user's frame (grid), the layers' growth
- `SceneFactory.js` — Three.js scene/cameras/renderer/controls/lighting/grid/resize
- `ClippingManager.js` — clipping state, geographic↔normalized conversion, uniform propagation, UI folder; one box in both projections (a switch keeps it: `followProjection`, Kaveh 2026-11-14)
- `GradientManager.js` — grapick editor, gradient texture (THREE.Color.lerpColors), labels, mode switching, dockable panel
- `CornerLabels.js` — 4 CSS2DObject corner labels with geographic coordinates

## Panel Font Sizes
- **Typeface**: Play only, regular or bold (`fonts/`), completed by PRISM Symbols (`fonts/PRISM-Symbols-*.ttf`, same two weights: arrows, shapes, signs, the emoji the app uses, one colour each so they take the text's colour (a hidden layer's 👁 ZWJ 🗨 is drawn as a slashed eye), the stations' flags in colour; SIL OFL, not MIT, because of Play's licence: Play's reserved name can't be used for it). `tools/prism_symbols.py` draws it in code and writes the `unicode-range` lines. All four faces are declared under the family name Play in `src/ui/styles/main.css`, whose `*` rule starts every element in Play (form controls and `<code>`, `<pre>`, `<kbd>` don't inherit the page's; libraries' fonts lose to it on what they contain); a page without main.css declares them itself (`flight.css`). MetaCube uses the same Play. A new symbol or emoji in the sources: draw it in the tool (`play-font.spec` fails until then). Never write the emoji-style selector U+FE0F: browsers would skip the font for their own colour emoji. What neither font has (other scripts in remote data, a combining mark on a Play letter) falls back to the system's. `tests/unit/play-font.spec.mjs` rejects any other font in the sources and any character neither font draws, `tests/smoke/play-font.spec.mjs` reads what Chrome draws
- Global +2px bump via CSS rules in prism-app.html `<style>` block (targets `.prism-panel`, `.spinoff-panel`, etc.)
- Panel headers: 16px, folder titles/labels: 13px, base content: 14px
- Top menu bar excluded from bump
