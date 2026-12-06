# MetaCube — Model, Identity and Representation Contract

**Document version:** 1.4 — 2026-10-26
**Intended canonical location:** `docs/metacube-model-contract.md`
**Status:** recorded design intent; implementation conformance not established.
**Product and scientific authority:** Kaveh.
**History:** 2026-09-11 — Canonical language normalized to English; semantics unchanged. 2026-10-26 — §8: MetaCube in PRISM project files decided; then Geo markers and the sample's organism; then MetaCube > Create > Organism and the records of OBIS and GBIF.
**Repository language convention:** Newly authored canonical technical documentation, architecture/contracts, agent instructions, new code comments, commit messages, and new public/internal API names use English. This convention does NOT authorize opportunistic renaming of existing APIs, symbols, UI strings, scientific source material, datasets, or historical files. Scientific source material, proper names, external labels, and user-facing content may retain their original language where appropriate.

> MetaCube owns identity. Three.js owns its rendering objects. The Outliner owns its view nodes. Adapters and registries establish their correspondences.

## 1. Scope and authority

This document records the decisions from the discussions of September 8–9, 2026. It distinguishes **target intent**, **dated observations on the code**, and **decisions still open**. The terms "must" and "must not" define the target; they do not claim the code already complies.

It is neither a complete specification of the MGS/MGP schemas, nor a finalized API, nor an authorization to refactor or commit. A bounded task remains bounded: discovering a violation does not authorize fixing it without agreement. If it conflicts with the authorized task, surface the conflict before expanding scope.

The current code is the reference for existing behavior, **not automatically for architectural intent**. Historical observations never replace reading the latest sources.

## 2. Product intent: an entity addressable from all its views

Kaveh wants to reach the same entity as naturally from the 3D scene as from the Outliner, in the spirit of Maya's Outliner and his Virtools/CKEntity experience. These references express a navigation experience, not an obligation to reproduce their internal architecture.

The objective is a **unified logical identity**, not a JavaScript instance shared across all libraries:

```text
                    Persistent MetaCube Entity
                               |
                    Contextual Occurrence(s)
                               |
               +---------------+---------------+
               |                               |
        View Adapter                    Rendering Adapter
        Outliner Node(s)                3D Object(s) / Instance(s)
```

A view may represent the entity directly or an occurrence. FancyTree and Three.js are sibling projections: geometry must not depend on the presence of a UI node to define scientific data.

Do not impose a hybrid object inheriting from multiple libraries, nor an individual `Object3D` per reaction to artificially achieve 1:1 mapping. Instancing and existing functionality must be preserved.

Design facets include Metagenome/Sample, Organism/Taxon, Metabolism/Metabolic Group, Pathway, Reaction, Enzyme, Gene, and related concepts, linked by typed relations and admitting doublet/triplet/higher-order projections. This is a design intent; no class or schema migration is authorized by this declaration alone.

## 3. Identity contract

**Uniqueness and stability are two different properties.** A key that is new and unique on each reconstruction does not preserve the identity of what it represents.

| Level | Meaning | Target rule |
|---|---|---|
| MetaCube identity | Logical entity of the application | Stable for the same entity; preserved across save and reload. |
| External scientific reference | Identifier in an external source, e.g. KEGG and its R-ID | Distinct from display name and internal identity; source and provenance explicit. |
| Occurrence identity | Contextualized presence of an entity, notably in a sample/pathway | Distinguishes occurrences; does not depend on sort order or GPU index. |
| View key | Node representing an entity or an occurrence | Derived from the target and, if needed, the view context; does not create a new domain entity. |
| Rendering identifier | Three.js object or slot in an instance batch | Runtime reference; its preservation is not a condition of domain persistence. |

A reconstruction of geometry, the tree, or the interface does not create new domain identities. Deserializing the same entity must preserve its ID. Deliberate creation of a copy and re-import of an asset require a distinct policy, still to be decided.

In MetaCube, **do not reassign Three.js `uuid`s to synchronize views**, nor use them as persistent domain identity. Leave them under the responsibility of the renderer. This rule does not prohibit their presence in diagnostics or existing technical representations; it does not authorize removing fields from legacy files.

The names `id`, `entityId`, or `occurrenceId` are concepts here, not new mandatory properties to add everywhere. Likewise, `key = id` may suffice for a simple projection, but is not a universal solution for multiple occurrences.

## 4. Entity, occurrence, and bidirectional navigation

A reaction may be represented in multiple pathways and samples. Its common scientific identity must not erase its contexts, evidence, or occurrences.

The intended experience must allow resolving, in both directions:

```text
MetaCube identity  -> entity / occurrence -> view node(s) and 3D representation(s)
3D selection       -> runtime binding     -> occurrence / entity -> view node(s)
Tree selection     -> logical target      -> 3D representation(s)
```

The scope "entire entity" and the scope "specific occurrence" must be distinguished. This does not yet decide the gestures for selection, hiding, or deletion, and does not change their current behaviors.

For instancing, the binding must account for **the rendering object and the instance index in its current state**, then resolve to the logical identity. An index alone is not a persistent identity. Bindings must be reconstructed or invalidated when batches are recreated, reordered, or destroyed, without leaving stale references.

An entity may have zero, one, or multiple representations. Removing or reconstructing a representation does not mean removing the entity.

Registries/adapters must ensure these correspondences, without becoming a second divergent copy of the model. Examine existing mechanisms first, notably `mc-entity-registry.js`, `mc-interaction.js`, and the PRISM/Outliner integrations. **This document does not certify their current capabilities and does not mandate a new competing registry.**

**Accordion** is a semantic behavior spanning representations: expanding the relevant relational neighborhood of the selection. Animation and motion are specific to each representation. In the current Pathway→Reaction/Venn usage, only pathways relevant to the selected reactions must gain emphasis/opacity; unrelated pathways remain attenuated.

## 5. Domain model, MGS and MGP

### Separation of concerns

The domain model defines the scientific data, their relations, and their identities. The view adapter produces the properties required by FancyTree or the Outliner. The renderer owns its objects, matrices, buffers, and resources.

Presentation fields such as `folder`, `expanded`, or a tree-specific key must not dictate the target scientific schema. Their current presence does not, however, justify immediate removal. Interface state may be stored separately in the project document.

### RawData panel integration (approved decision, 2026-09-11)

MetaCube must use PRISM's existing `src/ui/panels/RawDataPanel.js` as its Raw Data Panel. MetaCube must not fork, clone, copy, or independently reimplement that panel. A thin MetaCube data adapter/provider is permitted when required. Shared table/filter/sort/export functionality should remain owned by PRISM. Scientific table granularity and scope choices that are not already dictated by the existing PRISM panel contract remain explicit decisions and must not be chosen silently.

This records architectural intent; it does not itself constitute the RawData implementation.

### Two file roles, not yet two definitive schemas

| Format | Established intent | Role analogy |
|---|---|---|
| `.mgs` — MetaGenomic Sample | A portable scientific sample: identity, data, and useful metadata/provenance. | Individually importable asset. |
| `.mgp` — MetaGenomic Project | MetaCube working document: contained or referenced samples, organization, and agreed project/visualization state. | Scene document or workspace, in the spirit of `.ma` / `.mb`. |

These analogies specify neither encoding nor container format. They do not settle the domain distinction between `Metagenome` and `Sample`, nor embedding versus referencing of assets.

An MGS must not be a dump of the FancyTree tree or rendering objects. An MGP may preserve selection, filters, and settings via logical references, without making their restoration depend on former runtime objects.

### Serialization and loading

The target is an explicit, versioned schema per format, with deliberate legacy compatibility. Local file and URL must feed the same interpretation pipeline; save branches must produce the same schema, regardless of browser.

Deserialization must preserve IDs, relations, and useful data. **Rehydrated classes or validated data objects remain an open choice**: do not impose recursive class reconstruction if no contract requires it, but do not claim to restore prototypes when that is not done.

Flattening a wrapper, modifying a tree depth, or changing an entity's ID requires an explicit migration and round-trip tests. Originals, scientific fields, and uninterpreted metadata must not be silently lost.

## 6. Spatial contract

Distinguish canonical coordinates, derived layout, automatic normalization, user settings, scene transforms, and camera projection. Each producer/consumer must specify its input and output coordinate frame, its origin, and its scale.

A compound factor is permitted if its meaning is explicit and applied exactly once. The pitfall to avoid is treating an **automatic layout normalization** as a simple user setting interchangeable between layouts.

Reactions, their lines, pathway planes, labels, highlights, volumes, and picking operations must use compatible conversions. Multiple views or derived caches are possible, but the ownership of each transformation's computation must be explicit.

For the current Venn: preserve canonical coordinates; compute derived positions from the full distribution of selected samples; do not recenter or recompact when only the filter changes. Occurrences of a reaction share X/Z while retaining their pathway Y. Non-empty degree bands remain disjoint and the cumulative `>=k` containers share a consistent center.

The Venn must integrate into the MetaCube space, not form an independent island.

**Approved decision (2026-09-09, Kaveh) — Venn sizing and pathway planes:**
The Venn spectrum is centered on the existing grid and inscribed within its visual footprint, with a common X/Z pitch in the normalized metric (pre-user). Pathway planes are kept at their Y levels, with an X/Z footprint derived from the reactions of the full selected spectrum; their size does not recompact when only the filter changes. The cumulative `>=k` containers are concentric, derived from Chebyshev band radii, not from the asymmetric extrema of occupied cells. Exiting the Venn restores the canonical representation. **Implementation accepted for the browser/visual scope tested on 2026-09-10; this is not exhaustive certification. See §9.**

### Multiple representations

MetaCube intentionally supports multiple scientific representations on the same entities and relations. A future selector (dropdown or equivalent) may browse them; this is a product intent, not a UI implementation order.

**Current cumulative representation (Venn sharing-degree)** — The nested cumulative `>=k` representation is retained. Its Matryoshka/nested structure is scientifically meaningful and not a defect.

**Representation — membership signature ("Venn flower")** — Spatialize the identity of sample memberships and intersections (exact signatures), not just the degree. Exact inclusion/exclusion is a hard semantic constraint; symmetry, compactness, and metabolic proximity are secondary preferences. Do not rewrite the membership. *(Implemented 2026-11-02, decision below.)*

**Approved decision (2026-11-02, Kaveh) — the Venn flower, beside the nested one:** *Venn / Multi-sample* gains a *Layout*: *Flower*, chosen when the Venn turns on (older files open with it), or *Nested*, the cumulative `>=k` representation above, its boxes now rounded and grown by what their rounding would cut off a corner reaction. Sorting stays (it orders the reactions within a group). The layout is kept in the `.mgp` (`ui.venn.layout`).

**Approved decision (2026-11-02, Kaveh, after seeing a first "rings" flower) — the flower is a classic Venn:** each sample a petal, a rounded box, the petals turned round the core and crossing there (for 5 samples the classic 5-set Venn: every combination of samples has its own overlap); each reaction in the overlap of exactly its samples' petals; the petals sized so each overlap holds its reactions. 2 to 5 samples; more, the first design (a ring per number of samples sharing, a disc per exact signature, the core in the middle). A petal is coloured by its sample, picked beside the sample's switch and kept in the `.mgp` (`ui.venn.petalColors`, by sample); *Levels* (by level) serves the nested boxes and the rings. The Venn starts on every reaction (*Mode*: shared by at least 1). Visual acceptance: Kaveh's, pending.

**Approved decision (2026-11-02, Kaveh, asked whether each region is one combination of samples) — one region per combination:** every combination of samples is one region, one piece, as in a textbook Venn (the first petal shapes, chosen for compactness, split 11 to 16 of the 31 combinations into pieces, many of them hairline slivers); the petals stay rounded boxes; each group is one round cluster in its region; the cubes keep a spacing of at least 1.2, the flower reaching past the grid when the data need it.

*Documentation — Venn flower (`MGS.2.GUI.js`, `_petalOffsets`; beyond 5 samples `_flowerOffsets`):*
- *Entities:* the reactions of the selected samples (one per R-number, from their full membership); a petal per sample.
- *X/Z:* membership, exactly: a reaction lies inside the petals of the samples holding it and outside the others (a margin of 0.35 cell from every petal edge); each combination's region is one piece, and a group one round cluster in it, grown from the cell nearest the region's middle; no other meaning (regions have fixed shapes, not sizes proportional to their groups). *Y:* the pathway, as in the nested layout (occurrences share X/Z, keep their pathway Y).
- *Shapes:* a petal is a superellipse, |u|^4 + |v/b|^4 ≤ 1 (a rounded box), from templates found by rasterising them, every combination's region present and in one piece (4-neighbour pieces; specks under 0.01% aside): 2 and 3 samples turned symmetric, 4 two pairs mirrored about the middle and turned ±45° (no symmetric 4-set Venn exists), 5 five candidates turned around the core (half-width 0.55 to 0.6 of the length, offset 0.2 to 0.25, turned 24° to 42°), the one giving the data's regions their room in the smallest flower taken. A cell per reaction, the cubes at least 1.2 apart: the flower is inscribed in the grid's footprint when that suffices, else it reaches past it (Legionella and Prochlorococcus: 0.98 and 0.95 of the grid's width, pitch 1.2).
- *Colours:* the reactions keep theirs; a petal's colour is its sample's; overlaps brighten where petals cross.
- *Area/volume:* none beyond membership (a petal's size follows what its overlaps must hold).
- *Duplication and aggregation:* a reaction is one place shared by its occurrences; none aggregated, none left out; a filter (mode, k, combination, display) moves nothing.
- *Interaction:* as in the nested layout (hover, selection, accordion, Outliner).
- *Limitations:* some regions are thin (their groups in narrow clusters); the core dominates when the samples share most reactions (Legionella: 897 of 935); beyond 5 samples the rings (no petals); the pathway planes, fitted to their reactions, span the flower.

**Axis meaning per representation** — Axis meaning is specific to each representation, not fixed globally. The historical MetaDAG and the current cumulative Venn may retain Y=pathway. Future representations may reassign Y when documented. No implementation change follows from this declaration alone.

**Documentation contract per representation** — Any representation must document at minimum: projected dimensions/entities; meaning of X/Y/Z; whether distance is semantic or not; meaning of colors; meaning of area/volume or explicit absence thereof; entity-vs-occurrence duplication; aggregation policy; interaction semantics; limitations and approximations.

## 7. Observed legacy — not a model to reproduce

Observations limited to the sources attached on **2026-09-09**, identified in the appendix. This table is neither an exhaustive audit nor an attribution of responsibility to an author.

| Observation | Reference in the snapshot | Consequence for future work |
|---|---|---|
| `id`, `key`, `name`, `title`, and view attributes vary across classes; loaders fill in certain fields. | `MGS.2.js`, constructors; `MGS.2.GUI.js`, `_loadLegionellaVenn()`, lines 3089–3109. | Define the contract before standardizing properties. |
| Data reading relies notably on `child.children[0].data`. | `MGS.2.geometry.js`, `_autoLayoutCube()` and `updatePathways()`. | Do not elevate this implicit depth into a target domain API. |
| MGP save flattens some wrappers; MGS save branches serialize different shapes. | `MGS.2.GUI.js`, `buildProjectPayload()`, lines 491–506; handler `saveMGSFileButton`, lines 611–678. | Test the actually produced formats before any migration. |
| `fromJSON()` methods copy properties without reconstructing descendants as class instances. | `MGS.2.js`, lines 92–100 and 135–141. | Explicitly choose the deserialization contract. |
| `updatePathways()` and `buildGroup()` write pathway transforms. | `MGS.2.geometry.js`, these two functions. | Identify a computation owner and preserve existing consumers. |
| The Venn is raw-centered on `(50,50)` while the canonical normalization depends on the number of Z rows. | `MGS.2.GUI.js`, `_applyVennLayout()`; `MGS.2.geometry.js`, `_autoLayoutCube()` and `updateReactionsScale()`. | Fix the coordinate-frame alignment, not the scientific model. |

## 8. Open decisions

To be decided with Kaveh before the corresponding migrations:

- **Metagenome / Sample:** two persistent concepts with a real domain relationship, or a historical wrapper to simplify? Neither merge nor 1:N hierarchy imposed here.
- **Identities and occurrences:** scope of IDs, representation of external references, construction of occurrence keys, collisions, and behavior on re-import or duplication.
- **Persistence:** precise schemas, classes versus data objects, embedded or referenced assets, preserved visualization state, and migration strategy. *(MetaCube in PRISM project files is decided below.)*
- **Views and space:** exact scope of entity/occurrence selection, organization of existing adapters. *(The role and dimensions of pathway planes in the Venn is decided above in §6.)*
- **Metabolic grouping/category:** a promising cross-cutting facet. Possible future uses: organize reactions of the historical MetaDAG; structure within cumulative degree bands; structure within valid regions of the flower. The exact classification level, multi-group policy, and provenance remain open.
- **Highlight Context:** remains an open redesign topic. The current hazy/cluttered appearance is not the target look-and-feel. Prioritize semantic hierarchy and simplification before adding effects. This contract alone does not authorize implementing or disabling Highlight Context.

Do not turn a hypothesis proposed by an agent into an established product decision.

**Approved decisions (2026-10-26, Kaveh) — MetaCube in PRISM project files (.prism):**
A `.prism` keeps MetaCube's two PRISM rows as saved-project entries. The project row embeds the `.mgp` that MetaCube's own writer produces (*Project > Save project as…*: one writer for both files). That `.mgp` holds the project, the selection and the settings: Rendering, Layout, Sort, Boolean operations and, since this decision, Venn / Multi-sample (`ui.venn`: on/off, samples, mode, k, combination, display, and since 2026-11-02 (Kaveh) the colours picked for its levels' boxes, `colors` by N − k, null for a default, its `layout`, `flower` or `nested`, and its petals' colours picked, `petalColors` by sample; older files have none and open with Venn off, their levels in the default colours, the flower chosen). The entry also keeps each control value of the row (PRISM's rule), replayed after the `.mgp`. The network row keeps only where it comes from (KEGG map id, Reactome pathway id, STRING protein list), in both save modes: opening fetches it again, so it needs the network and shows the source's current map, and a shared file carries no KEGG data. One project and one network per `.prism`, as MetaCube holds them; *File > Merge…* replaces the open ones. Opening restores the rows with their saved ids; *File > New Project* and *File > Open* empty MetaCube first.
The `.mgp` writer no longer flattens a wrapper whose single sample holds its own rows (Legionella's shape): read back, those rows were one level short and the reader failed. Other projects are written as before; Legionella `.mgp` files written by the earlier writer still do not open.

**Approved decisions (2026-10-26, Kaveh) — Geo markers and the sample's organism:**
A sample may keep its organism, an external reference with its sources named: `organism: {kegg, ncbiTaxon: {id, name}, ncbiSpecies: {id, name}}` on the sample holding its rows, written by MetaCube's one writer and read back unchanged in `.mgp` and `.prism` files; older files have none, hence no markers. The Venn examples give it (the strain's KEGG genome entry, its NCBI taxonomy species: `plugins/metacube/tools/venn_convert.js`). Inside PRISM, each species a sample has brings one PRISM row of its NCBI sample records (BioSample) holding a latitude/longitude: a point each, at its sampling depth below the sea surface (Placement *Data*, never under the ground; no depth: the surface); records naming a place without coordinates get no point; the browser keeps a species' records a week. The rows come with the samples, automatically, and leave with them; a project file keeps a row's records and brings it back without fetching. Links: a sample clicked (one of its cubes, its Outliner row) makes its species' points blink; a point clicked lights its species' samples. A second Venn example, Prochlorococcus (five ecotypes: MED4, MIT 9312, NATL2A, SS120, MIT 9313), shows them at sea.

**Outliner editing, first step:** MetaCube > Create's other items add blank nodes (Metagenome, Metabolism, Pathway, Reaction, Enzyme, Custom Enzyme SubType) to the project's row of PRISM's Outliner, each named, nested by drag and drop in the biological order (a node inside any node of a higher rank, levels skipped; an organism is a sample, under which a root may stand), renamed or deleted by a right click; they are kept in the project's `outline` (its .mgp), apart from the samples, and no view reads them yet (`plugins/metacube/mc-outline.js`). The samples themselves do not move.

**Approved decisions (2026-10-26, Kaveh) — MetaCube > Create > Organism and the records of OBIS and GBIF:**
*MetaCube > Create > Organism* opens a PRISM window, closable, which stays open to add organisms one after another, on MetaCube's own page too (no points there: it has no map). *Load existing*: one search box whose suggestions come from KEGG's genomes, NCBI's taxonomy, OBIS's and GBIF's taxa, each marked with its sources; below it, NCBI's tree, filled level by level, opened down to a found organism (its relatives on the way with *Show siblings*). An organism is added at species rank or below, or as a KEGG genome: a KEGG genome brings its whole metabolism (its KEGG pathways and their reactions, by the Venn examples' rule, one implementation for both: `plugins/metacube/mc-kegg-metabolism.js`); a species without a KEGG genome brings its name and its points only. *Blank organism*: a name; its metabolisms come with Outliner editing (Phase B). An organism goes into the open project as a sample of its own (a project is made if none); one already there (the same KEGG genome, NCBI taxon or name) is not added twice. Before adding, the window says what each source holds of a species: its KEGG genomes, NCBI's sample records with a position field, OBIS's and GBIF's records. A species of which KEGG has no genome brings no metabolism; the window offers its nearest relatives that have one, up its NCBI lineage to its class (KEGG's organisms in NCBI's taxonomy, `br:br08610`), with their distance (genus, family, order or class): one added is an organism of its own, under its own name, and no relative's metabolism is given to the species (Kaveh, 2026-10-26). A species' points show a picture in their tooltips (Kaveh, 2026-10-27): its English Wikipedia picture when Wikimedia Commons holds it (a free one; its author and licence shown under it, linked to its Commons page), kept with its rows in project files; a GBIF point holding its own photo (an observation's, e.g. iNaturalist's) shows that photo instead, with its author and licence. Every field of a point's tooltip is shown as text, a web address as a link. Adding an organism opens its metabolism in the SON view (Kaveh, 2026-10-27): the open KEGG map, else KEGG's global metabolic map (`map01100`), each organism's reactions lit by the overlay (the rest dimmed); the MetaDAG window comes once an organism brings reactions. A species KEGG has no genome of keeps its nearest relative's reactions with it (`organism.relative`: the first genome at its nearest rank, its reactions), which light the SON view under the relative's name ("Rhopilema esculentum (nearest of Pelagia noctiluca, its class)"); the species keeps no metabolism of its own (MetaDAG and Venn ignore them). A species with KEGG genomes of its own, added without one, lights nothing.
The organism kept on the sample gains its species' GBIF backbone key and OBIS (WoRMS) id: `organism: {kegg, ncbiTaxon, ncbiSpecies, gbif: {key, name}, obis: {id, name}}`, written by MetaCube's one writer; organisms written before have none, and their species' ids are looked up by its name when its records are fetched.
Besides NCBI's sampling sites, each species of the samples brings a row of its OBIS records and one of its GBIF records (Outliner group Metacube; NCBI cyan, OBIS orange, GBIF pink): a point per record holding a position, at its depth (OBIS, GBIF) or its elevation less its depth (GBIF), never under the ground; absence records give none; at most 20,000 OBIS and 10,000 GBIF records a species, past the limit the first ones the source sends; the GBIF row leaves out the records GBIF got through the OBIS network and those at an OBIS record's place and day, so each record is drawn once. The browser keeps them a week; a project file keeps the rows and brings them back without fetching. Rows and samples are linked by the species' name.
The earlier NCBI taxonomy window (`ui.js`, `initTaxonomyGraphDialog`) was removed (Kaveh's OK, 2026-10-26).

## 9. Migration discipline and acceptance criteria

**Acceptance A.1.4 (2026-09-10, Kaveh):** the A.1.4 spatial/browser closeout is accepted for the tested scope (disjoint Chebyshev radial bands, Venn sizing, pathway planes). It does not constitute an exhaustive certification of all interactions or future modes. The inline-slider fix of the shared ControlPanel was visually verified during the post-fix manual smoke test.

**Agreed sequence (updated 2026-09-11):** complete the A.1.4 closeout; perform the bounded MetaCube integration of PRISM's existing RawDataPanel; create the MetaCube hangar checkpoint; then defer further MetaCube biomodel, serialization, loader, and transformation work until a later MetaCube phase while priority moves to the major PRISM platform cleanup, unless Kaveh explicitly reprioritizes.

**Acceptance: RawData integration (2026-09-11, Kaveh):** MetaCube's shared PRISM RawDataPanel integration was accepted for the tested scope. Legionella occurrence-level extraction (11,872 rows) and CSV/XLS/XLSX exports were validated, including SheetJS read-back of XLS/XLSX. Collector run `008_metacube-hangar-baseline` provides the final visual/runtime Hangar baseline.

Before each modification, re-read the latest sources and the affected callers/consumers; verify Git state and preserve an exact external backup. One writing agent per phase. A hash change is flagged and explained: it is not an order to restore a previous version.

For corrections proposed to Kaveh, provide precisely located replacement sections, never `+/-` patches. Declare new symbols, indicate what they replace, and the required adaptations. Do not leave an active old implementation alongside the new one.

Relevant validations must cover identity after reconstruction and file round-trip, 3D/tree navigation of occurrences, reconstruction of instancing correspondences, and data preservation. For the Venn, also cover grid anchoring, filter/scale changes, and return to normal layout. **A syntactic or mathematical pass does not constitute visual acceptance.**

The Venn repair does not authorize MGS/MGP migration, class refactoring, rewriting scientific membership, or Boolean A/B operations. RawData, Highlight Context, KO→R/pathway policy, Collector, dependencies, and plugin architecture remain out of this phase unless explicitly authorized.

## 10. Continuity between agents

This file, once integrated and versioned, is the canonical reference for this intent. Instructions actually used by agents must contain a **pointer**, not a copy of the contract. Their host file must be re-read before editing; no name or automatic loading mechanism is assumed.

Suggested pointer text:

> Before modifying MetaCube's model, identities, persistence, or view/rendering integration, read `docs/metacube-model-contract.md`. It distinguishes target intent, legacy, and open decisions. Its discrepancies with the code do not constitute an authorization to refactor; respect the approved scope.

Update this document when Kaveh settles an open decision. Do not create a competing constitution in another handoff. A conversational archive or a transfer copy is not the maintained version.

## Appendix — Dated references and Venn example

The observations above come from the three attached files, not from direct access to the Windows checkout. The indicated lines are valid for these hashes; they do not necessarily describe a later version.

```text
libs/MGS.2.js
954526cc53c4254b147a06d56ece1c831b557f2bdc9ba9d050109bb7efc10178

libs/MGS.2.GUI.js
f2f572a260ad89111af6ea73417d236a5b6e44467be3dee3cd2e0a2ed3a94e05

libs/MGS.2.geometry.js
ee5c1cf8b2112ec225416f95dc4a4fd0acc2d99246675ebd3ae7f674113bb7c0
```

**Analytical example of the A.1.3 spatial incompatibility, not a GPU measurement:** for 935 reactions counted by the canonical layout, `W = 101`, `H = ceil(935 / 101) = 10`, and `autoScaleZ = 10.1`. With a user Z setting of 1, `currentScaleZ` equals 10.1. The raw Venn center `cz = 50` is therefore converted to 505, while the midpoint Z of the raw grid, `H / 2 = 5`, becomes 50.5. This computation concerns the Z conversion before scene transforms; it illustrates why center and metric must be defined explicitly.

References: `MGS.2.geometry.js`, lines 865–885 and 4801–4812; `MGS.2.GUI.js`, lines 2852–2878 and 2928–2944. This example does not fix any future radius, any correction constant, and does not constitute a complete rendering validation.
