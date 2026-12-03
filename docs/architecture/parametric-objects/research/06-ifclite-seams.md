# 06: How ifc-lite works today, and where a parametric-object runtime plugs in

Scope: read-only survey of the worktree at `ab5201d678` (branch `research/parametric-optics-standard`).
Vocabulary per `mattpocock-skills:codebase-design`: module, interface, implementation, depth, seam,
adapter, leverage, locality. All paths are repo-relative. Proof level for each claim: "pointed at a
file:line" unless stated. Nothing here was run.

## TL;DR

- IFCX in ifc-lite is a **read/compose/write module for tessellated content**. Composition (`inherits`,
  layers, tombstones) is solid and USD-like. Geometry is `usd::usdgeom::mesh` only, in and out. There is
  no schema registry, no `imports` resolution and no schema validation at parse time.
- `inherits` already gives "type object + occurrence override" semantics, and `definitions.ts` maps it
  onto `IfcRelDefinesByType` / `IfcRelAssociatesMaterial`. That is the closest existing notion of a
  class/template. There is no notion of *parameters* on a type, or of geometry *derived* from them.
- The Rust geometry engine has a rich primitive set (extrusions incl. tapered, revolves, swept disk,
  surface-curve and fixed-reference sweeps, block/sphere CSG primitives, booleans incl. half-spaces,
  faceted/advanced B-rep, 14 profile families, mapped items). Its processor interface is **coupled to
  decoded STEP entities** (`DecodedEntity` + `EntityDecoder`). The only decoder-free surface,
  `OwnedConstructor`, is public as an opaque type but its variants are `pub(crate)`.
- Every authoring path today (viewer, SDK, MCP, flow) writes **IFC STEP entities into a `StoreEditor`
  overlay** and re-meshes by serialising a STEP subgraph back through the wasm load pipeline. IFC5 models
  are explicitly refused for parametric edits.
- The layer-PR spec already has the right idea for parametric output: P-tier data is identity-bearing and
  merged, derived tiers (tessellation) are keyed by `inputsDigest` and recomputed; `ifclite::derived`
  is stripped from canonical hashes.
- Best seam (my recommendation): a **recipe module that compiles a parametric definition to IFC
  representation items (STEP-shaped) and to a `usd::usdgeom::mesh` derived cache**, sitting between
  IFCX composition and the existing mesher. It reuses the entire Rust pipeline and the layer model with
  no kernel changes. A deeper but costlier alternative is a Rust "recipe" entry over owned plans.

---

## 1. IFCX in ifc-lite

### 1.1 Parse pipeline

`parseIfcx` (`packages/ifcx/src/index.ts:137`) is an eight-phase straight line:

1. `JSON.parse` of the buffer, header check on `ifcxVersion` containing `ifcx` (index.ts:144-159).
2. `composeIfcx(file)` (index.ts:164) then `extractGeoreference`.
3. `extractEntities` → `pathToId` / `idToPath`, string table (index.ts:170).
4. `extractProperties` (index.ts:176).
5. `extractImportedScene(composed, pathToId)` for meshes and point clouds (index.ts:181).
6. `buildHierarchy`, 7. `buildRelationships`, 8. `buildQuantities`.

The result has the same `MeshData[]` shape as the STEP parser, so the renderer is format-agnostic
(README "Parse an IFCX file"). The viewer reaches it only through the canonical loader:
`useIfcLoader.ts:1003` → `parseIfcxViewerModel` (`apps/viewer/src/hooks/ingest/viewerModelIngest.ts:121-129`).
AGENTS.md forbids a second load path (`check-single-load-path.mjs`), so any parametric loader must ride
`loadFile(file, target)`.

### 1.2 Composition and `inherits`

`packages/ifcx/src/composition.ts`:

- Nodes are grouped by path, flattened later-wins (composition.ts:63-101). `null` on an attribute or child
  is a removal mask that survives flattening (composition.ts:74-97, #1031).
- `composeNode` resolves `inherits` **first**, copies the inherited node's attributes and children into
  the inheritor, then applies own attributes on top (composition.ts:139-163). So `inherits` is
  prototype-copy with per-attribute override. This is exactly the "type default, instance override"
  shape a parametric standard needs for parameter values.
- Cycles are broken with a stub and a warning, not an error (composition.ts:117-124).
- Tombstones (`ifclite::deleted`) applied last (composition.ts:56).
- The resolved `inherits` edges are kept on `ComposedNode.inherits` (types.ts, `ComposedNode`), which is
  how `definitions.ts` can still see "typed by".

Federated (multi-file) composition is `composeFederated` (`federated-composition.ts:42`) with
`maxInheritDepth = 10` (federated-composition.ts:46) and optional `retainOpinions`, which
`findDivergentAttributes` (`opinions.ts:163`) turns into a list of attributes where layers disagree.
`LayerStack` (`layer-stack.ts:57`) and `addIfcxOverlay` (index.ts:629) add layers incrementally.

### 1.3 Types, materials, hello-wall

`packages/ifcx/src/definitions.ts` is the existing notion of type/template:

- `typeEdgeOf` (definitions.ts:33-34): the edge name for "typed by" is derived from the occurrence class:
  `IfcWindow` → `windowType`. This is the Hello Wall sample's convention matched exactly; the comment
  says no IFC5 document lists the names.
- `typeDefinitions` (definitions.ts:44-56): a node is a type object when another classed node inherits it
  through that edge and `${class}Type` exists in `IfcTypeEnum`.
- `materialDefinitions` / `materialAssociations` (definitions.ts:59-133): `material` edges; a type's parts
  (`Frame`, `Glazing`) carry material to the type, not to each occurrence.
- `typeAssociations` (definitions.ts:136-146). `buildRelationships` turns both into
  `AssociatesMaterial` / `DefinesByType` edges (index.ts:264-273).

Sample: `apps/viewer/public/samples/hello-wall.ifcx`. Two windows `inherits: { windowType: <uuid> }`;
the type node's children carry `usd::usdgeom::mesh` and their own `material` inheritance. So the
sample's "type" is a **frozen mesh prototype**: occurrences differ only by placement (`usd::xformop`).
Test: `packages/ifcx/src/hello-wall-definitions.test.ts`.

Gap for parametrics: inheritance copies values; nothing evaluates anything. A window type with
`Width` and `Height` parameters overridden on an occurrence would compose correctly as data, but the
inherited mesh children would still be the type's mesh.

### 1.4 How a namespaced component reaches the store and renderer

- Well-known keys are in `ATTR` (types.ts, `bsi::ifc::class`, `usd::usdgeom::mesh`, `usd::xformop`,
  `bsi::ifc::presentation::*`, `bsi::ifc::material`, `bsi::ifc::prop::`, `bsi::ifc::system::partofsystem`)
  and `IFCLITE_ATTR` (`ifclite::deleted`, `ifclite::derived`, `ifclite::classifications`,
  `ifclite::materials`, `ifclite::geometryRef`, `ifclite::meta`). `V5A_ATTR_PREFIX = 'bsi::ifc::v5a::'`
  with `Pset_` → property and `Qto_` → quantity routing (types.ts, `parseV5aKey`).
- `property-extractor.ts`: class/mesh/transform/visibility/colour/opacity are skipped
  (property-extractor.ts:27-34); every `ifclite::*` key is skipped (165-167); any other
  `ns::name` key becomes a property in a pset named by `formatNamespace` (191-214, 237-256). So an
  unknown `acme::param::Width` today lands in a display pset "Acme Param" with member `Width`. Object
  values pass through as-is (JSON-ish), no typing.
- Geometry: `extractImportedScene` → `imported-graph.ts:71` reads `ATTR.MESH`, `imported-source.ts:13`
  reads `ATTR.TRANSFORM`. That is the whole geometry vocabulary.

### 1.5 Schemas and namespaces: not registered

There is no schema registry. Evidence:

- `IfcxFile.schemas` is typed (types.ts, `IfcxSchema` / `IfcxValueDescription` with `Real`, `Enum`,
  `Object`, `Reference`, `quantityKind`, `inherits`), but `parseIfcx` never reads `file.schemas` or
  `file.imports`. A grep of `\.schemas\b` in `packages/ifcx/src` hits only `canonical.ts:111` (hashing)
  and `bake.ts:127` (merge on bake).
- Extensions declare their schema inline in the file they write: `IFCX_APPEARANCE_SCHEMAS`
  (`appearance-wire.ts`, `ifclite::appearance::v1`, `ifclite::image::v1`), with the comment "Inline
  declarations: readers without this extension still see standard geometry". Same pattern for
  `ifclite::georeference::v1` (README).
- The buildingSMART v5a schemas exist only as test fixtures (`packages/export/src/__fixtures__/schemas/`
  `ifc@v5a.ifcx`, `prop@v5a.ifcx`, `usd@v1.ifcx`) with a validator in
  `__fixtures__/ifc5-official-schemas.ts:209-220`.
- The low-level writer emits `schemas: {}` (writer.ts:102).

So a parametric namespace would be the first IFCX extension that needs schemas to be *enforced*, not
just carried. That is new work, and a natural place for a small module.

### 1.6 Bake, canonical, writing

- `bakeLayers` (bake.ts) composes a stack into one tombstone-free document; strips only
  `ifclite::deleted` and `ifclite::derived` (bake.ts:28); `materializeNode` drops `inherits` (bake.ts:86-105),
  so **a bake flattens types into occurrences**. For parametric content that means bake = "explode to
  evaluated instances" unless bake learns to keep definition edges.
- `canonical.ts`: `layerId = blake3(canonical_bytes)`; nodes flagged `ifclite::derived: true` are dropped,
  `ifclite::derived*` attributes stripped (canonical.ts:77-124). This is the hook for "evaluated mesh is a
  cache, not content".
- Writing: `IfcxWriter` (writer.ts:85) and, for full conversion, `Ifc5Exporter`
  (`packages/export/src/ifc5-exporter.ts`), which emits tessellated geometry as `usd::usdgeom::mesh`
  (ifc5-exporter.ts:298-307). Parametric IFC4 bodies are lost to meshes on IFC5 export.

### 1.7 The "imported-geometry program"

The README sentence refers to `rust/imported-geometry` (`lib.rs`: "Numeric ownership for already-composed
imported USD tessellation. No STEP identifiers, source parser, renderer or host callbacks"). It takes
`RawMesh` (points, face indices/counts, normals) plus a transform stack and an `ImportIdentity`
(`store, revision, definition, occurrence`) and produces staged display buffers (Y-up, f32). It is built
to `wasm32-unknown-unknown` then **wasm2js'd into a static JS module** embedded as base64
(`packages/ifcx/src/generated/imported-geometry.ts`, provenance in
`imported-geometry.provenance.json`: `--deterministic`, `-simd128`). `imported-kernel.ts` speaks to it
through a little-endian packet protocol (`Packet`, imported-kernel.ts:28-60). So: no runtime wasm
compile, no `eval`, sync API. It is a mesh transformer, not a modeller. Relevance: it proves the house
pattern for shipping a small deterministic Rust kernel into the IFCX package without the big
`@ifc-lite/wasm` bundle. A parametric evaluator could ship the same way.

---

## 2. Geometry (Rust)

### 2.1 Primitives that exist

From `supported_types()` across `rust/geometry/src/processors/`:

| Family | IFC types |
|---|---|
| Swept solids | `IfcExtrudedAreaSolid`, `IfcExtrudedAreaSolidTapered`, `IfcRevolvedAreaSolid`, `IfcSweptDiskSolid`, `IfcSurfaceCurveSweptAreaSolid`, `IfcFixedReferenceSweptAreaSolid`, `IfcSectionedSolidHorizontal` |
| CSG | `IfcCsgSolid`, `IfcBlock`, `IfcSphere`, `IfcBooleanResult`, `IfcBooleanClippingResult` (half-spaces incl. polygonal-bounded and boxed: `processors/boolean/half_space_plan.rs`, `docs/architecture/retained-halfspaces.md`) |
| B-rep / surfaces | `IfcFacetedBrep(+WithVoids)`, `IfcAdvancedBrep(+WithVoids)`, `IfcAdvancedFace`, `IfcFaceSurface`, B-spline surfaces, `IfcCurveBoundedPlane`, `IfcRectangularTrimmedSurface`, `IfcSurfaceOfLinearExtrusion`, face/shell-based surface models |
| Tessellated | `IfcPolygonalFaceSet`, triangulated face sets (`processors/tessellated/`) |
| Linear infra | `IfcAlignment` |
| Profiles | Arbitrary, Rectangle, RoundedRectangle, RectangleHollow, Circle, CircleHollow, I, AsymmetricI, L, T, U, C, Z, Mirrored (`profiles/*.rs`) |
| Instancing | `IfcMappedItem` via `router/mapped_item.rs`, `router/instancing.rs` |

CSG uses the single pure-Rust exact kernel (`rust/geometry/src/kernel/`); AGENTS.md: no kernel
selection. 2D booleans (`bool2d`) and offsets are exposed to wasm directly
(`rust/wasm-bindings/src/api/bool2d.rs:208-241`, `union2d`, `difference2d`, `intersection2d`,
`shapeOffsets`).

### 2.2 How they are invoked

- The interface is `GeometryProcessor::process(&DecodedEntity, &mut EntityDecoder, &IfcSchema, quality)`
  (`router/processor.rs:29-35`). Every processor reads STEP-decoded entities.
- `program/mod.rs:35-48` adds `OwnedConstructor`: "sampled production parameters in file units, never a
  decoder, source callback, product placement or a finished-mesh substitute", with
  `pub fn evaluate(self) -> Result<Mesh>` "without access to IFC source". Its inner enum
  (`program/constructor.rs:14-34`: `Extrusion`, `TaperedExtrusion`, `Revolved`, `SweptDisk`, `SweptArea`,
  `Block`, `Sphere`, `Triangles`, `Polygons`, `FacetedBrep`, `SectionedSolid`, `AdvancedBrep`, ...) is
  `pub(crate)`. Plans are only minted by `lower_owned` on a processor (`router/processor.rs:65`), i.e.
  from decoded source.
- `construction/mod.rs` is an "explicitly partial graph of raw representation items and ordered solid
  boolean/CSG dependencies", again sourced from IFC.
- `document/mod.rs` (`GeometryDocument`): opt-in, off every default path; typed definitions, f64
  occurrences, `RetainedRecipe` = `Extrusion | SweptDisk | Prism | FaceSet` (`document/retained.rs:39-47`)
  behind the `retained-runtime` feature. This is the closest thing to a "recipe" in the codebase, and the
  doc says "Operations over definitions land with their first caller".
- Production mesh entry: `produce_element_meshes_owned` (`rust/processing/src/element/owned_session.rs:63`);
  browser arming `processing/src/execution.rs`. In TS, `remeshOnApi` (`packages/geometry/src/remesh/remesh-core.ts:157`)
  calls `buildPrePassOnce` → `processGeometryBatch` on a **standalone STEP buffer** built by
  `serializeEntitySubgraph` (remesh-core.ts:38-41).
- Precedents for direct, STEP-free numeric entries in wasm: `planCapturedMesh`
  (`rust/wasm-bindings/src/api/captured_mesh.rs:13`, JSON request → JSON plan, reusing
  `produce_element_meshes`), `fromWallRects` (`space_plate.rs:104`).

### 2.3 Determinism

`docs/architecture/mesh-determinism.md`: per-mesh positions and indices/origin hashes are byte-identical
across x86_64, arm64 and wasm32; emit order is part of the contract; prepass wire arrays are sorted.
The one documented gap is libm trig ULP in curved-profile normals (mesh-determinism.md:119-135). Pins:
`rust/processing/tests/manifests/mesh_determinism*.json`, weekly `.github/workflows/determinism.yml`.
For a parametric standard this matters twice: (1) a recipe that compiles to these primitives inherits
the byte-stability guarantee for positions; (2) normals on circular/revolved features are not
cross-target stable, so any "evaluated geometry hash" in the standard should hash positions and topology,
not normals.

### 2.4 Wasm packaging

`@ifc-lite/wasm` built by `scripts/build-wasm.sh` (pinned nightly + wasm-pack, pure Rust); the
`pkg/ifc-lite.d.ts` type surface is committed and drift-gated. Separately, `imported-geometry` ships as
wasm2js static JS (§1.7). A PyO3 wheel (`rust/python`) is a fifth consumer.

### 2.5 Could a recipe compile to these primitives?

Yes, two ways:

- **Compile to IFC representation items** (STEP entities in the `StoreEditor` overlay, or a standalone
  STEP subgraph). Zero kernel changes; every primitive in §2.1 is reachable; CSG, openings, mapped items,
  styles and RTC handling come for free; determinism pins apply. Cost: a STEP-text detour per
  evaluation, and the recipe author has to think in IFC entity graphs (or the recipe module hides that).
- **Compile to owned plans** (`OwnedConstructor`). Needs new public constructors on the plan types and a
  boolean/assembly graph (the `construction` module is the seed). Faster and IFC-free, but it widens a
  deliberately private surface and puts a perf-sensitive crate (`rust/geometry`) on the critical path of
  standard work.

---

## 3. Authoring and mutation

- **`packages/create`**: two layers. `IfcCreator` (`ifc-creator.ts`, 2,804 lines) writes STEP text from
  scratch (`addIfcWall`… `addIfcRectangleHollowBeam`, ifc-creator.ts:240-1502, `IFCEXTRUDEDAREASOLID` at
  481, 2395). `src/in-store/*` writes into a live model's overlay through `StoreEditor`, schema-aware via
  `schema-attributes.ts` (IFC2X3/IFC4/IFC4X3). Parametric-flavoured behaviour already lives here:
  curtain-wall relayout keeps its grid intent as JSON in pset `IfcLite_CurtainWallLayout.VGrid`
  (`in-store/curtain-wall-spec.ts:8-27`): **a precedent for storing parametric intent as data next to
  the evaluated IFC**. Typed fills reuse one `IfcDoorType` per size/operation (`hosted-fill-type.ts`);
  type layer edits propagate to inheriting occurrences (`type-layer-inheritance.ts`); `element-type.ts`
  creates `IfcElementType` + `IfcRelDefinesByType`.
- **`packages/mutations`**: overlay store, undo/redo, express-id allocation, change-sets. Geometry edits
  then call `remeshAfterCommit` (`apps/viewer/src/lib/remesh/remesh-registry.ts:51`).
- **IFC5 refusal**: authoring slices bail on `schema === 'IFC5'` (`apps/viewer/src/store/slices/mutation-wall-joins.ts:42`,
  `mutation-hosted-fill.ts:56`, `mutation-stair-railing.ts:56`). Today you cannot parametrically author
  into an IFCX model at all; you author IFC4 and export IFC5 as meshes.
- **`packages/sdk`**: the `bim.*` API (`src/namespaces/create.ts`, `store-modelling.ts`, `store-roof.ts`,
  `store-structural.ts`, `mutate.ts`). Same builders as the viewer.
- **`packages/sandbox`**: QuickJS-in-WASM (`quickjs-emscripten ^0.32`) with esbuild-wasm TS transpile
  (`transpile.ts`). Limits: 64 MB memory, 30 s CPU via interrupt handler, 512 KB stack
  (`types.ts:128-133`, applied `sandbox.ts:218-229`). Permissions default `mutate: false`, `store: false`,
  `network: false` (`types.ts:112-123`); network only through `bim.network.fetch` with host grants. Not
  deterministic by construction: `Math.random` and `Date` are available inside QuickJS (only the host
  side uses `Date.now()` for the deadline, sandbox.ts:224). A parametric script runtime would need to
  freeze those.
- **`packages/extensions`**: manifest, OCAP capability grammar, slot registry, `when` clauses, `.iflx`
  bundles, signing (`signBundle`/`verifyBundle` over a canonical content hash), dry-run, and layer
  charters (`authority`). This is the ready-made packaging/trust layer for distributing parametric
  definitions with code.
- **`packages/plugin-api`**: file-source plugins only (auth, transfer, progress). Not relevant beyond being
  a model for a dependency-free type surface.
- **`packages/codegen`**: EXPRESS → TS/Rust/validators. It does not read IFCX schemas; an IFCX-schema →
  TS type generator for parametric namespaces would be new.
- **`packages/flow` + `flow-nodes`**: a real node-graph runtime. Typed ports, item/list/group lifting with
  lacing, memoised content-digested evaluation, `*.flow.json` git-diffable documents, and **element
  tracking**: each write node owns a tracked set, plans create/update/keep/remove per lane, and derives
  GlobalIds as `trackingGuid(trackingKey, laneKey)` (`flow/src/tracking.ts:5-20`, `digest.ts:70`). That is
  the Rhino.Inside.Revit "remember what each output made" model. Node library today is read/query/table/
  setProperty/setAttribute/AI/BCF/APS/xlsx/Speckle/Script (`flow-nodes/src/write-nodes.ts:28,56`,
  `model-nodes.ts`). There are **no geometry nodes**. The viewer hosts a canvas, palette, inspector and a
  Dynamo-style Player (`apps/viewer/src/components/viewer/flow/FlowCanvas.tsx`, `FlowPlayer.tsx`). So it
  could become the visual authoring layer for Param-O/Grasshopper-style definitions, but it is a
  workflow graph over a model, not a geometry graph: values are items/lists/groups/tables, not solids.
- **`packages/ids`**: IDS facets over the data store. Anything a parametric module lands in the store as
  properties/classes is checkable; parameter *constraints* (ranges, enums) could be expressed as IDS but
  IDS cannot check geometry-derived constraints.
- **`packages/mcp`**: agent tools over the same builders, e.g. `design-place.ts` ("Creation-only commands
  over the same builders as the Model workspace", JSON-schema'd params for curtain wall, grid, grid
  column). `packages/ai` is provider-independent request plumbing. Layer-PR spec 06 has agents author into
  draft layers. A parametric definition with a typed parameter schema is directly exposable as an MCP
  tool schema.

---

## 4. Viewer

- **Property editing**: `PropertiesPanel.tsx`, `PropertyEditor.tsx`, `BulkPropertyEditor.tsx`,
  `GeometryEditCard.tsx` (numeric Move XYZ, Duplicate, Delete; gated on `editEnabled` and on simple
  `IfcLocalPlacement` chains). A parameter panel is a natural sibling card of `GeometryEditCard`.
- **Handles/grips**: `tools/WallEndpointOverlay.tsx` draws SVG endpoint circles on a selected wall,
  projected through `buildStoreyWorkplane`, starting the `wall.moveEndpoint` command which ghosts and
  writes one `resizeWall` on release. `tools/TransformHandles.tsx` (move/rotate launchers),
  `tools/GizmoOverlay.tsx` (free per-axis drag), `SplitOverlay.tsx`, `zoneDrag.ts`,
  section plane handles. Pattern: screen-space SVG over the canvas, woken by `useProjectorTick`,
  committing through a modelling command. That pattern generalises to "grip bound to a length/point
  parameter" with little new machinery.
- **Modelling commands**: `apps/viewer/src/lib/commands/modeling/` (authored kinds, defaults, aim hints,
  ghosts). Snapping and typed temporary dimensions are met rows in the parity ledger.
- **Libraries**: `libraries/NativeLibrarySearch.tsx` + `lib/libraries/native-catalogue.ts`
  (`LIBRARY_FAMILIES`): a catalogue host where parametric definitions could be browsed.

---

## 5. Architecture docs relevant to parametrics

- **layer-prs/** (01 concepts, 02 format, 04 identity, 05 merge, 06 agents, 10 registry, 12 authority).
  Published layers are IFCX documents of state-based ops at `(entity, componentKey)` granularity
  (`attr:`, `pset:`, `qset:`, `type-assignment`, `placement`, `geometry:<tier>`; 02 §2.2). Identity attaches
  to the P-tier only; tessellation/BVH are keyed by `(entityId, componentKey, inputsDigest)` and
  recomputed (04 §4.4). "How do you merge two tessellations: you don't" (05 §5.6). Optional binary sidecar
  for derived geometry flagged `derived: true` (02 §2.1). For parametrics: **definition and parameter
  values are P-tier; the evaluated mesh is a derived tier**. The spec already prescribes that.
- **ifc-git/** 01-concepts: nodes content-addressed over fields plus children; component keys shared with
  diff/merge; `geometry:<tier>` and `child:<name>`. A parametric definition referenced by many occurrences
  hashes once.
- **captured-mesh-authoring.md**: rule worth inheriting: native Rust planning resolves units, inverse
  placement, schema attributes and entity allocation, and reuses `produce_element_meshes` "rather than
  constructing STEP text or a second preview tessellation in JavaScript". Preview and commit must be one
  geometry path.
- **appearance-evaluated-occurrences.md**: `"evaluatedOccurrence"` policy converts a parametric Body to
  tessellation only with explicit consent, clones a type-shared wrapper rather than editing the map.
  The same "detach from type" semantics a parametric instance override needs.
- **appearance-assignments.md**: rows as an ordered "logical recipe" with pinned source SHA and revision;
  later rows override earlier. Good model for ordered parameter overrides.
- **element-splitting.md**: per-type IFC semantics and refusal cases for a geometric edit on extrusions;
  shows how much per-class policy hides behind one gesture.
- **modelling-parity-ledger.md**: 25/25 table stakes met, incl. "type editing that updates every
  instance" and "hosted doors and windows from types". Curved walls, ramps, ceilings missing. Parametric
  families are not a row.
- **plato-codegen.md**: Plato (pure typed f64 language compiling to C#/TS/Rust) is piloted on clash math
  only; Rust/TS backends are proofs of concept (full stdlib → 1,724 Rust errors). Interesting as a
  *recipe language* candidate for numeric-only parameter logic, not ready.
- **mesh-determinism.md**: §2.3.
- **schema-value-forms.md**: STEP value-form policy across IFC2X3/4/4X3; not relevant to parametrics
  beyond reminding that a recipe that emits STEP must respect target-schema slot types.
- **retained-*.md**, `document/` module: opt-in retained geometry with recipe-like definitions and
  qualified refusals. Off by default.

---

## 6. Candidate seams for a parametric module

Modules touched in every option: `@ifc-lite/ifcx` (carrier), the mesher (`@ifc-lite/wasm` /
`rust/geometry`), the viewer store/remesh, and optionally flow/sandbox/extensions.

### Seam A: "Compile to IFC" adapter between IFCX composition and the existing mesher (recommended first)

- **Interface**: a new package (say `@ifc-lite/parametric`) with a small deep interface:
  `evaluate(definition, parameters, context) → { items: RepresentationItemGraph, properties, derivedMesh? , diagnostics }`
  where `items` is a schema-neutral description of IFC representation items (profiles, extrusions,
  booleans, mapped items) and two adapters lower it: (1) to `StoreEditor` writes / STEP subgraph for the
  existing remesh path; (2) to `usd::usdgeom::mesh` + `ifclite::derived` for IFCX output.
- **On the IFCX side**: parametric definitions are ordinary nodes; occurrences `inherits` them and override
  parameter attributes. A post-composition step (after `composeIfcx`, index.ts:164, before
  `extractImportedScene`, index.ts:181) evaluates occurrences whose composed attributes carry a parametric
  component, and injects derived mesh children flagged `ifclite::derived`. Composition already gives
  parameter override for free (composition.ts:139-163).
- **What callers learn**: one call and one data shape; they never touch STEP or processors.
- **Leverage**: whole Rust pipeline (CSG, openings, mapped items, styles, RTC, determinism pins), layer
  model (P-tier vs derived), canonical hashing that already ignores `ifclite::derived`, `remeshAfterCommit`,
  `GeometryEditCard`/grip overlays, IDS on emitted properties, MCP tool schemas.
- **Locality**: evaluation logic in one module; IFCX package gains one hook; mesher untouched.
- **Risks**: STEP detour cost per evaluation (subgraph serialise + prepass) for interactive grip drags;
  IFC5 edit refusals (`mutation-wall-joins.ts:42` etc.) must be lifted or bypassed for IFCX models;
  bake (bake.ts:86-105) drops `inherits`, so a baked file loses the definition unless bake keeps it;
  no schema validation exists, so parameter typing has to be built (§1.5).

### Seam B: Rust recipe entry over owned plans

- **Interface**: `rust/geometry` gains a public, decoder-free `Recipe` (extend `GeometryDocument` /
  `RetainedRecipe`, or make `OwnedConstructor` constructible from numeric plans plus a boolean graph from
  `construction/`). Exposed through `@ifc-lite/wasm` as a JSON-in/mesh-out call, mirroring
  `planCapturedMesh` (captured_mesh.rs:13).
- **What callers learn**: a geometry recipe schema that is 1:1 with existing plans (`Extrusion`,
  `Revolved`, `SweptDisk`, `Block`, booleans).
- **Leverage**: exact kernel, determinism contract, no STEP round trip, usable from CLI, server, Python
  wheel and browser alike (Rust is source of truth per AGENTS.md).
- **Locality**: good for geometry; parameter semantics still need a TS or Rust layer above.
- **Risks**: widens deliberately `pub(crate)` surfaces in a perf-sensitive crate (perf verdict, parity and
  determinism re-pins per PR); the `retained-runtime` path is feature-gated and off by default; one more
  wasm boundary to keep in sync (`pkg/ifc-lite.d.ts` gate). Higher depth, much higher cost.

### Seam C: Flow-graph definitions with sandboxed script nodes

- **Interface**: a parametric definition *is* a `*.flow.json` document with Player inputs as parameters,
  plus new geometry nodes (profile, extrude, boolean, array, place) that emit Seam A's item graph.
  Element tracking (`tracking.ts`) already gives stable GlobalIds and create/update/remove on re-run.
- **What callers learn**: the flow document format and Player inputs.
- **Leverage**: existing canvas, player, memoisation, digests, tracking, Script node (QuickJS), extension
  signing for distribution.
- **Risks**: flow values are not geometry today; QuickJS scripts are nondeterministic (`Math.random`,
  `Date`) and capped at 30 s/64 MB; a flow document is an ifc-lite format, not an IFCX component, so as a
  *standard* carrier it is weaker than Seam A's declarative definition. Best positioned as the authoring
  UI that produces Seam A definitions, not as the carrier.

Suggested order: A (declarative definition in IFCX + compile-to-IFC adapter), then C as authoring UI,
then B only if interactive evaluation cost through the STEP detour is measured to be the bottleneck
(per AGENTS.md: end-to-end worker-pool numbers, not microbenchmarks).

---

## Open questions for the maintainer

1. Should parametric definitions be authorable on IFC5/IFCX models in the viewer? Today the authoring
   slices refuse `IFC5` outright (`mutation-wall-joins.ts:42`, `mutation-hosted-fill.ts:56`,
   `mutation-stair-railing.ts:56`). Lifting that is a bigger decision than the parametric module.
2. Is the STEP-subgraph remesh round trip (`remesh-core.ts`) acceptable for live grip drags, or is a
   STEP-free Rust recipe entry (Seam B) in scope from the start?
3. Should the evaluated mesh be persisted in the IFCX file (as `ifclite::derived` children or a sidecar),
   so non-parametric readers still see geometry, or recomputed on load only?
4. Does `bakeLayers` keep `inherits` edges for parametric definitions, or does "bake" mean "explode to
   evaluated instances" (current behaviour, bake.ts:86-105)?
5. Who owns schema enforcement for IFCX namespaces? There is no registry and `parseIfcx` ignores
   `schemas`/`imports`. Is a minimal validator for the parametric namespace acceptable, or should it wait
   for a general IFCX schema registry?
6. Is the `windowType` edge-naming convention (definitions.ts:33-34) the intended upstream rule, or should
   parametric "typed by" use an explicit edge name independent of class?
7. May a parametric definition carry executable logic (sandboxed QuickJS, signed via `@ifc-lite/extensions`),
   or must the standard stay declarative (expression language only)? If executable, determinism needs
   `Math.random`/`Date` frozen in the sandbox.
8. Should parametric definitions be flow documents (Seam C), or should flow only emit them?
9. Are the `retained-runtime` `GeometryDocument` / `RetainedRecipe` types the intended long-term home for
   decoder-free geometry recipes, or is that path experimental (#7955)?
