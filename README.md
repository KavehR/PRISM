<p align="center">
  <img src="logo/prism_logo_640x640.png" width="140" alt="PRISM logo">
</p>

<h1 align="center">PRISM</h1>

<p align="center">
  <b>Platform for Real-Time Interactive Multidisciplinary Scientific Visualization</b><br>
  Ocean and Earth sciences, multidisciplinary data visualization
</p>

PRISM brings seafloor relief, ocean models, observations at sea and biological networks together on an interactive
map or globe, in 3-D and 4-D, from the Earth’s mantle to the microbe. It reads the formats and services scientists
already use, for analyses as well as simulations, and runs in a web browser with no third-party component to install.

PRISM is developed for the International Commission for the Scientific Exploration of the Mediterranean Sea (CIESM).

**Use it online: [prism.ciesm.org/app](https://prism.ciesm.org/app/)**

<p align="center">
  <a href="docs/images/hero-c6-tsunami-med.webp"><img src="docs/images/hero-c6-tsunami-med.webp" width="32%" alt="PRISM showing the World Tsunami Risk example over the Mediterranean and the Black Sea: fault lines, tsunami waves and coastal flood depth on the GEBCO 2026 relief"></a>
  <a href="docs/images/hero-c2-temperature.webp"><img src="docs/images/hero-c2-temperature.webp" width="32%" alt="PRISM showing the MEDSEA Temperature example: the sea's temperature as a volume east of Sardinia, cut open to show its depths, over the GEBCO 2026 seafloor and NASA's Blue Marble"></a>
  <a href="docs/images/hero-c1-earthquakes.webp"><img src="docs/images/hero-c1-earthquakes.webp" width="32%" alt="PRISM showing the Earthquakes vs UU-P07 example: earthquakes among the mantle's temperature anomalies under Italy and the central Mediterranean, seen from below the surface"></a>
</p>

- *World Tsunami Risk (Examples › C6).* Mediterranean and Black Sea. Coastal flooding modelled from 104 earthquake
  scenarios worldwide, recorded and potential. Their faults and tsunami waves.
- *MEDSEA Temperature (Examples › C2).* Copernicus Marine Mediterranean reanalysis, one day. Ray-marched 3-D volume,
  cut open to show its depths. Seafloor: rasterized polygons, displaced by bathymetric values.
- *Earthquakes vs UU-P07 (Examples › C1).* Italy and the central Mediterranean. USGS earthquakes: M5+ since 2000, M4+
  deeper than 70 km since 1970. UU-P07 mantle temperature anomalies, from P-wave tomography (Utrecht University).

## What PRISM does

One platform for data that usually live apart.

- **Standard data in.** ERDDAP, OPeNDAP, THREDDS, OGC WMS / WMTS, WFS, WCS and SOS, Copernicus Marine and REST APIs.
  NetCDF, GeoTIFF, Zarr, Shapefile, GeoPackage, GeoJSON, CSV and Excel files. GeoTIFF, Shapefile and GeoPackage files
  in other coordinate systems are reprojected to WGS 84 on import. Further file formats can be added quickly through
  the PRISM API.
- **From the planet to the finest detail.** Any resolution: the GEBCO 2026 grid for the whole Earth, with finer
  surveys merged in where available, down to 1 m. Out-of-core acceleration structures stream new detail seamlessly
  wherever the view goes, on a map or a globe, switched on the fly.
- **Space and time together.** Volumes, relief, tracks, currents, particles, stations and geohazard events share one
  view, one vertical scale synchronized across layers (or a layer’s own), and a timeline for playing time-series
  datasets.
- **Runs where a browser runs.** Drawn on consumer or workstation GPUs through the browser’s WebGL 2 drivers.
  Tablets, smartphones and VR headsets can also be targeted. Detail adapts to the GPU. Local files are read in the
  browser’s memory, and heavy data can be served from their own web servers to share results with colleagues.
- **Simple R&D and deployment.** Static files on any web server, every library included, no build step. The heavy
  data streams from remote data sources or prism.ciesm.org. PRISM was designed to be portable and lightweight, with an
  architecture made specifically friendly to AI coding agents (e.g. Anthropic’s Claude, OpenAI’s GPT or Alibaba’s
  open Qwen models).
- **Reproducible and extensible.** Project files keep the data sources, view, settings and undo history. The
  extension system adds data types and tools through a documented API covering PRISM’s core functions and plugin
  development.

## Examples

The International Commission for the Scientific Exploration of the Mediterranean Sea (CIESM) is devoted to the marine
sciences of the Mediterranean and Black Seas, through six scientific committees. Beyond these two seas, PRISM works
with the world’s scientific data standards, for general or specialized dataset analysis. Each example opens from
PRISM’s Examples menu with its data, view and settings.

- **Marine Geosciences (C1): multi-source bathymetry.** GEBCO 2026, EMODnet DTM 2024 and surveys from Ifremer, SHOM,
  Université de Nantes and Géoazur merged into one seafloor, down to 1 m. The committee also has geo-tectonic layers
  and USGS earthquakes set against the UU-P07 mantle model.
  [Open in PRISM](https://prism.ciesm.org/app/prism-app.html?example=bathymetry-mosaic)
- **Physics & Climate of the Ocean (C2): Mediterranean temperature, 1987–2026.** Temperature and salinity of the
  Mediterranean from the Copernicus Marine reanalysis, frame by frame on the timeline. Also IHO S-111 surface currents
  and the Tropical Signals stations.
  [Open in PRISM](https://prism.ciesm.org/app/prism-app.html?example=medsea-temperature)
- **Marine Biogeochemistry (C3): marine litter drift, 2025.** Floating plastic from 1,246 river outlets around the
  Mediterranean, drifting on the 2025 surface currents: where it strands along the coasts and where it lingers at sea.
  The committee also has the GEOTRACES GA04N section, from Lisbon to the Black Sea.
  [Open in PRISM](https://prism.ciesm.org/app/prism-app.html?example=marine-litter)
- **Marine Microbiology & Biotechnology (C4): MetaCube, metabolism in 3-D.** A PRISM plugin: metabolic networks from
  KEGG, Reactome and STRING compared across samples, and organisms from NCBI, OBIS and GBIF placed on the map where
  they were found. [Open MetaCube](https://prism.ciesm.org/app/plugins/metacube/)
- **Living Resources & Marine Ecosystems (C5): jellyfish drift and seabird tracks.** Drift simulations of the
  jellyfish *Pelagia noctiluca* over the currents that carried them, and the tracks of Yelkouan shearwaters (CIESM
  HMS). [Open in PRISM](https://prism.ciesm.org/app/prism-app.html?example=jellywatch-simulation)
- **Coastal Systems & Marine Policies (C6): World Tsunami Risk.** 104 earthquake scenarios, recorded and potential,
  modelled from the fault to the shore: flood depth along the world’s coasts and the people living in the flood zones.
  [Open in PRISM](https://prism.ciesm.org/app/prism-app.html?example=tsunami-world)

The examples use data from GEBCO, EMODnet, Ifremer, SHOM, Université de Nantes, Géoazur, NASA, the Copernicus Marine
Service, GEOTRACES, NOAA, USGS and Natural Earth, and from the scientists of CIESM’s programmes. In PRISM, each layer’s
Data Info names its source and references.

## Use PRISM

### Online

PRISM opens at [prism.ciesm.org/app](https://prism.ciesm.org/app/) with the coastlines and the GEBCO terrain. Every
example in the Examples menu streams its data from the same server. No account, nothing to install.

### On your computer, in one command

- **With Node.js** 18 or later: `npx ciesm-prism` serves PRISM at http://localhost:8080/ (`--open` opens it in the
  browser, `--port` sets another port). Installed once with `npm install -g ciesm-prism`, the command is
  `ciesm-prism`; `ciesm-prism copy <folder>` copies PRISM into a folder for any web server.
- **With Docker:** `docker run -p 8080:80 ghcr.io/kavehr/prism` runs PRISM in Apache with PHP, at
  http://localhost:8080/.

### Your own copy, in three steps

1. **Get the code:** `git clone https://github.com/KavehR/PRISM.git`, or Code › Download ZIP on this page.
2. **Serve the folder** with any web server: Apache, nginx, IIS or another. To try it on your own computer, run
   `node bin/prism.mjs` in the folder (Node.js 18 or later).
3. **Open `prism-app.html`** through that server (for example http://localhost:8080/prism-app.html). There is no
   build step and no package to install: every library the pages load ships in `libs/`.

### How a copy finds its data

- The heavy data (about 100 GB of terrain tiles, volumes, tracks and imagery) stays on prism.ciesm.org.
  `data/home.json` points your copy there, so the copy itself is about 80 MB.
- An install that keeps its own copy of the data reads it from its own disk instead.
- Local files opened with File › Import Data are read in the browser and never leave the computer.

### Optional server scripts

- `api/cors-proxy.php` reaches data servers that do not send cross-origin headers, for the hosts you list in
  `data/servers.json`.
- `api/publish-spinoff.php` publishes the spin-off pages made in the app.
- Both need PHP. Everything else works on a plain static server.
- The Docker image closes `api/publish-spinoff.php`: it would let anyone reaching the container write pages.

### Requirements

- **Browser:** a desktop browser with WebGL 2. PRISM is developed and tested in Chrome and checked in Firefox.
- **Graphics:** any WebGL 2 graphics card. The terrain lowers its detail when frames get slow; a dedicated GPU shows
  the finest relief.
- **Network:** tiles stream as the view moves; only what the view needs is fetched.
- **Hosting:** any web server for static files; PHP only for the two optional scripts.

## For developers

- The code is plain JavaScript modules on WebGL 2 and the Three.js library, loaded through one import map: no
  bundler, no build.
- `npm install` adds the test tools only: over 1,500 automated tests (Playwright), the browser tests in Chrome. They
  expect the folder served at `http://localhost/prism/`; `npm test` runs them all.
- `programs/hello-world/` builds a scene in four steps, and `plugins/hello-world/` is the smallest plugin. Plugins
  live in their own folders under `plugins/` and are listed in `data/plugins.json`.
- [`CLAUDE.md`](CLAUDE.md), the guide coding agents read first, describes the architecture and the project’s
  conventions.

Where things are:

- `prism-app.html`: the application’s page
- `src/app/`: start-up, the data viewport and the globe, camera, clipping, colour ramps
- `src/layers/`, `src/rendering/`: the layers and their renderers (volumes, terrain, coastlines, particles…)
- `src/types/`: the data types, one registration each, with their controls
- `src/data/`: loaders, decoders, importers and the remote protocols’ adapters
- `src/modules/`: domain modules (IHO S-100, seismology, tsunami, GEOTRACES, Tropical Signals, names)
- `src/project/`, `src/history/`: datasets, project files and the undo history
- `src/ui/`: panels, menus and controls
- `plugins/`: MetaCube and Hello world
- `programs/`: pages of their own (Bathymetric Flight, Hello world, the website’s globe, spin-offs)
- `tools/`: offline converters and data builders (Python and Node)
- `tests/`: the Playwright tests
- `libs/`: every library the pages load
- `data/`: settings, bundles and examples; the heavy data lives on the data home

## Versions

PRISM numbers its versions MAJOR.MINOR.BUILD. MAJOR.MINOR mark releases; BUILD counts the commits since the first, so
each number names one exact state of the code. The About box and every saved project record it.

## History

- April 2006: first real-time 3-D bathymetric map
- June 2012: back on the map, six years later
- February 2016: an application, four years later
- November 2018: scaling to the world
- June 2020: sharper basemaps
- April 2022: a new interface for six committees
- May 2023: volumes and genetics
- January 2024: 4-D volumes and MetaCube booleans
- December 2025: first interoperability and IHO S-100 tests
- January 2026: the current code base
- March 2026: IHO S-100 and spin-off pages
- April 2026: Remote Data Stream
- July – November 2026: MetaCube as a plugin
- October 2026: open formats and plugins
- November 2026: terrain and globe
- November 2026: version 1.0

## Credits

PRISM is developed by Kaveh Rassoulzadegan for the International Commission for the Scientific Exploration of the
Mediterranean Sea (CIESM), and dedicated to the memory of his father, Professor of Microbiology Fereidoun
Rassoulzadegan (1944–2026).

<img src="docs/images/claude.svg" width="16" height="16" alt="Claude logo"> Written with Claude Code, Anthropic’s
coding agent.

<img src="docs/images/openai.svg" width="16" height="16" alt="OpenAI logo"> OpenAI’s Codex and GPT models contributed
to some of the foundations and planning of the early versions.

Founded in 1910, the International Commission for the Scientific Exploration of the Mediterranean Sea coordinates
marine research across the Mediterranean and Black Seas through six committees: Marine Geosciences; Physics and Climate
of the Ocean; Marine Biogeochemistry; Marine Microbiology and Biotechnology; Living Resources and Marine Ecosystems;
Coastal Systems and Marine Policies.
[www.ciesm.org](https://www.ciesm.org)

The libraries and fonts PRISM ships keep their own licences ([THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)); the
datasets it shows keep their providers’ terms.

Copyright ©2006-2026 International Commission for the Scientific Exploration of the Mediterranean Sea
(CIESM Monaco - Paris). Author: Kaveh Rassoulzadegan.<br>
Released under the MIT License: see [LICENSE](LICENSE).
