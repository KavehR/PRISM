# Contributing to PRISM

PRISM (Platform for Real-time Interactive Scientific Multi-dimensional visualization) is a WebGL-based 3D data visualization tool built with Three.js. This guide covers setup, architecture, and how to contribute.

## Prerequisites

- **Node.js** >= 16
- **XAMPP** (or any local Apache server) serving the project at `http://localhost/prism/`
- **Chrome/Chromium** for running tests

## Getting Started

```bash
# Clone the repository
git clone <repo-url> /path/to/htdocs/prism
cd /path/to/htdocs/prism

# Install dependencies
npm install

# Install Playwright browsers (first time only)
npx playwright install chromium

# Start XAMPP Apache, then open:
# http://localhost/prism/prism-app.html
```

## Running Tests

PRISM uses `@playwright/test` for automated UI/integration testing. XAMPP Apache must be running.

```bash
npm test                    # All 54 tests
npm run test:smoke          # App initialization (5 tests)
npm run test:controls       # Schema-driven controls (32 tests)
npm run test:panels         # Dockable panels (12 tests)
npm run test:projection     # Projection switching (5 tests)
npm run test:report         # Open HTML test report
```

## Project Structure

```
prism-app.html                  # Main entry point (app state, init, event wiring)
src/
├── data/loaders/               # Data loaders (VolumetricDataLoader, ERDDAPLoader)
├── history/                    # Undo/redo system
├── project/
│   ├── Dataset.js              # Dataset model + getControlSchema()
│   └── ProjectManager.js       # Dataset registry, active dataset
├── rendering/
│   ├── controllers/            # TimelineAnimator
│   ├── renderers/              # VolumeRenderer, DEMTileRenderer, CoastlineRenderer, TrackingRenderer
│   └── shaders/                # GLSL vertex/fragment shaders
├── ui/
│   ├── bridges/ControlBridges.js  # Schema control → renderer API mapping
│   ├── components/
│   │   ├── ControlPanel.js     # Global + per-dataset control UI
│   │   ├── ControlFactory.js   # Schema-to-UI factory
│   │   ├── MenuBar.js          # File/Window/Help menus
│   │   └── ...
│   ├── DockManager.js          # Panel docking layout coordinator
│   ├── mixins/DockablePanelMixin.js  # Drag/resize/dock behavior
│   ├── panels/                 # OutlinerPanel, HistoryPanel, ERDDAPConnectorPanel, TimelinePanel
│   └── tools/LassoTool.js     # Freehand selection tool
└── utils/
    ├── EventBus.js             # Pub/sub event system
    └── Logger.js               # Scoped console logger
tests/
├── fixtures/prism-app.fixture.mjs  # Shared fixture (navigates, waits for init)
├── helpers/                    # Reusable test helpers
├── smoke/                      # App load tests
├── controls/                   # Per-dataset control tests
├── panels/                     # Docking + ERDDAP panel tests
└── projection/                 # Projection switching tests
```

## Key Architectural Concepts

### Schema-Driven Controls

Each `Dataset` has a `dataSpec` (VOLUMETRIC_3D, DEM_TILED, TRACKING_DATA, COASTLINES) that determines which UI controls appear. `Dataset.getControlSchema()` returns an array of control definitions:

```js
{ id, label, type, group, valueKey, options, default }
```

When the user selects a dataset in the Outliner, the `ACTIVE_DATASET_CHANGED` event fires:

1. `ControlFactory.clearSchemaFolders()` removes old per-dataset controls
2. `ControlFactory.buildFromSchema(schema, dataset, bridge)` creates new ones
3. `syncGlobalControls(APP, dataset)` updates projection dropdown, clipping, etc.

### Bridge Pattern

Bridge functions (`src/ui/bridges/ControlBridges.js`) connect generic control IDs to app-specific renderer calls:

```js
const bridge = createBridgeForDataset(APP, dataset);
// When user moves "Opacity" slider:
bridge.applyValue('opacity', 0.5);
// → internally calls APP.volumeRenderer.materialPlanar.uniforms.opacity.value = 0.5
```

### Global vs Per-Dataset Controls

- **Global** (always visible): View, Projection, Geographic Clipping, Lasso Tool
- **Per-dataset** (rebuilt on switch): Rendering, DEM Elevation, Appearance, Timeline

### Keyboard Shortcuts

Panel toggles use plain digit keys (1-4) with Ctrl+Shift fallback:

| Key | Panel |
|-----|-------|
| 1 / Ctrl+Shift+1 | Outliner |
| 2 / Ctrl+Shift+2 | History |
| 3 / Ctrl+Shift+3 | Performance Monitor |
| 4 / Ctrl+Shift+4 | ERDDAP Connector |

Both alpha and numpad digits work (uses `e.code` for physical key detection). Plain digits are skipped when typing in input fields; Ctrl+Shift always fires. **Never use F-keys or Ctrl+letter shortcuts** — they conflict with browser defaults across Chrome/Firefox/Opera.

### Dockable Panels

Any panel can be made dockable by exposing `{ panelId, panelElement, headerElement, dockWidth, dockHeight }` and calling:

```js
dockManager.registerPanel(panel);
applyDockableBehavior(panel, dockManager);
```

### EventBus

All inter-component communication uses `EventBus` pub/sub. Event names are exported next to the code that owns them: `DatasetEvents` (`Dataset.js`), `ProjectEvents` (`ProjectManager.js`), `HistoryEvents` (`HistoryManager.js`), `TimelineEvents` (`TimelinePanel.js`), `RemoteDataEvents` (`RemoteDataPanel.js`).

## Adding a New Dataset Type

1. Add a new `DataSpec` constant in `Dataset.js`
2. Define the control schema in `getControlSchema()` under the new type
3. Create a bridge function in `ControlBridges.js`
4. Add the case to `createBridgeForDataset()`
5. Write tests in `tests/controls/`

## Adding a New Test

1. Create `tests/<category>/your-test.spec.mjs`
2. Import the shared fixture: `import { test, expect } from '../fixtures/prism-app.fixture.mjs';`
3. Use `prismPage` (not `page`) for a fully-loaded PRISM page
4. Use helpers from `tests/helpers/app-helpers.mjs`
5. Run `npm test` to verify

## Code Style

- ESLint + Prettier enforced via pre-commit hook (husky + lint-staged)
- Single quotes, 4-space indent, 120 char width, trailing commas
- ES modules (no build step for development)

## Cache Busting

Module versions are centralized in the `<script type="importmap">` block in `prism-app.html`. Bump version numbers there after modifying cached modules.

## Shader Debugging

For rendering issues, use Spector.js (available at `libs/spectorjs/spector.bundle.js`). See CLAUDE.md for the full workflow.
