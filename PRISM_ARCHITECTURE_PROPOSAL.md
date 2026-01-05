# PRISM - Architecture Proposal & Refactoring Plan

**Project**: PRISM (Platform for Real-time Interactive Scientific Multi-dimensional visualization)
**Goal**: Unified web-based 3D/4D rendering of scientific datasets (genomics, geospatial, volumetric)
**Target**: Maintainable, modular codebase optimized for AI-assisted development

---

## Executive Summary

After analyzing the three main applications (MGS2a, sample_10, world_temp), I propose a **unified modular architecture** that consolidates shared functionality while preserving domain-specific features. The architecture prioritizes:

1. **Code reusability** across Bio/Geo modes
2. **Clear separation of concerns** (rendering, data loading, UI, domain logic)
3. **AI maintainability** through well-documented modules
4. **Production-ready** build pipeline (Webpack/Rollup)
5. **Extensibility** for new data sources (ERDDAP, KEGG, NCBI, NetCDF, CSV)

---

## Current State Analysis

### 1. **MGS.2a.html** - Genomics Visualizer (7KB HTML + ~330KB modules)
**Strengths:**
- ✅ Already modular (MGS.2.js, MGS.2.GUI.js, MGS.2.geometry.js)
- ✅ Has lil-gui menu system with File/Examples/Windows/Settings
- ✅ Fancytree integration for hierarchical data (Taxonomy browser)
- ✅ Project/Sample/Metagenome/Organism/Metabolism/Pathway data models

**Architecture:**
```
MGS.2a.html
├── libs/MGS.2.js (3.8KB) - Core bio models (MCProject, Sample, Pathway, etc.)
├── libs/MGS.2.GUI.js (99KB) - lil-gui menu system, UI initialization
└── libs/MGS.2.geometry.js (231KB) - Scene setup, rendering, geometry generation
```

**Dependencies:**
- Three.js (ES modules)
- lil-gui (menu system)
- jQuery + jQuery UI (dialogs)
- Fancytree (tree views)
- JSZip, SHA3 (data processing)

**Key Features:**
- Hierarchical biological data visualization
- KEGG pathway integration (commented out)
- 3D cube rendering with genomic data
- Scene graph outliner
- Taxonomy tree browser

---

### 2. **sample_10.html** - Geospatial DEM Viewer (152KB monolithic)
**Strengths:**
- ✅ Tile-based streaming (256x256 tiles)
- ✅ LZ4 decompression for efficient data transfer
- ✅ Multi-dataset comparison (curtain views)
- ✅ Real-time data fetching from endpoints

**Architecture:**
```
sample_10.html (monolithic - 3,376 lines)
├── Inline CSS styling
├── Inline JavaScript (ES6 modules)
│   ├── Three.js integration
│   ├── lil-gui controls (sidebar)
│   ├── Tile loading system
│   ├── LZ4 decompression
│   ├── Canvas-based overview map
│   └── Multi-dataset management
```

**Dependencies:**
- Three.js (ES modules)
- lil-gui
- LZ4 decoder
- Fetch API for tile streaming

**Key Features:**
- Polygonal DEM elevation rendering
- Tile-based progressive loading
- Multiple dataset layers
- 2D overview map with pan/zoom
- Dataset comparison tools
- Curtain rendering between datasets

---

### 3. **world_temp_v6_optimized.html** - Volumetric Data Carving (358KB)
**Strengths:**
- ✅ Advanced volume raycasting (planar & spherical)
- ✅ SDF-based GPU clipping (resolution-independent)
- ✅ Lasso selection tool (polygonal & freehand)
- ✅ Gradient editor (Grapick)
- ✅ Coastline overlays
- ✅ Dual projection modes (planar/spherical)

**Architecture:**
```
world_temp_v6_optimized.html (monolithic - 7,578 lines)
├── Inline CSS
├── Inline shaders (GLSL)
│   ├── Planar vertex/fragment shaders
│   ├── Spherical vertex/fragment shaders
│   └── SDF clipping functions
└── Inline JavaScript
    ├── Volume raycasting engine
    ├── Lasso selection system
    ├── Coordinate transformations
    ├── GUI (dat.GUI-style)
    ├── Coastline rendering
    └── Gradient editor integration
```

**Dependencies:**
- Three.js (ES modules)
- lil-gui / dat.GUI
- Grapick (gradient editor)
- OrbitControls
- Stats.js
- CSS2DRenderer (labels)

**Key Features:**
- 3D texture volume rendering (720×360×29 voxels)
- Planar/spherical projection switching
- SDF-based polygon clipping (GPU-accelerated)
- Lasso selection (2-8 vertices)
- Temperature anomaly visualization
- Depth-based slicing
- Real-time camera position tracking

---

### 4. **Legacy Files** (Context & Techniques)

#### viewerV20.php (3,350 lines)
- **Purpose:** Early prototype for data streaming
- **Key Features:**
  - ERDDAP endpoint integration
  - NetCDF data parsing
  - Multiple dataset management
  - Custom shading techniques
  - PHP-based data proxy

#### kvsgui.js (6,471 lines)
- **Purpose:** Custom GUI system (pre-lil-gui)
- **Key Features:**
  - Menu system
  - File dialogs
  - Settings panels
  - Custom controls

---

## Proposed Modular Architecture

### Directory Structure
```
prism/
├── index.html (or prism.html)          # Main entry point
├── src/
│   ├── core/
│   │   ├── PrismApp.js                 # Main application controller
│   │   ├── ModeManager.js              # Bio/Geo mode switching
│   │   └── ProjectManager.js           # Project/session management
│   ├── data/
│   │   ├── loaders/
│   │   │   ├── DataLoader.js           # Base loader class
│   │   │   ├── NetCDFLoader.js         # NetCDF file loader
│   │   │   ├── CSVLoader.js            # CSV/TSV loader
│   │   │   ├── ERDDAPLoader.js         # ERDDAP endpoint
│   │   │   ├── KEGGLoader.js           # KEGG API
│   │   │   ├── NCBILoader.js           # NCBI endpoint
│   │   │   └── TileLoader.js           # Tile-based streaming
│   │   ├── processors/
│   │   │   ├── LZ4Decompressor.js      # LZ4 decompression
│   │   │   ├── DataNormalizer.js       # Data standardization
│   │   │   └── SpatialIndexer.js       # Spatial data indexing
│   │   └── models/
│   │       ├── BioModels.js            # Genomic data models (from MGS.2.js)
│   │       ├── GeoModels.js            # Geospatial data models
│   │       └── VolumeData.js           # Volumetric data structure
│   ├── rendering/
│   │   ├── renderers/
│   │   │   ├── VolumeRenderer.js       # Volumetric raycasting
│   │   │   ├── DEMRenderer.js          # DEM polygonal rendering
│   │   │   ├── GeometryRenderer.js     # Bio visualization (from MGS.2.geometry.js)
│   │   │   └── TileRenderer.js         # Tile-based rendering
│   │   ├── shaders/
│   │   │   ├── volumePlanar.vert.glsl  # Planar volume vertex shader
│   │   │   ├── volumePlanar.frag.glsl  # Planar volume fragment shader
│   │   │   ├── volumeSpherical.vert.glsl
│   │   │   ├── volumeSpherical.frag.glsl
│   │   │   ├── sdfClipping.glsl        # Shared SDF functions
│   │   │   └── coastlines.glsl         # Coastline shaders
│   │   ├── materials/
│   │   │   ├── VolumeMaterial.js       # Volume raycasting material
│   │   │   └── DEMMaterial.js          # DEM terrain material
│   │   └── effects/
│   │       ├── GradientEditor.js       # Grapick integration
│   │       └── PostProcessing.js       # Post-effects (future)
│   ├── ui/
│   │   ├── GUI.js                      # Main GUI controller (unified lil-gui)
│   │   ├── menus/
│   │   │   ├── FileMenu.js             # File operations
│   │   │   ├── EditMenu.js             # Edit operations
│   │   │   ├── ViewMenu.js             # View controls
│   │   │   ├── ModeMenu.js             # Bio/Geo mode switching
│   │   │   └── WindowsMenu.js          # Window management
│   │   ├── panels/
│   │   │   ├── DataPanel.js            # Dataset management
│   │   │   ├── LayersPanel.js          # Layer controls
│   │   │   ├── SettingsPanel.js        # Application settings
│   │   │   └── TaxonomyPanel.js        # Bio taxonomy browser
│   │   ├── tools/
│   │   │   ├── LassoTool.js            # Lasso selection
│   │   │   ├── MeasureTool.js          # Measurement tools
│   │   │   └── CurtainTool.js          # Dataset comparison
│   │   └── widgets/
│   │       ├── TreeView.js             # Fancytree wrapper
│   │       ├── MiniMap.js              # Overview map
│   │       └── Legend.js               # Color legend
│   ├── utils/
│   │   ├── CoordinateTransforms.js     # Geo/cartesian conversions
│   │   ├── MathUtils.js                # Math utilities
│   │   ├── GeometryUtils.js            # Geometry helpers
│   │   └── EventBus.js                 # Event system
│   └── config/
│       ├── endpoints.js                # API endpoint configurations
│       ├── defaults.js                 # Default settings
│       └── projections.js              # Map projection definitions
├── assets/
│   ├── data/                           # Sample datasets
│   ├── coastlines/                     # Coastline GeoJSON
│   └── textures/                       # Textures/gradients
├── libs/
│   ├── three.js-master/                # Three.js (unchanged)
│   ├── lil-gui.esm.min.js             # GUI library
│   ├── fancytree-master/               # Tree component
│   ├── grapick-master/                 # Gradient editor
│   └── lz4.min.js                      # LZ4 decompressor
├── dist/                               # Build output (Webpack/Rollup)
├── tests/                              # Unit tests (future)
├── docs/                               # Documentation
├── package.json                        # NPM dependencies
├── webpack.config.js                   # Webpack configuration
└── rollup.config.js                    # Rollup configuration (alternative)
```

---

## Key Design Decisions

### 1. **Unified Entry Point (`prism.html`)**
Single HTML file that loads the modular architecture:
```html
<!DOCTYPE html>
<html>
<head>
    <title>PRISM - Platform for Real-time Interactive Scientific Visualization</title>
    <link rel="stylesheet" href="dist/prism.css">
</head>
<body>
    <div id="app"></div>
    <script type="module" src="src/core/PrismApp.js"></script>
</body>
</html>
```

### 2. **Mode System (Bio/Geo)**
```javascript
// src/core/ModeManager.js
class ModeManager {
    constructor() {
        this.currentMode = 'bio'; // 'bio' or 'geo'
        this.modes = {
            bio: new BioMode(),
            geo: new GeoMode()
        };
    }

    switchMode(newMode) {
        this.modes[this.currentMode].deactivate();
        this.currentMode = newMode;
        this.modes[this.currentMode].activate();
    }

    // Map bio entities to geo coordinates if available
    mapBioToGeo(bioEntity) {
        if (bioEntity.geoReference) {
            this.modes.geo.addEntity(bioEntity.geoReference);
        }
    }
}
```

### 3. **Shader Organization**
Separate `.glsl` files for maintainability:
```javascript
// src/rendering/materials/VolumeMaterial.js
import volumePlanarVert from '../shaders/volumePlanar.vert.glsl';
import volumePlanarFrag from '../shaders/volumePlanar.frag.glsl';
import sdfClipping from '../shaders/sdfClipping.glsl';

export class VolumeMaterial extends THREE.ShaderMaterial {
    constructor() {
        super({
            vertexShader: volumePlanarVert,
            fragmentShader: sdfClipping + volumePlanarFrag,
            // ... uniforms
        });
    }
}
```

### 4. **Data Loader Architecture**
```javascript
// src/data/loaders/DataLoader.js (Base class)
export class DataLoader {
    async load(source) {
        throw new Error('Subclass must implement load()');
    }

    async parse(data) {
        throw new Error('Subclass must implement parse()');
    }
}

// src/data/loaders/NetCDFLoader.js
export class NetCDFLoader extends DataLoader {
    async load(url) {
        const response = await fetch(url);
        const arrayBuffer = await response.arrayBuffer();
        return this.parse(arrayBuffer);
    }

    async parse(arrayBuffer) {
        // NetCDF parsing logic
        return {
            dimensions: { ... },
            variables: { ... },
            attributes: { ... }
        };
    }
}
```

### 5. **Unified GUI System**
```javascript
// src/ui/GUI.js
import { FileMenu } from './menus/FileMenu.js';
import { ModeMenu } from './menus/ModeMenu.js';
// ...

export class PrismGUI {
    constructor(app) {
        this.app = app;
        this.gui = new GUI();

        this.fileMenu = new FileMenu(this.gui, app);
        this.modeMenu = new ModeMenu(this.gui, app);
        // ...

        this.setupMainMenu();
    }

    setupMainMenu() {
        const fileFolder = this.gui.addFolder('File');
        this.fileMenu.attach(fileFolder);

        const modeFolder = this.gui.addFolder('Mode');
        this.modeMenu.attach(modeFolder);
        // ...
    }
}
```

---

## Migration Strategy

### Phase 1: Foundation (Week 1-2)
1. ✅ Create directory structure
2. ✅ Extract shared utilities
   - CoordinateTransforms.js
   - MathUtils.js
   - EventBus.js
3. ✅ Create base classes
   - DataLoader.js
   - Renderer.js
   - BaseMode.js

### Phase 2: MGS2a Refactoring (Week 3-4)
1. ✅ Migrate MGS.2.js → src/data/models/BioModels.js
2. ✅ Migrate MGS.2.geometry.js → src/rendering/renderers/GeometryRenderer.js
3. ✅ Migrate MGS.2.GUI.js → src/ui/GUI.js + menus/
4. ✅ Test Bio mode in isolation

### Phase 3: Geo Modules (Week 5-6)
1. ✅ Extract from sample_10.html:
   - TileLoader.js
   - DEMRenderer.js
   - MiniMap.js
2. ✅ Extract from world_temp:
   - VolumeRenderer.js
   - Shaders (separate .glsl files)
   - LassoTool.js
3. ✅ Create GeoMode.js
4. ✅ Test Geo mode in isolation

### Phase 4: Integration (Week 7-8)
1. ✅ Implement ModeManager
2. ✅ Create unified prism.html
3. ✅ Test Bio ↔ Geo switching
4. ✅ Bio entity → Geo mapping
5. ✅ Unified data loading pipeline

### Phase 5: Data Sources (Week 9-10)
1. ✅ Implement loaders:
   - ERDDAPLoader.js
   - KEGGLoader.js
   - NCBILoader.js
   - NetCDFLoader.js
2. ✅ Test with real endpoints
3. ✅ Error handling & caching

### Phase 6: Build Pipeline (Week 11-12)
1. ✅ Setup Webpack/Rollup
2. ✅ Production builds
3. ✅ GitHub Pages deployment
4. ✅ Documentation
5. ✅ Testing

---

## Questions for Clarification

### 1. **Data Sources Priority**
Which data sources should be implemented first?
- [ ] ERDDAP (oceanographic data)
- [ ] KEGG (pathways - partially implemented)
- [ ] NCBI (genomic sequences)
- [ ] NetCDF files (local)
- [ ] CSV/raw files (local)

### 2. **Bio ↔ Geo Mapping**
For genomic entities with geo-references:
- How should we store geo-coordinates in bio models?
- Example: Should `Organism` have `geoLocation: {lat, lon}` property?
- What entities should be mappable? (Samples, Organisms, Metagenomes?)

### 3. **Deployment**
- GitHub repository URL?
- GitHub Pages domain preference?
- CDN requirements for large datasets?

### 4. **Feature Priority**
Which features are critical for first release?
- [ ] Basic Bio mode (genomic visualization)
- [ ] Basic Geo mode (volumetric + DEM)
- [ ] Mode switching
- [ ] Lasso selection tool
- [ ] Multi-dataset comparison
- [ ] ERDDAP streaming
- [ ] NetCDF import

### 5. **UI/UX**
- Should we keep the sidebar layout from sample_10?
- Or MGS2a's resizable panel?
- Unified design language preference?

### 6. **Performance**
- Expected dataset sizes?
- Target frame rate for volume rendering?
- Mobile device support required?

---

## Documentation Strategy

### AI Maintainability Focus
Each module will include:

1. **JSDoc comments** with AI-friendly descriptions
2. **Module header** explaining purpose and dependencies
3. **Type annotations** (JSDoc or TypeScript)
4. **Usage examples** in comments
5. **Architecture diagrams** in Markdown

Example:
```javascript
/**
 * @module VolumeRenderer
 * @description GPU-accelerated volumetric raycasting renderer for 3D scalar fields.
 *              Supports both planar and spherical projections with SDF-based clipping.
 *
 * @dependencies Three.js, VolumeMaterial, CoordinateTransforms
 * @see world_temp_v6_optimized.html (original implementation)
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Raycasting: Samples 3D texture along view rays
 *   - SDF Clipping: GPU polygon clipping using signed distance fields
 *   - Dual Projection: Planar (box) and spherical (shell) geometries
 *
 * @example
 * const renderer = new VolumeRenderer({
 *     data: volumeData,
 *     projection: 'planar',
 *     clippingEnabled: true
 * });
 * renderer.render(scene, camera);
 */
export class VolumeRenderer { ... }
```

---

## Next Steps

**I'm ready to begin the refactoring once you approve this architecture and answer the clarifying questions above.**

**Immediate actions available:**
1. Create the directory structure
2. Start extracting utilities (Phase 1)
3. Begin MGS2a migration (Phase 2)
4. Create detailed module specifications

**What would you like me to prioritize first?**
