# Phase 7 — Conventions and Protected Zones

## Naming, File Organisation, and Code-Style Conventions

### Module style: ES modules, no bundler

**Load-bearing.** The entire application uses native ES modules via `<script type="importmap">` in prism-app.html. There is no build step, no bundler, no transpilation. Files are served directly by Apache. If you introduce a module that needs bundling (TypeScript, JSX, CommonJS), it will not load.

### Cache busting via import map

**Load-bearing.** All first-party module URLs carry `?v=N` cache-bust suffixes, declared centrally in the import map in `prism-app.html` `<head>`. When you change a module, you bump its version number in the import map — not in the import statement. Import statements use bare paths (`./src/app/ViewportManager.js`), and the import map resolves them to versioned URLs.

### File naming

**Incidental.** PascalCase for classes/components (`VolumeRenderer.js`, `ControlPanel.js`), camelCase for utilities and loaders (`depthMapping.js`, `csvColumnDetect.js`). No strict enforcement. Some files break the pattern (`app-helpers.mjs`, `known-errors.mjs` in tests).

### Test file naming

**Incidental.** `*.spec.mjs` extension. Tests in `tests/<category>/`. `.mjs` extension because Playwright uses ESM.

### Commit message format

**Incidental but consistent.** `type(scope): description` — e.g., `fix(volume):`, `feat(metacube):`, `refactor:`. The types used are: `feat`, `fix`, `refactor`, `perf`, `chore`, `config`, `docs`, `data`, `revert`, `debug`. Not enforced by hooks.

### DataSpec naming

**Load-bearing.** `DataSpec` enum values are used as keys in switch statements, Outliner icon dispatch, and serialization. Adding new values is safe. Changing or removing existing values breaks OutlinerPanel icon dispatch, ControlBridges factory dispatch, and any code that switches on DataSpec.

---

## Caption / Label Format for Publication-Facing Output

The depth-interval format used in captions (e.g., for figures in papers or presentations):

**Example**: For an earthquake at 127 km depth in a UU-P07 volume with depth levels `[5, 15, 27.5, 52.5, 100, 150, 200, 300, ...]`:

> "Depth: 127 km (between levels 5 and 6: 100–150 km)"

Where levels are 1-based indices into the depth level array. The format communicates both the physical depth and the resolution bracket of the data at that depth. `depthToTexFrac()` is used for placement; the raw level array provides the caption brackets.

For geographic positions: `Lat: 38.2°N | Lon: 15.6°E | Depth: 127 km` — degrees with N/S/E/W suffix, depth in km positive downward.

---

## Shared Modules That Must Be Reused

These modules are shared between prism-app.html and spin-offs (generated standalone HTML files). Reimplementing their logic locally breaks the shared-behavior contract.

| Module | Why it must be shared |
|--------|----------------------|
| `src/app/ViewportManager.js` | Viewport state, coordinate helpers, mesh scaling |
| `src/app/SceneFactory.js` | Scene, cameras, renderer, controls, depth-clear sentinel |
| `src/app/ClippingManager.js` | Clipping state, uniform propagation |
| `src/app/GradientManager.js` | Gradient texture, labels |
| `src/app/CornerLabels.js` | Geographic coordinate labels |
| `src/app/LayerSync.js` | Coastline/DEM/tracking viewport sync |
| `src/utils/depthMapping.js` | `depthToTexFrac()` — THE single source of truth for depth mapping |
| `src/utils/EventBus.js` | Singleton event emitter |
| `src/project/Dataset.js` | Data model, DataSpec enum |
| `src/project/ProjectManager.js` | Dataset registry |

---

## Files and Directories That Must Not Be Split, Moved, or Renamed

| Path | Reason |
|------|--------|
| `prism-app.html` | Hardcoded in test fixtures (`prism-app.fixture.mjs`), in the import map, in Apache server config. Moving it breaks all tests and the deployed URL. |
| `src/utils/depthMapping.js` | Single source of truth for depth conversion. Its import path is relied on by multiple modules. |
| `libs/three.js-master/build/` | Import map resolves `"three"` to this path. Renaming breaks all Three.js imports. |
| `libs/grapick-master/dist/` | CSS and JS loaded by `<link>` and `<script>` tags in HTML. |
| `libs/fancytree-master/dist/` | Loaded by `<script>` tags. OutlinerPanel depends on FancyTree's jQuery plugin. |
| `libs/uuidv7-main/dist/` | `Dataset.js` imports `uuidv7` from this path. |
| `data/autoload.json` | Read by `AutoLoaders.js` at startup to determine which datasets to load. |
| `data/coastlines.json` | Low-res coastline data loaded by CoastlineRenderer. |
| `api/cors-proxy.php` | Server-side CORS proxy. URL structure is baked into adapter code. |
| `api/publish-spinoff.php` | Spin-off publish endpoint. URL baked into SpinoffPanel. |

---

## Vendored Third-Party Code

| Library | Location | Version | Management |
|---------|----------|---------|------------|
| Three.js | `libs/three.js-master/` | r175 (approximate) | Vendored; entire examples/jsm tree tracked for addons (OrbitControls, CSS2DRenderer, etc.) |
| jQuery | `libs/jquery/` | 3.6.0 | Vendored |
| jQuery UI | `libs/jquery/jquery-ui-1.12.1.custom/` | 1.12.1 | Vendored (custom build for draggable/resizable) |
| FancyTree | `libs/fancytree-master/` | Latest (unversioned) | Vendored |
| Grapick | `libs/grapick-master/` | Latest (unversioned) | Vendored (gradient editor) |
| Spector.js | `libs/spectorjs/` | Latest (unversioned) | Vendored (WebGL frame debugger) |
| lz4-wasm | `libs/node_modules/lz4-wasm/` | — | Vendored (LZ4 decompression for GEBCO tiles) |
| uuidv7 | `libs/uuidv7-main/` | — | Vendored (UUID v7 generation for dataset IDs) |
| lil-gui | `libs/lil-gui.esm.min.js` | — | Vendored (MetaCube settings panel, legacy) |
| sql.js | `libs/sql.js/` | — | Vendored (GeoPackage SQLite reader) |
| jszip | `libs/jszip.min.js` | — | Vendored (ZIP reading/writing for .prism files) |
| geotiff | `libs/geotiff/` + `libs/geotiff.bundle.min.js` | — | Vendored (GeoTIFF decoder for WCS) |

There is also a duplicate `three.js-master/` at the repo root (tracked). This appears to be the original copy before it was moved to `libs/`. Both are tracked. The import map points to `libs/three.js-master/`.

All vendored libraries are tracked in git (overriding the default `node_modules/` and `dist/` gitignore rules via explicit `!libs/...` re-includes in `.gitignore`). This is deliberate — the app must boot from a fresh clone without `npm install` for the vendored runtime.

npm `node_modules/` at the repo root is gitignored and only contains Playwright and xlsx (for testing and import functionality).

---

## Claude-Specific State Inventory

### `CLAUDE.md` (tracked, repo root)

The main instruction file. ~350 lines. Contains:
- Project overview
- File inventory and architecture notes
- Testing protocol and test directory structure
- Shader debugging instructions (Spector.js)
- Detailed architecture notes for every major subsystem
- Naming conventions, coordinate systems, dataset relationships

**Accuracy**: Generally accurate as of the last update. The cache-bust version numbers in the "Architecture Notes" section are outdated (they trail the actual import map values). The `APP.VOLUME_SCALE` is listed as `{x: 0.5, y: 0.5, z: 0.5}` in the memory file but `{x: 1.0, y: 0.5, z: 0.5}` in prism-app.html — the code is authoritative.

### `.claude/settings.json` (tracked)

Playwright MCP permissions and 3 hooks (SessionStart, SessionEnd, PostToolUse). See Phase 5 for details.

### `.claude/settings.local.json` (gitignored)

Local hook overrides. Not visible to other users. Contains the actual watchdog configuration, which may differ from settings.json.

### `.claude/PROJECT_SUMMARY.md` (untracked)

Auto-generated project summary. Not authoritative.

### `.claude/CLAUDE_GPU_DEBUG.md` (gitignored)

GPU debugging notes from early development. Potentially outdated.

### `.claude/restart_gebco_seabed_masking.md` (gitignored)

Session restart prompt for a completed feature. Stale.

### `.claude/firefox.mcp.json` (tracked)

MCP config for opt-in Firefox browser testing. Contains one server entry for `@anthropic-ai/mcp-server-playwright` with `--browser firefox`.

### `.claude/skills/` (gitignored)

Custom Claude Code skills directory. Contains at least a `/wrap` skill (per memory files).

### Memory files (`~/.claude/projects/.../memory/`)

**66 files** across these categories:

- `MEMORY.md` — Index file, loaded into every conversation
- `architecture*.md` (5 files) — Coordinate systems, Y-axis, project file format, credentials
- `feedback_*.md` (21 files) — User preferences and rules (e.g., "never move camera on Outliner click", "always ask before running tests", "persist ideas immediately")
- `project_*.md` (24 files) — Per-feature work logs (MetaCube, DEM zoom, data streams, etc.)
- `roadmap.md` — Priorities and TODO items
- `deployment.md` — Server access details
- `user_team.md` — Team member info
- `iho_*.md` (2 files) — IHO data analysis
- `reference_*.md` (1 file) — Playwright MCP reference
- `restart_*.md` / `session_*.md` (4 files) — Session restart prompts

**Potential contradictions with CLAUDE.md**:
- `architecture.md` lists `VOLUME_SCALE = {x: 0.5, ...}` but CLAUDE.md says `{x: 1.0, y: 0.5, z: 0.5}`. The code (`prism-app.html` line 700) says `{x: 1.0, y: 0.5, z: 0.5}`. The memory file is outdated.
- `architecture.md` lists cache-bust versions that are older than the current import map.
- The memory file mentions `VGG DEM Y: -0.26` which is no longer accurate — Y positions are now computed dynamically via `metersToWorldY()`.

These are not dangerous contradictions — they're stale numeric values. The code is always authoritative over memory files.
