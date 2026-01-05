# PRISM v1.0 - Implementation Plan

**Vision**: Open-source, research-grade platform for real-time multi-dimensional scientific data visualization
**License**: MIT (all components)
**Status**: Architecture & Planning Phase

---

## Critical Features for v1.0

### 1. **DEM Streaming** ✅ (from sample_10.html)
- [x] Tile-based progressive loading
- [x] LZ4 decompression
- [ ] Multi-source endpoint support (NOAA, EMODNET pattern)
- [ ] Real-time streaming toggle

### 2. **Volumetric 3D/4D Rendering** ✅ (from world_temp)
- [x] 3D scalar field visualization
- [x] Planar/spherical projection
- [x] SDF-based clipping
- [ ] **Time series animation (4D)**
- [ ] Multi-parameter support (temperature, salinity, etc.)

### 3. **Genomic Pathway-Reaction Relationships** ✅ (from MGS2a)
- [x] Hierarchical data models (Pathway → Reaction → Compound)
- [x] 3D network visualization
- [ ] KEGG/NCBI live query integration
- [ ] Compound geo-referencing (when available)

### 4. **Bio ↔ Geo Mapping**
- [ ] Optional geo-coordinates for any bio entity
- [ ] Live compound location lookup (e.g., "plastics" distribution)
- [ ] Automatic mapping when switching modes

---

## Refined Architecture Decisions

### UI Strategy: **Hybrid Resizable System**

```
┌─────────────────────────────────────────────────────┐
│  Top Menu Bar (lil-gui) - File | Mode | View | Help │
├─────────────────────────────────────────────────────┤
│                                                       │
│  ┌──────────────┐  ┌──────────────────────────────┐│
│  │              │  │                              ││
│  │  Resizable   │  │     Main 3D Canvas           ││
│  │  Sidebar     │  │     (Three.js)               ││
│  │  (lil-gui    │  │                              ││
│  │   folders)   │  │                              ││
│  │              │  │                              ││
│  │  - Datasets  │  │                              ││
│  │  - Layers    │  │                              ││
│  │  - Settings  │  │                              ││
│  │              │  │                              ││
│  └──────────────┘  └──────────────────────────────┘│
│                                                       │
│  Floating jQuery-UI Dialogs (when needed):          │
│  - Taxonomy Browser (Fancytree)                     │
│  - Scene Graph Outliner (Fancytree)                 │
│  - Dataset Manager (Fancytree)                      │
│  - Query Builder (custom)                           │
└─────────────────────────────────────────────────────┘
```

**Component Strategy:**
- **lil-gui**: Top menu bar + sidebar panels (always visible)
- **jQuery UI Dialogs**: Floating, dockable, resizable windows (on-demand)
- **Fancytree**: Inside dialogs for hierarchical data

---

## Data Source Architecture

### Unified Query Pattern (ERDDAP-style)
```javascript
// src/data/QueryBuilder.js
class QueryBuilder {
    constructor(endpoint) {
        this.endpoint = endpoint; // 'erddap', 'kegg', 'ncbi', 'local'
    }

    // Unified query interface
    buildQuery(params) {
        switch(this.endpoint) {
            case 'erddap':
                return this.buildERDDAPQuery(params);
            case 'kegg':
                return this.buildKEGGQuery(params);
            case 'ncbi':
                return this.buildNCBIQuery(params);
            default:
                throw new Error('Unknown endpoint');
        }
    }

    // ERDDAP pattern (NOAA, EMODNET)
    buildERDDAPQuery(params) {
        // Example: /erddap/griddap/dataset_id.extension?var[time][lat][lon]
        return `${params.baseUrl}/griddap/${params.dataset}.${params.format}?` +
               `${params.variable}[(${params.timeRange})][(${params.latRange})][(${params.lonRange})]`;
    }

    // KEGG pattern
    buildKEGGQuery(params) {
        // Example: /rest/find/compound/plastics
        return `${params.baseUrl}/find/${params.type}/${params.query}`;
    }

    // NCBI pattern
    buildNCBIQuery(params) {
        // Example: /entrez/eutils/esearch.fcgi?db=nucleotide&term=plastics
        return `${params.baseUrl}/esearch.fcgi?db=${params.database}&term=${params.term}`;
    }
}
```

### Geo-Reference Model
```javascript
// src/data/models/GeoReference.js
export class GeoReference {
    constructor(data = {}) {
        this.latitude = data.latitude || null;
        this.longitude = data.longitude || null;
        this.altitude = data.altitude || null;
        this.timestamp = data.timestamp || null;
        this.source = data.source || 'manual'; // 'kegg', 'ncbi', 'manual'
        this.metadata = data.metadata || {};
    }

    isValid() {
        return this.latitude !== null && this.longitude !== null;
    }
}

// Bio models with optional geo-reference
export class Compound {
    constructor(name) {
        this.name = name;
        this.geoReference = null; // GeoReference instance or null
        // ... other properties
    }

    setGeoReference(lat, lon, source = 'manual') {
        this.geoReference = new GeoReference({
            latitude: lat,
            longitude: lon,
            source: source
        });
    }

    hasGeoReference() {
        return this.geoReference && this.geoReference.isValid();
    }
}
```

---

## Time Series (4D) Animation System

### Time Dimension Handling
```javascript
// src/rendering/TimeSeriesController.js
export class TimeSeriesController {
    constructor(volumeData) {
        this.volumeData = volumeData; // {frames: [...], timeStamps: [...]}
        this.currentFrame = 0;
        this.playing = false;
        this.fps = 10;
        this.loop = true;
    }

    play() {
        this.playing = true;
        this.animate();
    }

    pause() {
        this.playing = false;
    }

    animate() {
        if (!this.playing) return;

        this.currentFrame = (this.currentFrame + 1) % this.volumeData.frames.length;

        // Update volume texture with current frame
        this.updateVolumeTexture(this.volumeData.frames[this.currentFrame]);

        // Trigger next frame
        setTimeout(() => this.animate(), 1000 / this.fps);
    }

    updateVolumeTexture(frameData) {
        // Update Three.js Data3DTexture with new frame
        // This triggers shader re-render with new time step
    }

    setFrame(frameIndex) {
        this.currentFrame = Math.max(0, Math.min(frameIndex, this.volumeData.frames.length - 1));
        this.updateVolumeTexture(this.volumeData.frames[this.currentFrame]);
    }
}
```

### GUI Integration
```javascript
// Add to lil-gui
const timeFolder = gui.addFolder('Time Series');
timeFolder.add(timeController, 'currentFrame', 0, maxFrames).step(1).name('Frame');
timeFolder.add(timeController, 'fps', 1, 60).name('FPS');
timeFolder.add(timeController, 'play').name('Play');
timeFolder.add(timeController, 'pause').name('Pause');
timeFolder.add(timeController, 'loop').name('Loop');
```

---

## Directory Structure (Finalized)

```
prism/
├── index.html                          # Main entry (unified app)
├── src/
│   ├── core/
│   │   ├── PrismApp.js                 # Main controller
│   │   ├── ModeManager.js              # Bio/Geo switching
│   │   └── SceneManager.js             # Three.js scene setup
│   ├── data/
│   │   ├── QueryBuilder.js             # Unified query interface
│   │   ├── loaders/
│   │   │   ├── DataLoader.js           # Base class
│   │   │   ├── ERDDAPLoader.js         # NOAA, EMODNET pattern
│   │   │   ├── KEGGLoader.js           # KEGG REST API
│   │   │   ├── NCBILoader.js           # NCBI E-utilities
│   │   │   ├── NetCDFLoader.js         # Local NetCDF files
│   │   │   ├── CSVLoader.js            # CSV/TSV/raw files
│   │   │   └── TileLoader.js           # Tile streaming (from sample_10)
│   │   ├── models/
│   │   │   ├── BioModels.js            # From MGS.2.js (Pathway, Reaction, Compound, etc.)
│   │   │   ├── GeoReference.js         # Geo-coordinate model
│   │   │   ├── VolumeData.js           # 3D/4D volumetric data
│   │   │   └── DEMData.js              # DEM elevation data
│   │   └── cache/
│   │       ├── DataCache.js            # Client-side caching
│   │       └── TileCache.js            # Tile cache management
│   ├── rendering/
│   │   ├── renderers/
│   │   │   ├── VolumeRenderer.js       # From world_temp (3D/4D volumes)
│   │   │   ├── DEMRenderer.js          # From sample_10 (DEM tiles)
│   │   │   ├── NetworkRenderer.js      # From MGS2a (pathway networks)
│   │   │   └── CoastlineRenderer.js    # Coastline overlays
│   │   ├── shaders/
│   │   │   ├── volume/
│   │   │   │   ├── planar.vert.glsl
│   │   │   │   ├── planar.frag.glsl
│   │   │   │   ├── spherical.vert.glsl
│   │   │   │   └── spherical.frag.glsl
│   │   │   ├── sdf/
│   │   │   │   └── clipping.glsl       # Shared SDF functions
│   │   │   ├── coastline.vert.glsl
│   │   │   └── coastline.frag.glsl
│   │   ├── materials/
│   │   │   ├── VolumeMaterial.js
│   │   │   └── DEMMaterial.js
│   │   └── controllers/
│   │       └── TimeSeriesController.js  # 4D animation
│   ├── ui/
│   │   ├── GUI.js                      # Main GUI controller
│   │   ├── menus/
│   │   │   ├── FileMenu.js             # File operations
│   │   │   ├── ModeMenu.js             # Bio/Geo switching
│   │   │   ├── ViewMenu.js             # Camera, projection
│   │   │   └── HelpMenu.js             # Documentation
│   │   ├── panels/
│   │   │   ├── DatasetsPanel.js        # Dataset management
│   │   │   ├── LayersPanel.js          # Layer controls
│   │   │   ├── TimeSeriesPanel.js      # 4D animation controls
│   │   │   └── SettingsPanel.js        # App settings
│   │   ├── dialogs/
│   │   │   ├── TaxonomyDialog.js       # Bio taxonomy (Fancytree)
│   │   │   ├── SceneGraphDialog.js     # Scene outliner (Fancytree)
│   │   │   ├── QueryDialog.js          # Query builder
│   │   │   └── DatasetDialog.js        # Dataset picker (Fancytree)
│   │   └── tools/
│   │       ├── LassoTool.js            # From world_temp
│   │       ├── CurtainTool.js          # From sample_10
│   │       └── MeasureTool.js          # Measurement tools
│   ├── utils/
│   │   ├── CoordinateTransforms.js     # Geo/cartesian conversions
│   │   ├── MathUtils.js                # Math utilities
│   │   ├── EventBus.js                 # Event system
│   │   └── Logger.js                   # Logging utility
│   └── config/
│       ├── endpoints.js                # API base URLs
│       ├── defaults.js                 # Default settings
│       └── projections.js              # Map projections
├── assets/
│   ├── data/                           # Sample datasets
│   │   ├── kegg_reactions.json         # Cached KEGG data
│   │   └── coastlines.json             # Coastline data
│   └── styles/
│       └── prism.css                   # Global styles
├── libs/                               # External libraries (unchanged)
├── dist/                               # Build output (future)
├── docs/                               # Documentation
├── .gitignore
├── package.json
└── README.md
```

---

## GitHub Repository Setup

### Recommended Structure
```
your-username/prism/
├── main branch (protected)
├── develop branch (active development)
├── feature/* branches (specific features)
└── .github/
    ├── workflows/
    │   └── deploy.yml (GitHub Actions - future)
    └── ISSUE_TEMPLATE/
```

### Privacy Strategy
1. **Private repository** initially (you control access)
2. **Collaborators**: Add AI maintainer bots if needed
3. **Future public release**: Transfer to public when ready
4. **License**: MIT (add LICENSE file immediately)

### GitHub Setup Steps (I'll guide you):
```bash
# Step 1: Initialize repo
cd C:\xampp\htdocs\prism
git init

# Step 2: Create .gitignore
# (I'll generate this for you)

# Step 3: Initial commit
git add .
git commit -m "Initial PRISM architecture - v1.0 foundation"

# Step 4: Create GitHub repo (via web interface)
# Repository name: prism
# Description: Platform for Real-time Interactive Scientific Multi-dimensional visualization
# Visibility: Private
# License: MIT

# Step 5: Connect and push
git remote add origin https://github.com/YOUR-USERNAME/prism.git
git branch -M main
git push -u origin main
```

---

## Implementation Phases (Revised)

### **Phase 0: Foundation Setup** (Week 1) ← **START HERE**
**Goal**: Create clean, organized codebase foundation

**Tasks**:
1. ✅ Create directory structure (`src/`, `assets/`, `docs/`)
2. ✅ Setup `.gitignore` (exclude `node_modules/`, `dist/`, temp files)
3. ✅ Extract utilities from existing files:
   - `CoordinateTransforms.js` (from world_temp)
   - `MathUtils.js` (shared math functions)
   - `EventBus.js` (event system)
4. ✅ Create base classes:
   - `DataLoader.js`
   - `BaseRenderer.js`
5. ✅ Initialize Git repository
6. ✅ Create `README.md` with project overview
7. ✅ Add MIT `LICENSE` file

**Deliverable**: Clean foundation ready for module extraction

---

### **Phase 1: Volume Renderer Extraction** (Week 2-3)
**Goal**: Extract volumetric rendering + 4D time series

**From**: `world_temp_v6_optimized.html` → modules

**Tasks**:
1. Extract shaders to `.glsl` files
   - `src/rendering/shaders/volume/*.glsl`
   - `src/rendering/shaders/sdf/clipping.glsl`
2. Create `VolumeRenderer.js` with raycasting logic
3. Create `VolumeMaterial.js` (shader material wrapper)
4. Create `TimeSeriesController.js` (4D animation)
5. Create `LassoTool.js` (selection system)
6. Create standalone test: `test-volume.html`

**Why first?** Volume rendering is most complex, good foundation for other renderers

---

### **Phase 2: DEM Renderer Extraction** (Week 4)
**Goal**: Extract tile-based DEM streaming

**From**: `sample_10.html` → modules

**Tasks**:
1. Create `TileLoader.js` (tile streaming + LZ4)
2. Create `DEMRenderer.js` (polygonal terrain)
3. Create `TileCache.js` (client-side cache)
4. Create `MiniMap.js` (overview map widget)
5. Create `CurtainTool.js` (dataset comparison)
6. Create standalone test: `test-dem.html`

---

### **Phase 3: Bio Network Renderer** (Week 5)
**Goal**: Extract genomic pathway visualization

**From**: `MGS.2.geometry.js` → modules

**Tasks**:
1. Migrate `BioModels.js` (from `MGS.2.js`)
2. Create `NetworkRenderer.js` (pathway graphs)
3. Add `GeoReference` to bio models
4. Create standalone test: `test-bio.html`

---

### **Phase 4: Unified GUI System** (Week 6-7)
**Goal**: Create modular, resizable UI

**From**: All three apps → unified system

**Tasks**:
1. Create `GUI.js` (main controller)
2. Create menu modules (`FileMenu.js`, `ModeMenu.js`, etc.)
3. Create panel modules (`DatasetsPanel.js`, etc.)
4. Create dialogs (`TaxonomyDialog.js`, etc.)
5. Implement resizable sidebar
6. Integrate jQuery UI dialogs

---

### **Phase 5: Mode System & Integration** (Week 8)
**Goal**: Bio ↔ Geo mode switching

**Tasks**:
1. Create `ModeManager.js`
2. Create `BioMode.js` (genomic visualization)
3. Create `GeoMode.js` (geospatial visualization)
4. Implement entity mapping (bio → geo coords)
5. Create `prism.html` (unified app)
6. Test mode switching

---

### **Phase 6: Data Loaders** (Week 9-10)
**Goal**: Implement live data sources

**Tasks**:
1. Create `QueryBuilder.js` (unified query interface)
2. Implement loaders:
   - `ERDDAPLoader.js` (NOAA, EMODNET pattern)
   - `KEGGLoader.js` (KEGG REST API)
   - `NCBILoader.js` (NCBI E-utilities)
   - `NetCDFLoader.js` (local files)
   - `CSVLoader.js` (raw data)
3. Test with real endpoints
4. Implement error handling & retry logic

---

### **Phase 7: Documentation & Polish** (Week 11-12)
**Goal**: Production-ready v1.0

**Tasks**:
1. Write comprehensive `README.md`
2. Create module documentation (JSDoc)
3. Create user guide (`docs/USER_GUIDE.md`)
4. Create developer guide (`docs/DEVELOPER_GUIDE.md`)
5. Performance testing & optimization
6. Cross-browser testing
7. Prepare for public release

---

## Next Immediate Steps

### **What I'll Do Now (if you approve):**

1. **Create `.gitignore`** - Exclude unnecessary files
2. **Create directory structure** - `src/`, `assets/`, `docs/`
3. **Extract utilities** - Start with coordinate transforms
4. **Create `README.md`** - Project overview
5. **Generate MIT `LICENSE`** - Standard MIT template

### **Then I'll Guide You:**

1. **Initialize Git repo** - Step-by-step commands
2. **Create GitHub repo** - Detailed instructions for private repo
3. **First commit & push** - Get code under version control

### **After That:**

1. **Start Phase 1** - Extract volume renderer from world_temp
2. **Create test HTML** - Verify each module works standalone
3. **Iterate** - Get your feedback, adjust as needed

---

## Questions?

**I'm ready to begin Phase 0 immediately.** Should I:

1. ✅ Start creating the directory structure?
2. ✅ Generate `.gitignore` and `LICENSE` files?
3. ✅ Begin extracting utilities from world_temp?

Or would you like me to:
- Clarify any part of this plan?
- Adjust the phase priorities?
- Add/remove specific features?

**Your call - I'm at your service! 🚀**
