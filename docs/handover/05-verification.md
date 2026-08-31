# Phase 5 — Verification Harness, Assessed Adversarially

## What Exists

### Automated test suite: Playwright (`@playwright/test`)

**Configuration**: `playwright.config.mjs`. Chromium only, headless, 1280×720 viewport. 6 parallel workers (local), 2 (CI). 60s timeout per test. No retries locally, 1 retry in CI.

**Execution**: All tests require a running HTTP server (XAMPP Apache on localhost:80 or http-server on 8080).

```bash
npm test                    # All tests
npm run test:smoke          # 3 smoke tests
npm run test:controls       # 11 control tests
npm run test:panels         # 13 panel tests
npm run test:camera         # 15 camera assertions (1 spec file)
npm run test:projection     # 2 projection tests
npm run test:import         # 3 import tests
npm run test:report         # Open HTML report
```

Stress tests (`npm run test:stress`) are opt-in and excluded from the default suite.

### Shared fixture: `tests/fixtures/prism-app.fixture.mjs`

Every test that loads the PRISM app uses this fixture. It:
1. Navigates to `/prism-app.html?autoload=full`
2. Waits up to 30s for `APP.controlPanel`, `projectManager.volumeDatasetId`, `projectManager.trackingDatasetId`, `projectManager.gebcoDatasetId` to exist
3. Collects all console errors into `page._prismConsoleErrors`
4. After each test, logs unexpected errors (filtered through `known-errors.mjs`)

The fixture does NOT fail the test on unexpected errors — it only logs them. This is intentional (some errors are transient network issues).

### Known error filter: `tests/helpers/known-errors.mjs`

Three patterns are whitelisted:
1. `decompressed buffer` — LZ4 worker intermittent decompression (VGG tiles)
2. `ResizeObserver loop` — Browser internal (harmless)
3. `favicon.ico.*404` — Missing favicon

### Test helpers: `tests/helpers/app-helpers.mjs`

`page.evaluate()` wrappers for common operations: `activateDataset()`, `getVisibleFolders()`, `getControlLabelsInFolder()`, `folderVisible()`, `getAllDatasets()`.

### App-base path: `tests/helpers/app-base.mjs`

Resolves the correct base URL based on whether the repo folder is `prism`, `prism-fable-eval` (worktree), or CI (http-server at root).

---

## Test Inventory

### Smoke tests (3 tests)

| Test | Asserts | Does NOT catch |
|------|---------|----------------|
| **app-loads** | Core globals exist, ≥6 base datasets registered, no module errors | Silent shader compilation failure, wrong rendering output, missing data files |
| **examples-recipe** | Example files load and run without crash | Recipe producing wrong visual result |
| **minimal-autoload** | `?autoload=minimal` loads fewer datasets | Performance regression from the datasets that DO load |

### Controls tests (11 tests)

| Test | Asserts | Does NOT catch |
|------|---------|----------------|
| **global-controls** | View, Projection, Geographic Clipping, Lasso Tool, Data Info, Elevation folders present | Clipping slider actually affecting the shader |
| **volume-controls** | Rendering & Appearance folders appear on volume activation | Slider values not propagating to uniforms |
| **dem-controls** | GEBCO DEM controls present | DEM rendering wrong colors or elevations |
| **coastline-controls** | Coastline controls present | Coastlines rendering at wrong position |
| **tracking-controls** | Arrow mode, trail length controls present | Tracking positions wrong or trails corrupt |
| **rapid-switching** | Rapid dataset activation doesn't crash | Leaked state from previous dataset affecting current |
| **clipping-controls** | Geographic clipping + curtain mode UI | Curtain clipping producing wrong visual |
| **exaggeration-sync** | Global exaggeration sliders fan out to all datasets; **Depth-Glue invariant** (DEM and volume share same metres→worldY conversion) | Exaggeration sync working for value but visual result wrong |
| **history-undo** | Undo/redo via History panel | History not capturing all state changes |
| **s111-seabed-mask** | S-111 seabed masking from GEBCO | Masking at wrong depth or geographic position |
| **tessellation-guard** | VGG tessellation clamping | Degenerate triangles at extreme tessellation |

### Camera tests (1 file, 15+ assertions)

| Test | Asserts | Does NOT catch |
|------|---------|----------------|
| **No-move actions** | Visibility toggles don't move camera | Camera drifting by sub-pixel amounts over many toggles |
| **Smooth transitions** | Camera view switches are animated (≤20% progress in same JS tick) | Animation easing being wrong (visually jerky) |
| **Dataset activation** | Activating a dataset does NOT move camera | Camera position accumulating float error |
| **Go to layer** | Frames camera on dataset bounds | Framing being wrong for non-standard bounds |
| **Ortho round-trip** | persp→ortho→persp preserves state | Zoom level drift across ortho toggles |
| **Projection switch** | Camera stays outside geometry | Camera ending up inside volume after switch |

### Panel tests (13 tests)

| Test | Asserts | Does NOT catch |
|------|---------|----------------|
| **erddap-panel** | Panel exists, correct dockable interface, cascading dropdowns, buttons | Cascade actually fetching data from servers |
| **data-analysis-context** | Data Analysis panel exists with correct controls | Depth profiler producing wrong values |
| **docking** | Multi-panel drag/resize/dock layout | Panels overlapping at specific screen sizes |
| **dock-persistence** | Dock state saved/restored across reload | Restore producing wrong panel dimensions |
| **remote-data-*** (8 tests) | Protocol adapter UI for each of 8 protocols | Adapter actually communicating with servers correctly |

### Import tests (3 tests)

| Test | Asserts | Does NOT catch |
|------|---------|----------------|
| **csv-tracking-import** | CSV detection + end-to-end import registers in Outliner | Imported tracking data rendered at wrong positions |
| **csv-column-detect** | Column type inference | Misdetection on ambiguous columns |
| **xlsx-column-detect** | XLSX multi-sheet handling | Large file handling, memory issues |

### Projection tests (2 tests)

| Test | Asserts | Does NOT catch |
|------|---------|----------------|
| **projection-switching** | Planar↔spherical toggles without crash | Coordinate transform errors on the sphere |
| **s102-s104-spherical** | IHO surfaces exist on sphere | Surface displaced wrong on sphere |

### Unit tests (14 tests)

Parser and adapter logic tests. Run in a standalone harness (`tests/unit/harness.html`), no 3D scene. Test DAS/DDS parsing, capabilities parsing, STAC catalogs, credential management. These are structural tests — they verify parsing correctness, not rendering.

---

## `.claude/settings.json` Hooks

| Hook | Trigger | Action |
|------|---------|--------|
| **SessionStart** | Session begins | Delete all `playwright*` temp dirs; kill orphan browser processes matching `playwright_chromiumdev_profile` or `playwright-artifacts` |
| **SessionEnd** | Session ends | Delete Playwright temp dirs >5 minutes old |
| **PostToolUse** | Bash calls matching `npm test:*`, `npx playwright:*`, `taskkill:*`, `pkill:*` | Run `tools/cleanup-playwright.ps1 -Watchdog -Quiet` — reaps orphan chrome-headless-shell (parent dead) + idle processes (>5min, <1s CPU). Threshold-gated at 8 processes. Never kills MCP/Claude harness nodes. |

The PostToolUse hook matcher uses `Bash(npm test:*)` syntax which matches the command prefix. The cleanup script has a preservation regex that excludes `@modelcontextprotocol`, `@playwright/mcp`, `claude-cli`, and `anthropic` from process termination.

---

## Browser Testing Policy

- **Chrome (Chromium)**: Automated tests via Playwright, headless. This is the only automated browser.
- **Firefox**: Visual verification only, opt-in via MCP browser tools (`.claude/firefox.mcp.json`). No automated Firefox tests exist or are planned.
- **Safari/Edge**: Not tested.
- **Multi-worker concurrency**: Parallel workers within one `npm test` command are allowed. Parallel `npm test` commands are banned. The watchdog reaps orphans between runs.

---

## Adversarial Assessment

### 1. If a change silently broke the volume rendering — wrong isosurface, shifted coordinates, a clipping plane off by a layer — would anything in this repo fail?

**No.** Nothing would fail.

The test suite verifies that folders and controls _exist_ in the DOM. It never evaluates the WebGL canvas output. A shader could produce a completely black screen, render the volume upside-down, or shift all isosurfaces by one depth level, and every test would pass.

The closest check is the exaggeration-sync test, which verifies that DEM and volume _share the same metres-to-worldY conversion factor_ — but this is a JavaScript-side value comparison, not a visual verification. The actual rendered output is not inspected.

### 2. What is the smallest set of additional checks that would meaningfully change that answer?

1. **Reference-image comparison for one canonical view.** Load UU-P07 at default settings, capture the WebGL canvas as an image, compare against a golden reference with a pixel-difference threshold (e.g., SSIM > 0.98). This would catch: wrong colormap, shifted coordinates, missing depth levels, black screen, flipped axes. A single test, one reference image, would cover the most dangerous class of silent regression.

2. **Numerical volume sample test.** Use `page.evaluate()` to call `VolumeRenderer.sampleVolumeAt(u, v, w)` (or the equivalent texture readback) at 3-5 known coordinates and compare against known physical values. This would catch: data corruption during loading, wrong texture dimensions, depth remap errors.

3. **Clipping boundary test.** Set clipping to a known geographic box, render, read back a pixel at the box edge and one pixel outside. The outside pixel should be background color. This would catch: clipping uniform normalization errors, off-by-one in the shader.

4. **Depth-alignment screenshot.** Render earthquake dots alongside the depth ruler, capture image, verify dots align with ruler ticks (pixel-level comparison at a few known depths). This would catch: `depthToTexFrac` divergence if a second implementation is accidentally introduced.

None of these exist today.

### 3. Is there any reference-image, golden-frame or numerical-output comparison?

**No.** There is none. Zero visual regression testing. Zero numerical output verification. The entire rendering pipeline — shaders, uniforms, textures, coordinate transforms, depth mapping, projection — is verified exclusively by a human looking at the screen.

The stress tests (`extreme-rendering.spec.mjs`, `spector-boot.spec.mjs`) exist but only check that the app doesn't crash under load or that Spector.js can capture a frame. They do not compare the captured frame against a reference.
