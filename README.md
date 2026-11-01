# PRISM

**P**latform for **R**eal-time **I**nteractive **S**cientific **M**ulti-dimensional visualization

> Web-based 3D/4D rendering of scientific datasets for oceanographic and genomic research

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Status](https://img.shields.io/badge/Status-In%20Development-yellow)
![Version](https://img.shields.io/badge/Version-v1.0--alpha-orange)

---

## 🌊 Overview

PRISM is an open-source platform designed for researchers to visualize and analyze complex multi-dimensional scientific data in real-time within a web browser. The platform seamlessly integrates:

- **Geospatial Data** - DEM elevation, volumetric oceanographic data (temperature, salinity, etc.)
- **Genomic Data** - Pathway-reaction networks, metabolic processes, taxonomies
- **Time Series** - 4D animations of evolving datasets
- **Live Streaming** - Real-time data from ERDDAP, KEGG, NCBI endpoints

### Key Features

🗺️ **Dual Visualization Modes**
- **Geo Mode** - Geographic/volumetric data with planar and spherical projections
- **Bio Mode** - Genomic pathway networks and hierarchical biological data
- **Seamless Switching** - Automatically map bio entities to geo-coordinates when available

🚀 **High-Performance Rendering**
- GPU-accelerated volume raycasting
- Tile-based progressive loading
- SDF-based polygon clipping
- WebGL2-powered 3D graphics

📊 **Advanced Analysis Tools**
- Lasso selection for data carving
- Multi-dataset comparison (curtain views)
- Time series animation
- Interactive gradient editing

🌐 **Live Data Integration**
- ERDDAP endpoints (NOAA, EMODNET)
- KEGG pathway database
- NCBI genomic databases
- NetCDF, CSV, GeoJSON local files

---

## 🎯 Target Audience

- **Oceanographers** - Marine data visualization and analysis
- **Bioinformaticians** - Genomic pathway exploration
- **Geoscientists** - Volumetric geospatial data analysis
- **Multi-disciplinary Researchers** - Integrated bio-geo studies

PRISM is developed in collaboration with **CIESM** (Mediterranean Science Commission) scientific committees.

---

## 🛠️ Technology Stack

### Core
- **[Three.js](https://threejs.org/)** - 3D graphics engine
- **WebGL2** - GPU-accelerated rendering
- **ES6 Modules** - Modern JavaScript architecture

### UI Components
- **[lil-gui](https://lil-gui.georgealways.com/)** - Menu system
- **[jQuery UI](https://jqueryui.com/)** - Resizable dialogs
- **[Fancytree](https://github.com/mar10/fancytree)** - Hierarchical data browsers

### Data Processing
- **[LZ4](https://github.com/pierrec/node-lz4)** - Fast decompression
- **[JSZip](https://stuk.github.io/jszip/)** - Archive handling
- **Fetch API** - Modern data loading

### Build Tools (Future)
- **Webpack** or **Rollup** - Production bundling
- **WebAssembly** - Performance-critical operations

---

## 📦 Installation

### Prerequisites
- Modern web browser with WebGL2 support (Chrome, Firefox, Edge)
- Local web server (Node.js `http-server`, Python `http.server`, or XAMPP)

### Quick Start

```bash
# Clone the repository (once public)
git clone https://github.com/YOUR-USERNAME/prism.git
cd prism

# Install dependencies (future - when package.json is complete)
npm install

# Start development server
npx http-server -p 8080

# Open in browser
# http://localhost:8080
```

### Current Development Setup

```bash
# Navigate to project directory
cd C:\xampp\htdocs\prism

# Serve via XAMPP (already configured)
# Access: http://localhost/prism/

# Or use Node.js
npx http-server -p 8080
```

---

## 🗂️ Project Structure

```
prism/
├── src/                    # Source code (development)
│   ├── core/              # Application controllers
│   │   ├── PrismApp.js    # Main app controller
│   │   ├── ModeManager.js # Bio/Geo mode switching
│   │   └── SceneManager.js # Three.js scene setup
│   ├── data/              # Data loading & models
│   │   ├── loaders/       # ERDDAP, KEGG, NCBI, NetCDF, CSV
│   │   ├── models/        # Bio/Geo data models
│   │   ├── processors/    # LZ4, normalization
│   │   └── cache/         # Client-side caching
│   ├── rendering/         # 3D rendering
│   │   ├── renderers/     # Volume, DEM, Network renderers
│   │   ├── shaders/       # GLSL shaders
│   │   ├── materials/     # Three.js materials
│   │   └── controllers/   # Time series, camera
│   ├── ui/                # User interface
│   │   ├── menus/         # Top menu system
│   │   ├── panels/        # Sidebar panels
│   │   ├── dialogs/       # Floating dialogs
│   │   ├── tools/         # Lasso, curtain, measure
│   │   └── widgets/       # Minimap, legend, tree
│   ├── utils/             # Utilities
│   │   ├── CoordinateTransforms.js
│   │   └── EventBus.js
│   └── config/            # Configuration
│       ├── endpoints.js   # API URLs
│       ├── defaults.js    # Default settings
│       └── projections.js # Map projections
├── lib/                   # Third-party libraries
│   ├── three.js-master/   # Three.js
│   ├── lil-gui/           # GUI library
│   ├── fancytree-master/  # Tree component
│   └── grapick-master/    # Gradient editor
├── assets/                # Static resources
│   ├── data/              # Sample datasets
│   ├── styles/            # CSS
│   ├── textures/          # Textures
│   └── coastlines/        # GeoJSON coastlines
├── dist/                  # Production builds (future)
├── docs/                  # Documentation
├── tests/                 # Unit tests (future)
├── .gitignore
├── LICENSE                # MIT License
├── package.json           # NPM configuration
└── README.md              # This file
```

---

## 🚀 Features in Detail

### 1. Volumetric Rendering
- **3D Scalar Fields** - Temperature, salinity, seismic velocity
- **Dual Projections** - Planar (box) and spherical (shell) modes
- **GPU Raycasting** - Real-time volume sampling
- **SDF Clipping** - Resolution-independent polygon carving

### 2. DEM Visualization
- **Tile Streaming** - Progressive loading of elevation data
- **LZ4 Compression** - Efficient data transfer
- **Multi-Dataset** - Compare multiple DEMs side-by-side
- **Curtain Views** - Cross-sectional comparisons

### 3. Genomic Networks
- **Pathway Graphs** - KEGG pathway visualization
- **Hierarchical Data** - Organism → Metabolism → Pathway → Reaction
- **3D Layouts** - Force-directed network graphs
- **Interactive** - Click to explore relationships

### 4. Time Series (4D)
- **Animation Controls** - Play, pause, scrub timeline
- **Variable Speed** - Adjustable FPS
- **Loop Mode** - Continuous playback
- **Frame Export** - Save snapshots

### 5. Live Data Queries
- **ERDDAP** - Ocean data (NOAA, EMODNET)
- **KEGG** - Metabolic pathways
- **NCBI** - Genomic sequences
- **Flexible** - Extendable to other endpoints

---

## 📖 Documentation

### User Guides
- [Getting Started](docs/USER_GUIDE.md) *(coming soon)*
- [Bio Mode Tutorial](docs/BIO_MODE.md) *(coming soon)*
- [Geo Mode Tutorial](docs/GEO_MODE.md) *(coming soon)*

### Developer Guides
- [Architecture (handover notes)](docs/handover/02-architecture.md)
- [Contributing Guide](docs/CONTRIBUTING.md) *(coming soon)*
- [API Reference](docs/API.md) *(coming soon)*

### Scientific Background
- [Volumetric Raycasting](docs/VOLUMETRIC_RENDERING.md) *(coming soon)*
- [SDF Clipping Explained](docs/SDF_CLIPPING.md) *(coming soon)*
- [Data Sources](docs/DATA_SOURCES.md) *(coming soon)*

---

## 🧪 Current Status

**Phase 0: Foundation** ✅ (In Progress)
- [x] Project structure created
- [x] `.gitignore`, `LICENSE`, `README.md`
- [ ] Base utilities (CoordinateTransforms, EventBus)
- [ ] Base classes (DataLoader, BaseRenderer)
- [ ] Git repository initialized

**Phase 1: Volume Renderer** 🔄 (Next)
- [ ] Extract shaders from world_temp
- [ ] VolumeRenderer.js
- [ ] Standalone test

*(This checklist dates from January 2026 and is out of date; a README rewrite is pending for v1.0.)*

---

## 🤝 Contributing

PRISM is developed for the research community. Contributions are welcome!

### How to Contribute
1. Fork the repository *(once public)*
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

### Code Style
- ES6 modules
- JSDoc comments
- Descriptive variable names
- Single responsibility functions
- DRY principle

### Areas Needing Help
- 🐛 Bug fixes
- 📊 New data loaders (other endpoints)
- 🎨 UI/UX improvements
- 📝 Documentation
- 🧪 Testing
- 🚀 Performance optimization

---

## 📄 License

Copyright (c) 2006-2026 Mediterranean Science Commission (CIESM). Author: Kaveh Rassoulzadegan.

PRISM and its MetaCube plugin (`plugins/metacube/`) are released under the **MIT License**: see [LICENSE](LICENSE).

The libraries and fonts they ship keep their own licences (MIT, Apache-2.0 and other permissive licences): see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The MIT License covers the software, not the data: the datasets PRISM shows or ships (GEBCO, Copernicus Marine, KEGG, the researchers' own data, …) keep their providers' terms.

---

## 🙏 Acknowledgments

- **CIESM** - Mediterranean Science Commission
- **Three.js** - Amazing 3D graphics library
- **Open Data Community** - NOAA, EMODNET, KEGG, NCBI
- **Research Community** - For feedback and validation

---

## 📧 Contact

- **Project Lead**: *(Your contact info)*
- **Issues**: [GitHub Issues](https://github.com/YOUR-USERNAME/prism/issues) *(once public)*
- **Discussions**: [GitHub Discussions](https://github.com/YOUR-USERNAME/prism/discussions) *(once public)*

---

## 🌟 Star this project!

If PRISM helps your research, please consider starring the repository to help others discover it.

---

**Built with ❤️ for the scientific community**
