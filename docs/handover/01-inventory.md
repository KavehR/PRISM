# Phase 1 — Inventory and History

## Raw Outputs

### git log --oneline -n 400

(Abbreviated for readability; the full 905-commit history is on master.)

```
72e292b5 fix(metacube): use relative CORS proxy URLs for server compatibility
41bb61e8 fix: reconcileVizState falls back to dataSpec when name/id miss
506ae8fb rename UU-P07 dataset to "UU-P07 - Mantle Temperature Anomalies"
42a2ec24 sign PRISM v1.0.0 — attribution, dedication, copyright
697f3f33 fix: select GEBCO_2024 on load even when other datasets already active
...
9cba2067 refactor: extract AutoLoaders.js from prism-app.html (-589 lines)
623bce77 refactor: extract DatasetEventRouter.js from prism-app.html (-727 lines)
...
6e838263 refactor: unify depthToTexFrac into single shared utility
...
5fec595b fix(volume): eliminate ortho ghost-copy artifact — BackSide in ortho mode
...
138ec18e Initial commit: PRISM foundation with geographic clipping and GPU debugging
```

### git log (shader paths, last 60)

```
a9e1f21d 2026-06-18 chore: remove dead external volume shader files
f80dea3e 2026-04-21 feat: spherical projection for IHO S-102 bathymetry + S-104 water level
ffa7035d 2026-04-16 refactor: M12 extract IHO surface shaders to external .glsl files
dac89e46 2026-01-10 Fix freehand lasso raycasting for spherical projection
437c0b62 2026-01-09 Fix 2-vertex lasso clipping and position vertices at volume surface
d93e20cf 2026-01-06 Fix spherical shader clipping coordinate indices
138ec18e 2026-01-05 Initial commit: PRISM foundation with geographic clipping and GPU debugging
```

Only the IHO surface shaders (`src/rendering/shaders/iho/`) are external `.glsl` files. The volume shaders (planar + spherical) are inline string literals inside `VolumeRenderer.js` (~1600 lines of GLSL embedded in JS).

### git shortlog -sn

```
   905  Kaveh Rassoulzadegan
```

Single author. All 905 commits. The `Co-Authored-By: Claude` trailer on many commits reflects AI pair programming; there is no second human contributor.

### git ls-files | wc -l

```
13061
```

The vast majority are vendored third-party files (Three.js, jQuery, FancyTree, Grapick). First-party source is ~200 files.

### Top 40 first-party files by line count

```
 7638 prism-app.html
 6238 src/ui/panels/RemoteDataPanel.js
 4468 src/rendering/renderers/DEMTileRenderer.js
 3122 src/rendering/renderers/VolumeRenderer.js
 3005 src/ui/panels/DataAnalysisPanel.js
 2791 src/ui/tools/LassoTool.js
 2634 src/ui/panels/SpinoffPanel.js
 2525 src/ui/panels/OutlinerPanel.js
 2046 src/project/Dataset.js
 1768 src/rendering/renderers/GeoTectonicRenderer.js
 1507 src/data/loaders/ERDDAPStreamLoader.js
 1490 src/rendering/renderers/TrackingRenderer.js
 1393 src/ui/components/ControlPanel.js
 1374 src/app/AppInitializer.js
 1343 src/rendering/renderers/S111Renderer.js
 1302 src/app/ClippingManager.js
 1240 src/rendering/renderers/WMSOverlayRenderer.js
 1180 src/ui/panels/DataImportPanel.js
 1100 src/app/PrismOrbitControls.js
 1027 src/ui/bridges/ControlBridges.js
 1019 src/app/ViewportManager.js
 1005 src/ui/panels/RawDataPanel.js
  939 src/data/loaders/OPeNDAPStreamLoader.js
  929 src/rendering/renderers/S111SmokeLayer.js
  927 src/app/DatasetEventRouter.js
  833 src/app/GradientManager.js
  819 src/project/ProjectManager.js
  812 src/rendering/renderers/S111ParticleLayer3D.js
  760 src/ui/panels/LegendPanel.js
  711 src/ui/components/PerformanceMonitor.js
  707 src/rendering/renderers/CoastlineRenderer.js
  691 src/ui/panels/TimelinePanel.js
  662 src/ui/examples/RecipeRunner.js
  651 src/rendering/renderers/CoastlineTileRenderer.js
  650 src/utils/CoordinateTransforms.js
  630 src/ui/components/MenuBar.js
  627 src/simulation/MantleDynamics.js
  609 src/rendering/renderers/TSRenderer.js
  601 src/rendering/renderers/WFSVectorRenderer.js
  601 src/app/AutoLoaders.js
```

### git status --ignored --short (abridged)

Modified (unstaged):
```
 M libs/MGS.2.GUI.js
 M libs/MGS.2.geometry.js
```

Untracked: ~40 items (test HTML files, data files, MetaCube test projects, screenshots, vendored lz4-wasm).

Ignored: ~120 items. Major categories:
- `data/CoastlinesHD/`, `data/GEBCO_2024_tile_lz4/`, `data/IHO/`, `data/TS/`, `data/MEDSEA/`, `data/Mascle/` — large binary data directories
- `node_modules/`, `libs/node_modules/` (except lz4-wasm which is vendored)
- `test-report*/`, `test-results/`, `.playwright-mcp/`
- `.claude/settings.local.json`, `.claude/skills/`
- Dozens of ephemeral `.png` screenshots at repo root
- `old/` directory with optimization scripts

### git worktree list

```
C:/xampp/htdocs/prism  72e292b5 [master]
```

Single worktree. No active feature branches.

### Branches

```
* master
  remotes/server/master
```

Single branch. No `main` branch exists despite `CLAUDE.md` referencing one. The remote is named `server`, not `origin`.

---

## Directory Layout

| Directory | Purpose |
|-----------|---------|
| `src/` | All first-party application code (ES modules) |
| `src/app/` | Core application modules shared between prism-app and spin-offs (ViewportManager, SceneFactory, ClippingManager, etc.) |
| `src/rendering/` | Renderers, shaders, materials, tile atlas, timeline controller |
| `src/ui/` | UI components, panels, dialogs, bridges, providers, styles |
| `src/data/` | Loaders, adapters, parsers, decoders, caches, import pipeline |
| `src/project/` | Dataset model, ProjectManager, serialization (ZipContainer, RecipeSerializer) |
| `src/utils/` | Logger, EventBus, CoordinateTransforms, depthMapping, MathUtils |
| `src/simulation/` | MantleDynamics (fluid simulation for UU-P07 timeline) |
| `src/workers/` | Web Workers (viewport extraction, lz4 decoding) |
| `src/history/` | Undo/redo (HistoryManager, DatasetHistoryManager) |
| `src/events/` | Event constants |
| `src/config/` | Configuration constants |
| `src/core/` | Core utilities |
| `src/debug/` | GPU debugging (Spector.js wiring) |
| `libs/` | Vendored third-party libraries (Three.js, jQuery, FancyTree, Grapick, lil-gui, Spector.js, etc.) |
| `libs/MGS.2.*.js` | MetaCube core files (geometry, GUI, state, interaction, etc.) |
| `libs/mc-*.js` | MetaCube modular components (dialog, entity-registry, interaction, render-panel) |
| `libs/kegg/` | KEGG loaders and renderers |
| `data/` | Binary data volumes, tile pyramids, GeoJSON coastlines, autoload config |
| `programs/HMS/` | Spin-off generated HTML files |
| `tests/` | Playwright test suite (smoke, controls, panels, camera, import, projection, unit) |
| `tools/` | Python converters, Node.js utilities, PowerShell cleanup scripts |
| `api/` | PHP server-side (CORS proxy, spin-off publish endpoint) |
| `css/` | Global CSS (includes MetaCube styles) |
| `fonts/` | Custom fonts |
| `logo/` | Branding assets |
| `docs/` | Documentation |
| `old/` | Archived legacy files (pre-modular monolithic HTMLs) |
| `three.js-master/` | Duplicate Three.js tree (tracked; `libs/three.js-master/` is the live copy) |
| `Giuseppe/` | MetaCube test data (metagenome ZIP archives) |
| `dist/` | Build output (gitignored but directory exists) |
| `assets/` | Static assets |

---

## What a Fresh Clone Is Missing

A fresh `git clone` will be missing everything needed to actually run the app:

1. **Binary data volumes** (gitignored): `data/GEBCO_2024_tile_lz4/` (~2GB LZ4-compressed DEM tiles), `data/CoastlinesHD/` (18K JSON tiles), `data/IHO/` (S-111/S-102/S-104 converted .bin+.json), `data/TS/` (Tropical Signals station data), `data/MEDSEA/` (Mediterranean currents), `data/Mascle/` (geotectonic shapefiles), `data/Spakman/` (UU-P07 volume binary). Without these, only coastline outlines and empty scenes render.
2. **npm dependencies**: `node_modules/` is gitignored. Run `npm install` for Playwright and xlsx.
3. **Apache server**: The app is served by XAMPP Apache at `http://localhost/prism/`. No build step; ES modules load directly via import maps.
4. **Playwright browsers**: `npx playwright install chromium` after npm install.
5. **`.claude/settings.local.json`**: Local Claude Code hook overrides (gitignored).

The vendored runtime bundles in `libs/` ARE tracked (Three.js build, Grapick dist, FancyTree dist, uuidv7 dist, lz4-wasm). A fresh clone can boot the HTML page — it just has no data to display.

---

## How the Project Evolved

### Shape-changing moments

**1. Initial commit (138ec18e, 2026-01-05)**
Everything was a single HTML file with inline shaders, inline JS, inline CSS. Geographic clipping and GPU debugging (Spector.js) were present from day one. The volume renderer, lasso/SDF clipping system, and dual-projection (planar/spherical) architecture were all in the initial commit.

**2. Modularization wave (~commit 429873dd through 9cba2067, mid-2026)**
A series of extractions pulled prism-app.html from a ~10K+ line monolith down toward ~7600 lines. Key extractions:
- `IHOHelpers.js` and `IHOSurfaceManager.js` (S-102/S-104 surface management)
- `NavigationHelpers.js` (camera framing, "Go to layer")
- `DatasetEventRouter.js` (event dispatch for dataset changes)
- `AutoLoaders.js` (startup data loading orchestration)
- `AppInitializer.js` (shared init for prism-app and spin-offs)

These extractions created the `src/app/` layer. Before this, all wiring lived in prism-app.html. After, prism-app.html became an init-and-wire host that delegates to modules. The extraction is incomplete — prism-app.html still contains ~7600 lines of inline wiring, adapter factories, and event handlers.

**3. Remote Data Stream + protocol adapters (~mid-2026)**
The introduction of 8 protocol adapters (ERDDAP, OPeNDAP, THREDDS, WMS, WFS, WCS, SOS, CMEMS) established the `src/data/adapters/` and `src/data/parsers/` layers. This was the single largest feature expansion, adding RemoteDataPanel (6238 lines) and a cascade-driven UI pattern. The stream loaders (ERDDAPStreamLoader, OPeNDAPStreamLoader) handle multi-megabyte binary downloads with progress tracking.

**4. MetaCube integration (~commits a67f7297 through 72e292b5, late 2026)**
MetaCube (biochemical pathway visualization) was integrated as a parallel entry point (`MGS.2a.html`) sharing PRISM's OutlinerPanel, ControlPanel, EventBus, and ProjectManager. This established the plugin/integration pattern: separate scene, shared UI infrastructure, cross-view selection via EntityRegistry. ~90 commits with the `(metacube):` prefix.

**What the architecture is now**: A SPA served by Apache, using native ES modules via import maps (no bundler). `prism-app.html` is still the god module for PRISM proper; `MGS.2a.html` is the parallel entry point for MetaCube. Both import from `src/`. The render loop is a single `requestAnimationFrame` chain with activity-based idle detection.
