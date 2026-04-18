# Operation DATA STREAMS S8 — Sea Level Datum + Spakman Strike Hotfix

**Effort: max. Two priorities, in order. Phase 0 is short — Phase 1 is the
session.**

---

## Context (carried from S7)

S7 shipped on `b8a2696ed`: streamed 4D timeline, A1/A2/A3 hotfixes,
spherical lat-flip fix C. Field-test on master surfaced two follow-ups:

1. **Spakman strike still happens after streaming NCOM.** S5 introduced
   per-dataset planar + spherical textures and S6 added `_viewportGeo`
   restore, but switching back from a streamed NCOM dataset to UU-P07
   "definitively" damages Spakman's auto-loaded volume. Symptom not yet
   localized — needs live diagnostic.
2. **NCOM Cyprus stream sits well below the coastline layer.** Coordinate
   alignment problem. Underlying root cause: world Y=0 is currently the
   arbitrary scene-origin centered on Spakman's volume, so every renderer
   has to do its own Y-shift arithmetic when adding a dataset. Each new
   import compounds the alignment-error surface.

Kaveh proposes anchoring world Y=0 to **true sea level (0 m altitude)** so
every dataset's Y position derives from physical altitude through one
shared helper. Spakman drops below Y=0 (mantle is all below ground), the
coastline rests at Y=0, GEBCO bathymetry/topo straddles Y=0, NCOM's
0–5 km slab hugs the surface, S-102/104 oscillate around Y=0.

---

## Phase 0 — Spakman strike hotfix (target: 15–30 min)

**Repro:** auto-load (UU-P07 visible at startup), open Remote Data Stream,
NCEI server, NCOM_Region2_3D_agg, water_temp, defaults (S7 midpoint date
+ Cyprus prefill), Stream Volume. Wait for completion. Switch active
dataset back to UU-P07 in the Outliner. Compare to baseline (fresh page
load) — describe what's broken (texture content / colour, mesh scale,
visibility, position, or shader artefact).

**Investigation order:**

1. Add temporary `console.log` in `_swapVolumeTexturesForDataset`
   (`prism-app.html` ~line 3585) printing:
   - `dataset.name`, `dataset.id`
   - `dataset.getPlanarVolumeTexture()` — null? same instance as before?
   - `APP.volumeRenderer.volumeTexture` before + after `setVolumeTexture`
   - `mesh.scale.toArray()`, `viewportManager.sourceRegion`, `_viewportGeo`
2. Stream NCOM → switch to UU-P07. Capture log output.
3. Likely suspects, in order of probability:
   - `_finalizeStream` reassigns `projectManager.volumeDatasetId = NCOM.id`
     so all `if (datasetId === projectManager.volumeDatasetId)` branches
     in prism-app.html (visibility handler, scene root lookup) misfire on
     UU-P07's behalf. Search hits at lines 604, 634, 2680, 3772, 3930.
   - `viewportManager.sourceRegion` retains NCOM's tiny-grid indices
     after switch back. `setViewportFromGeo` recomputes from `WORLD_SIZE`
     constants — those don't change per-dataset, but if NCOM streaming
     mutated `worldData` accidentally, the extracted subset is junk.
   - `recreateTexture()` rebuilds the planar texture from
     `viewportManager.worldData` via `extractViewportData()`. If it gets
     called in the switch-back flow, UU-P07's stored
     `_volumeTexture` reference is replaced by a new texture and the
     stale-reference rendering path may pick up junk.
   - My S7 LassoTool refresh in `_swapVolumeTexturesForDataset` runs on
     UU-P07 too — verify `meshScale` is the post-`updateMeshScale` UU-P07
     value, not still NCOM's slab.
4. Patch the localized cause. Strip diagnostic logs. Commit as a separate
   fix prefix `fix:` on master before starting Phase 1.

**Hard rule:** do NOT roll Phase 0 into the Phase 1 commit. The strike
fix is independently bisectable.

---

## Phase 1 — Operation Sea Level Datum (target: rest of session)

### Goal

World scene Y axis represents **altitude in metres**, scaled by one shared
constant. `Y = 0` is sea level. Positive Y = above sea level. Negative Y =
below. Every renderer that places a mesh in world space derives its
`mesh.position.y` from the dataset's physical altitude through a single
helper. No more per-renderer "centered on origin" hacks.

### Convention

```js
// Single source of truth, on APP / ViewportManager
APP.WORLD_Y_PER_METER = APP.VOLUME_SCALE.y / SCENE_DEPTH_METERS;
// Where SCENE_DEPTH_METERS is e.g. 6_000_000 (6000 km — a Mariana-Trench
// + atmosphere envelope) so values fit comfortably in the world-Y range.

function metersToWorldY(meters) {
    return meters * APP.WORLD_Y_PER_METER;
}
```

Pick `SCENE_DEPTH_METERS` so UU-P07 (mantle to 2820 km depth) still fits
within a recognisable world-Y range. Spakman's mesh.position.y =
`metersToWorldY(-1_407_500)` (centered on its mid-depth at -1407.5 km),
mesh.scale.y = `metersToWorldY(2_820_000) - metersToWorldY(0)`.

Dataset metadata convention (one-shot migration):
- `dataMetadata.bounds.depth = [topAltitude_m, bottomAltitude_m]` where
  altitude is signed: positive above sea level, negative below.
- UU-P07: `[-5_000, -2_815_000]` (currently `[-5, 2815]` km — sign is
  absent; flip + multiply).
- NCOM: `[0, -5_000]` (currently `[0, 5]` km).
- S-104: `[+H_max, +H_min]` water surface oscillation.
- S-102: `[-100_000, -1_000_000]` (sea-floor bathymetry, negative).

### Renderers to update

Each renderer currently positions its mesh by some ad-hoc rule. Replace
each with `mesh.position.y = metersToWorldY((topAlt + bottomAlt) / 2)`
and `mesh.scale.y = metersToWorldY(topAlt - bottomAlt)` (or local-Y
analogue after rotations).

| Renderer | File | Current Y | New Y |
|---|---|---|---|
| VolumeRenderer (planar mesh) | `src/rendering/renderers/VolumeRenderer.js` | scene origin centered | `metersToWorldY(midAlt)` |
| CoastlineRenderer | `src/rendering/renderers/CoastlineRenderer.js` | `0` (already!) | `metersToWorldY(0)` (no change) |
| CoastlineTileRenderer | `src/rendering/renderers/CoastlineTileRenderer.js` | check + align | `metersToWorldY(0)` |
| DEMTileRenderer | `src/rendering/renderers/DEMTileRenderer.js` | offset by hardcoded value | `metersToWorldY(0)` baseline + per-vertex elevation displacement |
| S111Renderer | arrow grid | hardcoded ~0.252 | `metersToWorldY(0)` |
| S102Renderer / `_s102Mesh` | hardcoded 0.253 | `metersToWorldY(meanDepth)` |
| S104Renderer / `_s104Layers` | hardcoded 0.254 | `metersToWorldY(0)` (sea level + per-vertex displacement) |
| TSRenderer | water column | hardcoded surface | `metersToWorldY(0)` top, `metersToWorldY(-deepest)` bottom |
| TrackingRenderer | bird positions | flat `0` | `metersToWorldY(0)` baseline |
| ClippingManager `_depthBounds` | uses `_activeDepthRange` (S7) | already per-dataset, just convert to metres |

### Cache busters

Bump every renderer touched + `ViewportManager` + `Dataset` (if metadata
shape changes) + `ClippingManager` + `prism-app.html` constants block.

### Tests

`npm test` baseline is 71 / 18 / 1 (multi-worker, identical to pre-S7).
Goal: 71 / 18 / 1 unchanged. The 18 pre-existing failures are flaky
control-folder-visibility races — out of scope for S8.

### Field-test exit criteria

1. Auto-load: Spakman volume shows below Y=0 grid plane; coastlines hug
   Y=0; both visible together correctly.
2. Stream NCOM Cyprus water_temp: thin slab sits at sea level; the
   coastline edge runs through the top of the slab.
3. Switch back to UU-P07: full mantle restored, no strike.
4. GEBCO Mediterranean: bathymetry hangs below Y=0, no offset.
5. S-104 from auto-load: water surface oscillates around Y=0 visibly.

### Out of scope for S8

- True simultaneous superposition of two volumes (S5 caveat, deferred).
- Per-frame spherical textures for 4D timeline (S7 deferred).
- Currents (water_u / water_v) → S-111-style arrows (Session 9).
- Binary-search probes for coarse-metadata datasets (Session 4 deferred).

---

## Memory references

Read on session start:
- `memory/project_data_streams.md` — full S1–S7 history
- `memory/architecture.md` — coordinate-system constants
- `memory/feedback_test_discipline.md` — multi-worker rules

Update at session end:
- `memory/project_data_streams.md` — append S8 section
- New `memory/architecture_y_axis.md` if the new convention earns a
  permanent reference card
