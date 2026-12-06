# Contributing to PRISM

PRISM is plain JavaScript modules on WebGL 2 and Three.js, served as static files: no bundler, no build step. This
page takes you from a fresh clone to your first change.

## Run it

```sh
git clone https://github.com/KavehR/PRISM.git
cd PRISM
node bin/prism.mjs     # Node.js 18 or later: PRISM at http://localhost:8080/
```

- Any web server works as well: Apache (XAMPP on Windows), nginx, IIS. PHP is needed only for the two optional
  scripts in `api/`.
- The heavy data (terrain tiles, volumes, tracks) streams from prism.ciesm.org (`data/home.json`): keep an internet
  connection.
- No build: edit a file in `src/` and reload the page. The server tells the browser to check every page and module
  again.
- `node tools/version.mjs --install` writes the git hooks that keep `src/version.json` current, the version the About
  box shows.

## How the code is organized

A page calls `PRISM.boot(manifest, page)` (`src/app/Prism.js`) with what to show: bundles of datasets
(`data/bundles/`), its own entries, the view. The project (`src/project/`) holds the datasets. Each dataset has a type,
one `typeRegistry.register({ id, label, projections, controls, createLayer, save, restore, … })` (`src/types/`; the
domain modules in `src/modules/` register theirs), which names its controls, how it is saved and restored, and the
layer that draws it. Every layer (`src/layers/`) has the same eight methods, `setVisible`, `setProjection`,
`setViewport`, `setExaggeration`, `setOpacity`, `setRenderOrder`, `getBounds` and `dispose`, and the host drives them
all alike with the data viewport, the projection and the exaggeration. Renderers and shaders are in `src/rendering/`;
loaders, decoders and the remote protocols' adapters in `src/data/`; the interface in `src/ui/`.

- The smallest complete examples: `programs/hello-world/main.js`, a page in four steps, and
  `plugins/hello-world/index.js`, a plugin with its own type and menu.
- [`CLAUDE.md`](CLAUDE.md) is the full map of the architecture, its rules and its decisions. It is written for coding
  agents, which read it first; point yours to it.

## Test

```sh
npm install                        # the test tools only: Playwright, ESLint, Prettier
npx playwright install chromium
npm test
```

- The tests open the real pages in headless Chrome and expect the folder served at `http://localhost/prism/` (Apache;
  XAMPP on Windows).
- `npm test` runs them all, over 1,500; `npm run test:fast` leaves out the heaviest files. By area:
  `npm run test:smoke`, `test:controls`, `test:panels`, `test:camera`, `test:projection`, `test:import`; the unit
  tests: `npx playwright test tests/unit`.
- A new test is a file `tests/<area>/<name>.spec.mjs` importing the shared fixture
  (`tests/fixtures/prism-app.fixture.mjs`): its `prismPage` opens PRISM, waits for its data and collects the console's
  errors.
- The tests run in Chrome; Firefox is checked by eye.

## House rules

- Modules as written are modules as run: no bundler, no build, no transpiler.
- Every library the pages load is in `libs/` and named in the one import map: edit `src/app/importMap.json`, then
  `node tools/import-map.mjs` writes it into the pages. New libraries are MIT-licensed.
- Heavy data stays out of git: a test rejects any tracked file over 5 MB.
- Nothing is drawn, labelled or hovered outside the data viewport.
- Heights go through the one vertical scale (`metersToWorldY` times the exaggeration), the same for every layer.
- Three.js is used through its public API, with PRISM's own materials and shaders; its files are never modified.
- Code style: single quotes, 4-space indent, 120 columns, JSDoc comments; `npm run lint` (ESLint) and `npm run format`
  (Prettier) for `src/`. Each source file's header ends with `@license MIT`.
- Keyboard shortcuts never use F-keys or Ctrl+H: browsers keep those.
- Commit messages say what changed and why, in technical terms.

## Propose a change

Report a problem or propose a change in this repository's issues. PRISM is released under the MIT License: see
[LICENSE](LICENSE).
