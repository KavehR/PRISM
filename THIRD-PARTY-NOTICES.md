# Third-party notices

Copyright ©2006-2026 International Commission for the Scientific Exploration of the Mediterranean Sea
(CIESM Monaco - Paris). Author: Kaveh Rassoulzadegan.

PRISM and its MetaCube plugin are released under the MIT License
([LICENSE](LICENSE)). They ship the libraries and fonts below; each keeps its own licence, whose text sits at the path
given.

| Component                                                                          | Version      | Licence                                     | Licence text                                                 |
| ---------------------------------------------------------------------------------- | ------------ | ------------------------------------------- | ------------------------------------------------------------ |
| [three.js](https://threejs.org/)                                                   | 0.176.0      | MIT                                         | `libs/three.js-master/LICENSE`                               |
| [jQuery](https://jquery.com/)                                                      | 3.6.0        | MIT                                         | `libs/jquery/LICENSE.txt`                                    |
| [jQuery UI](https://jqueryui.com/)                                                 | 1.12.1       | MIT                                         | `libs/jquery/jquery-ui-1.12.1.custom/LICENSE.txt`            |
| [Fancytree](https://github.com/mar10/fancytree)                                    | 2.38.4-0     | MIT                                         | `libs/fancytree-master/LICENSE.txt`                          |
| [Grapick](https://github.com/artf/grapick) (Artur Arseniev)                        | 0.1.13       | MIT                                         | none published: stated in its `package.json` and README      |
| [fflate](https://github.com/101arrowz/fflate)                                      | 0.8.3        | MIT                                         | `libs/fflate/LICENSE`                                        |
| [fzstd](https://github.com/101arrowz/fzstd)                                        | 0.1.1        | MIT                                         | `libs/fzstd/LICENSE`                                         |
| [geotiff.js](https://github.com/geotiffjs/geotiff.js)                              | 3.0.5        | MIT                                         | `libs/geotiff/LICENSE`                                       |
| [h5wasm](https://github.com/usnistgov/h5wasm)                                      | 0.10.3       | NIST public-service notice                  | `libs/h5wasm/LICENSE.txt`                                    |
| [h5wasm-plugins](https://www.npmjs.com/package/h5wasm-plugins)                     | 0.3.0        | Apache-2.0; The HDF Group's BSD-style terms | `libs/h5wasm/plugins/LICENSE`, `libs/h5wasm/plugins/COPYING` |
| [lz4-wasm](https://www.npmjs.com/package/lz4-wasm)                                 | 0.9.2        | MIT or Apache-2.0                           | `libs/lz4-wasm/LICENSE_MIT`, `libs/lz4-wasm/LICENSE_APACHE`  |
| [proj4js](https://github.com/proj4js/proj4js)                                      | 2.22.0       | MIT                                         | `libs/proj4/LICENSE.md`                                      |
| [SheetJS Community Edition](https://sheetjs.com/)                                  | 0.20.3       | Apache-2.0                                  | `libs/sheetjs/LICENSE`                                       |
| [Spector.js](https://github.com/BabylonJS/Spector.js)                              | 0.9.30       | MIT                                         | `libs/spectorjs/LICENSE.txt`                                 |
| [sql.js](https://github.com/sql-js/sql.js) (with SQLite, public domain)            | not recorded | MIT                                         | `libs/sql.js/LICENSE`                                        |
| [uuidv7](https://github.com/LiosK/uuidv7)                                          | 1.0.2        | Apache-2.0                                  | `libs/uuidv7-main/LICENSE`                                   |
| [JSZip](https://stuk.github.io/jszip/) (MetaCube)                                  | 3.10.1       | MIT or GPLv3, used under MIT                | header of `plugins/metacube/libs/jszip.min.js`               |
| [js-sha3](https://github.com/emn178/js-sha3) (MetaCube)                            | 0.9.3        | MIT                                         | header of `plugins/metacube/libs/sha3.min.js`                |
| [jquery-ui-contextmenu](https://github.com/mar10/jquery-ui-contextmenu) (MetaCube) | 1.18.1       | MIT                                         | `plugins/metacube/libs/ui-contextmenu/LICENSE.txt`           |
| [Play](https://fonts.google.com/specimen/Play) font (Jonas Hecksher)               | —            | SIL Open Font License 1.1                   | `fonts/OFL.txt`                                              |
| PRISM Symbols font (this project's; a few glyphs reuse Play's outlines)            | 1.000        | SIL Open Font License 1.1                   | `fonts/PRISM-Symbols-OFL.txt`                                |

h5wasm includes the HDF5 library (The HDF Group, BSD-style licence).

## Colour ramps

The Gradient Editor's "Color Ramp" drop-down offers QGIS's default ramps and cmocean's, their colours in
`src/utils/colorRampLibrary.js` (written by `tools/color_ramps.mjs` from QGIS's files). Each keeps its own licence:

| Ramps                                                                                                             | Year      | Licence                  | Licence text                                        |
| ----------------------------------------------------------------------------------------------------------------- | --------- | ------------------------ | --------------------------------------------------- |
| [ColorBrewer](https://colorbrewer2.org/): 27 (Cynthia Brewer, Mark Harrower, The Pennsylvania State University)   | 2002      | Apache-style licence 1.1 | `libs/color-ramps/LICENSE-ColorBrewer.txt`          |
| [Turbo](https://research.google/blog/turbo-an-improved-rainbow-colormap-for-visualization/) (Google LLC)          | 2019      | Apache-2.0               | `libs/color-ramps/LICENSE-Turbo.txt`                |
| [Cividis](https://github.com/pnnl/cmaputil) (Battelle Memorial Institute)                                         | 2017      | BSD-style                | `libs/color-ramps/LICENSE-Cividis.txt`              |
| [seaborn](https://seaborn.pydata.org/)'s Rocket and Mako (Michael L. Waskom)                                      | 2012-2023 | BSD-3-Clause             | `libs/color-ramps/LICENSE-seaborn.txt`              |
| [matplotlib](https://matplotlib.org/)'s Viridis, Magma, Inferno, Plasma (N. J. Smith, S. van der Walt, E. Firing) | 2015      | CC0 1.0                  | `libs/color-ramps/LICENSE-matplotlib-colormaps.txt` |
| [cmocean](https://matplotlib.org/cmocean/): 22 (Kristen M. Thyng)                                                 | 2016      | MIT                      | `libs/color-ramps/LICENSE-cmocean.txt`              |

This product includes color specifications and designs developed by Cynthia Brewer (http://colorbrewer.org/).

## README icons

The Claude and OpenAI icons in the README (`docs/images/claude.svg`, `docs/images/openai.svg`, the latter on a white
disc for GitHub's dark theme) come from [@lobehub/icons-static-svg](https://github.com/lobehub/lobe-icons) 1.107.0
(LobeHub, MIT), its licence text in `docs/images/LICENSE-lobe-icons.txt`. The Claude logo is a trademark of
Anthropic, the OpenAI logo of OpenAI.

The MIT License covers the software, not the data: see the README.
