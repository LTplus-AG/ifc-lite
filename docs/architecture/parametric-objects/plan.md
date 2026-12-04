# ifcx-param plan

Status: proposed. Decisions are in [adr/](adr/README.md); this document ties them into one
plan. The [spec sketch](spec-sketch.md) fixes names and rules on a worked example; full
example objects are in [examples/](examples/README.md). Research is in
[research/](research/). Review rounds are recorded in [hillclimb.md](hillclimb.md).

These documents are a design. The normative grammar, operator and unit tables, op
catalogue, hash byte vectors, record schemas and conformance vectors are written in M0
([M0 specification deliverables](#m0-specification-deliverables)).

## Problem

Parametric building content is locked into one authoring tool per format. A manufacturer
maintains the same product as `.rfa`, `.gsm`, `.dwg` and SketchUp, and re-upgrades each every
year ([research 07](research/07-ecosystem-runtime.md)). When that content reaches IFC, the
parametric intent is gone: Revit, Archicad, Allplan and BricsCAD all export evaluated
geometry plus flat property sets ([01](research/01-revit-families.md),
[02](research/02-gdl-pythonparts.md), [03](research/03-bricscad-autocad.md)). STEP
parametric exchange (Parts 55, 108, 111) never reached production because it moved
construction history and constraints between different kernels and solvers
([04](research/04-catia-mcad-codecad.md)). IFC has parametric-looking entities
(`IfcPropertyDependencyRelationship`, bSDD dynamic properties) with no executable semantics
([05](research/05-ifcx-ifc-parametrics.md)).

## Prior art

ISO 16757 (Data structures for electronic product catalogues for building services) is the
closest standard to this scope. Part 1 (ISO 16757-1:2015, concepts, architecture and model)
defines product class and catalogue metamodels, dependent properties with computational
functions, and a parametric CSG geometry representation. Part 2 (ISO 16757-2:2016,
geometry) models building services product shapes, symbolic shapes, spaces for functional
requirements, surfaces and ports, derives variant geometry from a generic parametric model,
and builds on ISO 10303-42 and ISO 16739 primitives. It descends from VDI 3805 and covers
building services products only. ifcx-param differs in carrier (IFCX layers and
composition), in always storing baked geometry, in a specified expression language with
bit-exact scalars, and in covering hosted, layered and generative objects. An ISO 16757
importer is a candidate beside ETIM MC ([ADR 0018](adr/0018-importers.md)); it is not
scheduled. ISO 23387 (BIM, data templates for construction objects, concepts and principles;
2nd edition 2025, replacing 2020) defines the structure of data templates and their links
to IFC classes and data dictionaries under ISO 12006-3; it supplies no geometry. Parameter
URIs ([ADR 0024](adr/0024-parameter-identity-labels-ui.md)) can point at properties defined
through such templates. Titles, editions and scope were checked against public ISO and
national standards body catalogue pages, not the standard texts.

## Goals

1. One open, text-based definition format any tool can read, diff, evaluate and validate.
2. The same result in every conforming implementation: no solver, no ambient context, no
   code in the core. Scalar and record outputs are bit-exact; meshes agree within a
   tolerance the verifier chooses.
3. Works with IFCX composition as it is: types and instances through `inherits`, overrides
   through layers, evaluated geometry always present for readers that do not evaluate.
4. Covers four object classes, in order: catalog products, hosted openings, layered and
   linear systems, generative assemblies.
5. Content authors can work without writing coordinates: datums, materials, nested
   definitions, conditional geometry and authored 2D symbols are in v1.
6. Versioned content: instances pin exact versions and digests; upgrades are explicit.
7. Safe to load from untrusted sources: offline-first resolution, digest checks, a
   normative resource profile.
8. Proven open: a second, independent evaluator passes the same suite down to procedural
   records.
9. Lossy but useful export to IFC2x3, IFC4 and IFC4.3: typed types, mapped geometry where
   occurrences share a body, materials, a parameter property set and a library reference
   back to the definition.

## Non-goals

- Exchanging construction history or constraint systems between kernels.
- A constraint solver in v1, in evaluation or in authoring
  ([ADR 0003](adr/0003-declarative-core-no-solver.md)). Datums are sugar over the expression
  graph ([ADR 0023](adr/0023-datums-authoring-without-solver.md)).
- Executable code in definitions in v1. A sandboxed Wasm profile is reserved for v2.
- Parsing or writing `.rfa`, `.gsm` or any other proprietary file, ever. Host add-ins exist
  outside this repository; this standard defines only the open host exchange contract
  ([ADR 0018](adr/0018-importers.md)).
- Confidential definition logic. Definitions are public by design
  ([ADR 0028](adr/0028-licence-and-output-grant.md)).
- Telemetry of any kind in the standard.
- Option and design-variant management for whole projects. That belongs to IFCX.
- Exact-CAD maths or an OpenUSD runtime dependency.

## Decisions at a glance

Status values: `accepted` is an owner decision from the design interview, unchanged since;
`proposed` was added or changed in a hillclimb round and awaits owner review;
`superseded by NNNN` keeps the file and points to its replacement. A ruling by the review
director is not owner ratification.

| # | Decision | Status |
|---|---|---|
| [0001](adr/0001-record-decisions-in-madr.md) | Record ifcx-param decisions as MADR 4 | accepted |
| [0002](adr/0002-ifcx-extension-namespace.md) | Optional IFCX extension under `ifclite::param::`; `definitionKey` derived from the id; core and generated schemas inlined, never fetched | proposed |
| [0003](adr/0003-declarative-core-no-solver.md) | Declarative core, no solver; datums for authoring; Wasm reserved for v2 behind a threat model | proposed |
| [0004](adr/0004-expression-language.md) | Typed, total expression language; `=`-prefixed text for authoring, one-shape AST as canonical form | proposed |
| [0005](adr/0005-units-in-type-system.md) | Units in the type system; exact-rational literal factors; SI and radians in storage and evaluation | proposed |
| [0006](adr/0006-numeric-determinism.md) | Bit-exact scalars and records with a pinned libm; meshes compared within a verifier-chosen tolerance | proposed |
| [0007](adr/0007-geometry-ops-emit-procedural-tier.md) | Geometry ops emit procedural records; the mesh is derived | proposed |
| [0008](adr/0008-always-baked-geometry.md) | Always baked; `inputsHash`, `sourceHash`, per-representation `outputDigest`; derived record hashed, mesh payload bound by digest; owners rebake their own layers | proposed |
| [0009](adr/0009-types-instances-and-variant-tables.md) | Types and instances via `inherits`; one key per parameter; typed tables and data packages | proposed |
| [0010](adr/0010-context-through-declared-inputs.md) | Context through declared inputs; host from the parent; interface outputs; joins; `handedness` | proposed |
| [0011](adr/0011-object-interface-anchors-ports-voids.md) | Object interface: anchors, outputs, ports, voids, envelopes; `BodyBase`/`Body` cutting by the writer | proposed |
| [0012](adr/0012-bounded-iteration-and-generated-identity.md) | Bounded iteration; UUIDv5 child paths in a fixed namespace | proposed |
| [0013](adr/0013-versioning-and-distribution.md) | Exact version + digest, explicit upgrade, row migrations, yank reasons and their offline limit | proposed |
| [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring; evaluator worker client, shared finalize seam, honestly scoped geometry entry | proposed |
| [0015](adr/0015-ifc4-export.md) | IFC2x3/IFC4/IFC4.3 export: per-schema mapping, maps only for shared bodies, uncut hosts with openings | proposed |
| [0016](adr/0016-conformance-and-second-implementation.md) | Record-level conformance bit-exact; independent TS evaluator at parity by M4 | proposed |
| [0017](adr/0017-authoring-surfaces.md) | Authoring surfaces round-trip through the stored form; MCP publish needs a human | proposed |
| [0018](adr/0018-importers.md) | Importers: ETIM MC, IFC type recovery, the open host exchange contract with parsed formulas | proposed |
| [0019](adr/0019-nested-definitions-and-slots.md) | Nested definitions through `use`, typed slots, `shared` flag | proposed |
| [0020](adr/0020-child-elements.md) | `element` op declares child IFCX elements | proposed |
| [0021](adr/0021-materials-and-layer-sets.md) | Material slots, layer sets, profile sets, join clips | proposed |
| [0022](adr/0022-2d-symbols-and-representations.md) | Authored 2D symbols per view, derived sections optional | proposed |
| [0023](adr/0023-datums-authoring-without-solver.md) | Datums in named frames: authoring without a solver | proposed |
| [0024](adr/0024-parameter-identity-labels-ui.md) | Stable parameter ids, labels, dictionary URIs, `ui` block; document and evaluation digests | proposed |
| [0025](adr/0025-geometric-types-and-transforms.md) | Geometric types, rigid frames, mirror with defined handedness | proposed |
| [0026](adr/0026-resource-limits.md) | Normative resource profile; placeholder numbers calibrated in M0.5 and M1 | proposed |
| [0027](adr/0027-definition-resolution-and-trust.md) | Offline-first resolution by digest; publisher names are claims; policies pin digests | proposed |
| [0028](adr/0028-licence-and-output-grant.md) | SPDX licence plus a mandatory fixed output grant across dependencies | proposed |
| [0029](adr/0029-runtime-ownership-and-performance.md) | param-runtime owns bindings, order, cache and dispatch; targets set after M0.5 | proposed |

## What we keep and what we drop

| From | Keep | Drop |
|---|---|---|
| Revit | Type/instance split, type catalogs, reference planes as datums, flexing as a test, typed nested slots, shared nested families, MEP connector model | Binary container, opaque solver, weak formula language, bare-GUID parameter identity, category-fixed behaviour |
| GDL / PythonParts | Parameter schema separate from generator, declarative UI conditions, per-view 2D symbols, handles as metadata, per-version migrations, stored geometry | Imperative parameter scripts, ambient view and scale context, stateful primitives, unsandboxed Python |
| BricsCAD / AutoCAD | Exposed-parameter interface, expression DAG with cycle rejection, configuration tables, baked geometry next to the recipe, applicability ranges | Solver in the evaluation path, references to B-rep faces, lost links to external tables |
| CATIA / MCAD | Dual representation, typed signatures, published reference geometry, pinned language versions | Neutral history exchange, topological naming, implicit defaults, event-driven reactions |
| IFC / IFCX / ETIM MC / ISO 16757 | `inherits` composition, hello-wall hosting convention, explicit-first geometry, ETIM frame/port/envelope conventions, catalogue-driven parametric geometry with ports, bSDD URIs | Descriptive-only formulas, ambiguous defaults, one blob attribute for all parameters |

## Architecture

Vocabulary: module, interface, implementation, depth, seam, adapter, leverage, locality.

### Modules

```
            authoring surfaces (ADR 0017)
  text form | flow graph | viewer flex/grips | MCP tools
                     │ definitions (text or AST), values
                     ▼
  ┌──────────────────────────────────────────────────┐
  │ rust/param (reference evaluator, deep)           │
  │ resolve + typecheck + resource profile → evaluate│
  │ evaluate(def, values, context) → records,        │
  │   properties, outputs, diagnostics, hashes       │
  └──────────────┬───────────────────────────────────┘
                 │ procedural records (ADR 0007)
                 ▼
  rust/geometry: STEP-free entry (public constructors, metres) → mesh
                 │
  ┌──────────────┴─────────────────────────────────────┐
  │ packages/param-runtime: bindings, order, cache,    │
  │ evaluator worker client, preview/commit            │
  └──────┬───────────────────┬───────────────────┬─────┘
         ▼                   ▼                   ▼
  IFCX adapter         IFC export adapter    collab (Y.Doc keys)
  (packages/ifcx,      (packages/create,
   Evaluator interface) sibling emit modules)
```

- **`rust/param`** (new, deep). Owns the language, units, libm pin, op graph, nested `use`,
  datums, tables, iteration bounds, migrations, the resource profile
  ([ADR 0026](adr/0026-resource-limits.md)) and the hashes
  ([ADR 0008](adr/0008-always-baked-geometry.md)). Small interface: resolve, evaluate,
  migrate. Exposed through `@ifc-lite/wasm` like the other Rust modules. Added to the
  perf-sensitive paths (AGENTS.md:83).
- **STEP-free geometry entry in `rust/geometry`** (new seam). Today `Constructor` is
  `pub(crate)` (`rust/geometry/src/program/constructor.rs:14`), `OwnedConstructor::new` is
  `pub(crate)` (`program/mod.rs:38`), plans are minted only by
  `lower_owned(entity, decoder, …)` (`processors/extrusion.rs:126`), and constructors carry
  file units (`program/mod.rs:32`); `OwnedConstructor::evaluate` (`program/mod.rs:47`) does no
  unit scaling. Booleans read the decoder on source steps (`program/boolean/mod.rs:1-12`), and
  the retained path refuses mirrored placements (`document/retained_sweep.rs:247-254`).
  Three pieces of work, in this order:
  1. public constructors that take metres and `nalgebra` types with sentinel source and
     profile ids of 0, starting with one extrusion constructor that builds
     `ExtrusionPlan::Regions` (`processors/extrusion_plan.rs:29`) from `Profile2D`
     (re-exported at `lib.rs:276`) and feeds `OwnedConstructor::evaluate`;
  2. a decoder-free boolean and half-space clip graph;
  3. a decoder-free mapped-item path.
  The M0.5 spike decides 2 and 3 ([go/no-go](#geometry-entry-spike)). Layer sets do not use
  the STEP layer slicer, which needs the decoder and refuses offsets
  (`rust/geometry/src/material_layer_index.rs:12-19`); they evaluate as one sweep per layer
  ([ADR 0021](adr/0021-materials-and-layer-sets.md)).
- **`packages/param-runtime`** (new, deep). Owns the binding graph, re-evaluation order,
  a cache keyed by evaluation digest, representation and bake profile, the evaluator
  worker client, and grip preview and commit
  ([ADR 0029](adr/0029-runtime-ownership-and-performance.md)). It holds no IFCX key names.
- **Evaluator worker client** (in `packages/param-runtime`). The geometry worker pool does
  not fit: it serves one streaming STEP load, spawning workers on the pre-pass `meta` and
  ending them when the load completes (`packages/geometry/src/geometry-parallel.ts:6-25`).
  IFCX parses on the main thread through a dynamic import of `@ifc-lite/ifcx`
  (`apps/viewer/src/hooks/ingest/viewerModelIngest.ts:121-130`), so no IFCX load reaches the
  pool. The client follows `RemeshClient`
  (`packages/geometry/src/remesh/remesh-client.ts:6-12`): one long-lived worker, answers in
  request order, a deadline that kills the worker because a wasm call cannot be
  interrupted. Files: `evaluator-client.ts`, `evaluator-protocol.ts`, `evaluator.worker.ts`
  and `evaluator-core.ts` under `packages/param-runtime/src/evaluator/`, mirroring
  `remesh-client.ts`, `remesh-protocol.ts`, `remesh.worker.ts` and `remesh-core.ts`. Requests
  and results are plain serialisable data: definition bytes by digest, resolved values and
  context, bake profile in; meshes as typed arrays, derived record, diagnostics out.
- **`Evaluator` interface in `packages/ifcx`**. `@ifc-lite/ifcx` depends only on data,
  mutations, pointcloud and `@noble/hashes` (`packages/ifcx/package.json`), and its geometry
  runs through a small wasm2js kernel (`packages/ifcx/src/imported-kernel.ts:5`). It must not
  pull in the full `@ifc-lite/wasm`. So `packages/ifcx` declares an async `Evaluator`
  interface in its parse options; loaders (viewer ingest, CLI) inject an implementation
  backed by the worker client. With none injected, a reader shows baked geometry and
  compares `inputsHash` only.
- **IFCX adapter in `packages/ifcx`** (shallow on purpose). Maps `ifclite::param::*` keys
  to and from the runtime's data shape. Nothing else.
- **One evaluation seam** in a shared finalize step. There are three composition entry
  points. `parseIfcx` (`packages/ifcx/src/index.ts:137`) composes with `composeIfcx` (:164)
  and repeats the extraction phases inline (:168-195, scene at :181). `parseFederatedIfcx`
  (:460) and `addIfcxOverlay` (:629) compose with `composeFederated` (:511, :667) and end in
  `finalizeFederatedResult` (:537, scene at :564), which is synchronous. M0.5 extracts one
  async finalize that all three call and puts the seam there: after composition, before
  `extractImportedScene`. Evaluated meshes are appended as `MeshData` beside the extracted
  scene, not re-encoded as `usd::usdgeom::mesh` nodes, which would convert twice.
  `addIfcxOverlay` removes the added layer on failure (:689-690); that rollback must also
  cover evaluator failure. Tested at `models.size` 1 and N (AGENTS.md:67).
- **How the viewer loads layers today.** The viewer never calls `addIfcxOverlay`; only
  `packages/parser/src/index.ts:99` re-exports it. A layer commit goes through
  `addIfcxOverlays` (`apps/viewer/src/hooks/useIfcFederation.ts:415`, called from
  `apps/viewer/src/lib/layers/draft-workflow.ts:27`), which re-runs `loadFile` as a primary
  reset with the whole stack (`useIfcFederation.ts:476`). `loadFile` composes through
  `composeIfcxViewerModel` (`useIfcLoader.ts:1001`,
  `apps/viewer/src/hooks/ingest/federatedIfcxComposition.ts:34-40`), which calls
  `parseFederatedIfcx`. So every layer commit re-parses, recomposes and re-uploads the
  model. M0.5 measures that cost; if it misses the target set then, M1c adds an incremental
  IFCX recompose module.
- **Layer hashing and bake**. Per [ADR 0008](adr/0008-always-baked-geometry.md): the derived
  record and the `baked` marker are ordinary hashed data; canonical layer hashing omits only
  the mesh payload of nodes marked `ifclite::param::baked`, which `outputDigest` binds.
  `canonicalizeLayer` (`packages/ifcx/src/canonical.ts`) gains that omission; the registry
  and layer store check payloads on accept. `BAKE_STRIPPED_PREFIXES`
  (`packages/ifcx/src/bake.ts:28`) is unchanged. `bakeLayers` resolves `inherits` into plain
  attributes (`materializeNode`, `bake.ts:86`); a param-aware bake keeps the type node and
  the instance's `inherits`.
- **IFC export adapter** in `packages/create`. No IFCX to STEP writer exists. `rust/export`
  re-serialises a parsed STEP buffer, `packages/export` overlays a source buffer, and
  `rust/export/src/ifc5.rs` goes the other way. The only from-scratch STEP writer is
  `IfcCreator` (`packages/create/src/ifc-creator.ts:75`). It emits `IfcRelVoidsElement`
  (:2680), `IfcRelAssociatesMaterial` (:2173), `IfcMaterialLayerSet` (:1672), `IfcRelNests`
  (:1880) and, through `ifc-creator-relationships.ts:72`, `IfcRelFillsElement`. It writes
  bodies only as extruded area solids (:481, :2395); it has no faceted or triangulated body
  writer, so revolves, sweeps and boolean results cannot be written. It has no type
  products, `IfcRepresentationMap`, `IfcMappedItem`, `IfcRelDefinesByType`, library
  references, `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSet`. `Placement3D` cannot
  express a mirrored transform (`packages/create/src/types.ts:23-27`) and `GuidSource` takes
  no arguments (`types.ts:619`), so it cannot mint per-key UUIDv5 ids. `ifc-creator.ts` is at
  its size budget of 2804 lines (`scripts/module-size-allowlist.txt:160`). The additions go
  in sibling `ctx.emit` modules, as `ifc-creator-relationships.ts` does. `@ifc-lite/create`
  depends on `@ifc-lite/export`, so the adapter cannot live in `packages/export`.
- **`packages/param-ts`** (new, independent). Second implementation of the whole
  evaluation down to procedural records, written from the spec by a different author
  (owner question Q4). It reaches record-level parity in M4.
- **Collab**. Parameter values are ordinary attributes, one key per parameter, in the
  per-entity `attributes` map (`packages/collab/src/doc/schema.ts:61`). Concurrent edits to
  different parameters merge; the same parameter is last-writer-wins. Baked output does not
  ride the CRDT: the Y.Doc holds geometry references only
  (`packages/collab/src/doc/geometry.ts:4-10`), so each peer regenerates through
  param-runtime or fetches by `outputDigest`. `packages/collab/src/geometry/parametric.ts`
  is a second TS mesher whose only importers are its test and `geometry/determinism.ts`.
  Both files are deleted in M1c with no replacement, since retargeting the determinism
  harness to wasm would add a wasm dependency to collab. They are public through
  `packages/collab/src/geometry/index.ts:8-9`, so removal carries a changeset and an update
  of `scripts/api-surface.json` (AGENTS.md:114). `geometry/csg.ts` stays.
- **Authoring surfaces**. Text form, flow geometry nodes, viewer flex panel and grips, MCP
  tools. All read and write the stored form; none is a source of truth.

### Hosted openings and who cuts the host

IFCX hello-wall (`apps/viewer/public/samples/hello-wall.ifcx`) places the window occurrence
as a child of the wall, inheriting a window type whose `Void` child is an invisible mesh. The
wall body in the file is already cut, and ifc-lite never subtracts at load: invisible frames
are not eligible for meshing (`rust/imported-geometry/src/graph.rs:251-263`). ifcx-param
keeps that shape and adds an uncut baseline
([spec sketch](spec-sketch.md#hosts-and-cutting),
[ADR 0011](adr/0011-object-interface-anchors-ports-voids.md)):

1. Host evaluation produces `BodyBase` and the host's `interface.outputs`.
2. Openings read those outputs through context and produce their `Void`.
3. Cutting produces `Body` = `BodyBase` minus every hosted `Void` at its occurrence-to-host
   transform. The cut list enters the host's `sourceHash`, so moving an opening stales it.

The writer that adds, moves or deletes an opening, or changes a host, cuts and writes the
host in the same write, in its own layer. Readers never cut on load; an evaluating reader
may re-cut in memory when stale. A plain host stores `BodyBase` at its first cut. IFC export
writes `BodyBase` with `IfcOpeningElement`, `IfcRelVoidsElement` and `IfcRelFillsElement`
([ADR 0015](adr/0015-ifc4-export.md)).

### Federation

A party writes derived records and baked nodes only for nodes in its own layer. A type edit
that stales instances owned by other layers leaves them stale in storage; evaluating
readers re-evaluate in memory under the per-file budget and show pending or failed when it
runs out; each owner rebakes at its next save
([ADR 0008](adr/0008-always-baked-geometry.md)).

### Joins

Joins enter evaluation as declared context records and are applied as `clips` on solids,
so `sourceHash` covers them. The existing wall-join module writes STEP and refuses IFC5
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42`), so M3 adds an IFCX-native join
seam that computes join records from both members' declared anchors.

### Diagnostics

`rust/param` diagnostics go to the existing load diagnostics and to the property panel. A
failed evaluation (a boolean failure included) keeps the stored body and shows the
diagnostic; the owning writer may set `ifclite::param::stale` to `failed`. A missing
definition shows baked geometry plus a diagnostic
([ADR 0027](adr/0027-definition-resolution-and-trust.md)).

### What callers learn

- Callers of `rust/param` learn one data shape (definition + values + context) and one
  result shape. They never see STEP, the mesher or composition.
- The IFCX adapter is the only place that knows IFCX keys. Unsettled IFCX alpha details
  (`null` vs `DELETE`, the post-alpha component form) stay there.
- param-runtime is the only place that knows evaluation order, caching and the worker.
- The geometry entry is the only place that knows how procedural records become meshes.

### Leverage

The Rust kernel (extrusions, revolves, sweeps, booleans, half-spaces, profile families, mapped
items) and its cross-architecture determinism pins; IFCX composition with `inherits`
([`composition.ts`](../../../packages/ifcx/src/composition.ts)); the layer model; the
`RemeshClient` worker pattern; GPU instancing (`packages/renderer/src/gpu-instance-pool.ts`),
which IFCX ingest does not use yet; the viewer's grip and property-card patterns; the flow
node graph; the MCP tool surface; `IfcCreator` for STEP output.

## Milestones

Nothing the owner chose is cut; items off the critical path move later. Every milestone
ends with conformance cases, an example file and an ifc-lite demo. Sizes: S, M, L, XL.

| M | Scope | Exit criteria | Size | Main cost driver |
|---|---|---|---|---|
| M0 | Specification and harness. The [M0 specification deliverables](#m0-specification-deliverables). Rust evaluator for expressions, units and errors. Conformance runner. | Rust passes the expression, unit, error and expression-limit suite. Text grammar round-trips every example in [examples/](examples/README.md). libm licence checked (no LGPL). Degraded-boolean policy question handed to M0.5. | L | Language spec breadth; numeric annex and libm pin |
| M0.5 | Vertical slice. One extrude definition, two length inputs, no tables. Thin param-runtime with the evaluator worker client; `rust/param` through wasm; one public extrusion constructor (metres); async shared finalize seam; meshes appended as `MeshData`; rollback covers evaluator failure; stale detection. Measurements: full-reload commit cost through `addIfcxOverlays`, an IFCX load probe, worker round trip. Geometry-entry spike. | Determinism pin on x86_64, arm64 and wasm32. End-to-end numbers, base vs branch (AGENTS.md:84). A `test:wasm-contract` case; `pkg/ifc-lite.d.ts` regenerated; a recorded decision on `rust/python` exposure. Spike report with go/no-go. Performance targets set from the measurements. Degraded-boolean policy decided. | L | wasm surface, worker, finalize refactor, three-architecture pins, new IFCX probe |
| M1a | Core. Definitions, typed values, generated and core schemas, `use`, `element`, materials, `when`/`switch`, geometric types, parameter ids and `ui`, hashes, baked bodies, stale handling, definition resolution and publisher policy, resource profile at load and evaluation. Public constructors for extrude, revolve and sweep. | A definition renders as instances via `loadFile` at `models.size` 1 and N. Stale detection by `inputsHash` without an evaluator. Rust passes the record-level suite for M1a scope. Every limit in [ADR 0026](adr/0026-resource-limits.md) for M1a has a case. Files pass the bSI reference validator offline with inlined schemas. | XL | Breadth of the core and the record suite |
| M1b | Catalog. Tables and data packages, lookup, ports, envelopes, ETIM MC reference definitions for three classes (Q3). Legal review of the output grant (Q5) completes before M1b starts, since these are the first published definitions. | A manufacturer table and a package with property columns render; a package price change stales nothing. Three ETIM MC definitions pass their flex cases. | M | Table and package semantics; ETIM mapping |
| M1c | Runtime and collab. Binding graph, cache, CRDT transport, deletion of collab `parametric.ts` and `determinism.ts` with changeset and API snapshot, IFCX instancing work item, incremental IFCX recompose if M0.5 showed full reload misses its target. | A parameter edit merges across two collab peers. Equal body keys upload once. Commit cost meets the M0.5 target. | L | Incremental recompose and instancing in ingest |
| M1d | IFC4 and IFC4.3 export in sibling modules beside `IfcCreator`; viewer flex panel. | Exports open in two third-party viewers with specific types, maps only for shared bodies, `IfcxParam_Values`, library references, constituent sets and deterministic GlobalIds. | L | `IfcCreator` gaps: triangulated bodies, types, maps, library references, mirrored placement, keyed GUIDs |
| M2 | Hosted openings. Parent-relation hosting, `BodyBase`/`Body` cutting by the writer, datums, voids, authored 2D, grips. | A door placed in a plain IFCX wall cuts it, re-cuts on move and wall thickness change, and exports uncut with openings. Plan symbol from authored 2D ops. | XL | Mesh-operand booleans and the re-cut writer |
| M3 | Linear systems and joins. Path inputs, `sweepLayers`, profile sets, join records, IFCX-native join seam. | Wall and railing along a polyline; L and T joins resolve inside evaluation; `sourceHash` changes when a neighbour does. | L | Clip seam and joins |
| M4 | Generative assemblies. `repeat` over `element`, `range`/`map`, key-derived identity; curtain wall, stair, stud frame. Wasm v2 decision. | Data on a generated panel survives a count change. `param-ts` at record-level parity over the whole suite. Wasm v2 threat model written; decision on the v2 profile. | L | Identity rules and generative cases; second evaluator parity |
| M5 | Distribution and interop. Static index, upgrade tool with migrations, yank reasons, IFC2x3 export, flow round trip, MCP tools with publish confirmation, host exchange contract, IFC type recovery, 2D extent lint. Signing (v1.1). | A definition published, pinned, upgraded and migrated across two versions. A host exchange document validates and loads as a definition with baked types. IFC2x3 export opens in a third-party viewer with stated losses. | XL | Index, migrations, importers |
| M6 | Proposal to buildingSMART: spec, suite, two implementations, namespace rename migration. | Submitted through the route the owner picks (Q1). | M | Non-engineering: process and review |

### Geometry entry spike

M0.5 tries pieces 2 and 3 of the STEP-free entry on two cases: a box minus a box through
mesh operands, and one half-space clip. Go: both run without a decoder and pass the
determinism pins; M2 and M3 build on them. No-go: M2 and M3 lower procedural records to IFC
entities and use the existing STEP re-mesh path for cuts and clips until the decoder-free
entry exists. The no-go path is slower and keeps a STEP detour, but no milestone stops.

### M0 specification deliverables

Each closes a gap the second-implementer review found; the sketch shows the shape, M0 writes
the text and vectors.

1. **Wire schema and text grammar.** A versioned, discriminated schema for definition
   documents: required and optional keys, unknown fields, which fields take expressions and
   which only literals, literal wrapping, mixed literal and expression tuples. The text
   grammar: lexing, escapes (including a string that begins with `=`), precedence,
   associativity, member paths, lists, records, lambdas, and one AST lowering per
   production.
2. **Type and numeric annex.** A closed type and operator signature matrix (mixed
   arithmetic and comparison, branch unification, dimensional exponents, integer overflow,
   floor division, typed collections, errors). The unit registry and factor table, decimal
   syntax, ties-to-even conversion, accepted spellings. Angle conversion both ways. Trig
   argument reduction, domain, pole, subnormal and sign rules, `atan2` quadrants, each
   helper's arithmetic order. Input and output bit vectors.
3. **Builtin catalogue.** Overloads, Unicode normalisation points, `lookup` metric, ties,
   range endpoints and misses, `format` grammar, `roundTo` validation, `approx` tolerance
   semantics, empty `sum`, `map` closure typing, golden boundary vectors.
4. **Value and binding resolution table.** Own versus inherited scope checks,
   multi-inheritance conflicts, missing, null and unknown values, precedence of defaults,
   rows and overrides, no-row and ambiguous-row behaviour, range endpoints and step origin,
   host class tests, output versus attribute fallback, optional bindings, migration order
   and map misses, with error codes and a loadable fixture bundle.
5. **Evaluation order and diagnostics.** One typed DAG across derived values, datums, ops
   and bindings; cross-domain cycle rejection; static branch validation; canonical order;
   stable error codes and field paths; which errors are fatal; no partial writes.
6. **Op catalogue.** Input and output schema for every v1 op, defaults, id uniqueness and
   forward references, `of` semantics, switch exhaustiveness, invalid profile bounds,
   material defaults, traversal order and lowering pseudocode.
7. **Transform equations.** Basis normalisation versus rejection, tolerances, composition
   order, matrix convention, reflection and winding per record kind, 2D view frames, datum
   rebasing, with origin-only, rotated nesting and mirrored-use vectors.
8. **Identity fixtures.** Canonical name bytes for child paths and GlobalIds, with nested,
   skipped and mirrored child cases.
9. **Hash preimages.** Exact objects and bytes for both digests, `inputsHash`,
   `sourceHash`, `outputDigest` and the body key, with vectors for a label-only repin,
   defaults, inherited values, nested versions and bake profiles.
10. **Procedural record schema.** Versioned records with golden bytes; the stored bake
    projection that `outputDigest` hashes.
11. **Host cut fixtures.** Placement-only overlay, move and reparent cases with expected
    cut lists and hashes.
12. **Worked example vectors.** Expected records, overlap and material partition, and
    below and above cut-height cases for the window.
13. **Resource weights.** The weight and counter table, the static recurrence over
    expressions, ops and expansion, runtime meters, error codes and boundary vectors.

Class-specific parts follow in their milestones: tables and ports (M1b), 2D and datums
(M2), paths, joins and the `profileSet` encoding (M3), generative identity (M4).

## Performance

There are no numbers yet. IFCX has no load probe (`scripts/perf/probe.sh` drives STEP
loads), and the fixtures the existing probes use are STEP. M0.5 builds an IFCX probe,
measures the cases below end to end, base vs branch (AGENTS.md:84), and sets the targets.
Until then no row is a commitment.

| Case | What is measured | Target |
|---|---|---|
| Load a file with 10k instances, hashes current | `inputsHash` checks plus normal IFCX load; no evaluation | set after M0.5 |
| Load the same file with every body stale | Occurrence work (resolve, hash) per instance, and shared meshing per distinct body key, budgeted separately | set after M0.5 |
| Grip drag on one instance | Preview evaluation outside composition, per update | set after M0.5 |
| Commit after a drag | Layer write plus today's full reload through `addIfcxOverlays` | set after M0.5; M1c adds incremental recompose if missed |
| Type edit affecting 10k instances | Re-evaluation scheduled by param-runtime with visible progress | set after M0.5 |

Instances with equal body keys share one baked node. Uploading shared bodies once as GPU
instances needs an IFCX instancing work item (M1c): IFCX ingest converts flat meshes per
occurrence today (`viewerModelIngest.ts:139-160`).

## Risks

| Risk | Mitigation |
|---|---|
| The STEP-free entry is larger than it looks (decoder-bound booleans, file units, `pub(crate)` constructors). | M0.5 spike with a stated no-go path; perf verdict and determinism re-pins on every PR there (AGENTS.md:79, :83). |
| Every layer commit reloads the whole model. | Measured in M0.5; incremental recompose in M1c if needed. |
| Bit-exact scalars need one libm in two languages. | Pinned correctly-rounded functions (candidate CORE-MATH, MIT), radians, few functions in v1. |
| The declarative core cannot express real stairs or curtain walls. | M4 is the proving ground; Wasm profile designed but shipped only if M4 shows the need. |
| IFCX alpha keeps changing. | All IFCX keys behind one adapter; publisher prefix now, rename on adoption. |
| Untrusted definitions exhaust memory or CPU, or trigger network fetches. | Resource profile with per-file budgets ([0026](adr/0026-resource-limits.md)); offline-first resolution, digest pins ([0027](adr/0027-definition-resolution-and-trust.md)). |
| Baked geometry disagrees with its inputs (bug or tampering). | `outputDigest` checked at ingest; hashes prove consistency only; verification is local re-evaluation ([0008](adr/0008-always-baked-geometry.md)). |
| Generated child identity breaks downstream data. | UUIDv5 paths in a fixed namespace ([0012](adr/0012-bounded-iteration-and-generated-identity.md)) and identity fixtures. |
| A second kernel appears in TS. | Collab `parametric.ts` deleted in M1c; one geometry kernel. |
| Manufacturers reject the licence terms. | Fixed output grant, legal review before M1b (Q5). |
| Nobody else implements it. | `param-ts` by a different author (Q4); publish the suite early; invite IfcOpenShell. |

## Open questions for the owner

- Q1. Route into buildingSMART: which Room, which sponsor, which IPR route.
- Q2. Under what licence the spec text itself is published.
- Q3. Which three ETIM MC classes go first in M1b?
- Q4. Who writes the independent TypeScript evaluator (`param-ts`)?
- Q5. Legal review of the fixed output grant in
  [ADR 0028](adr/0028-licence-and-output-grant.md): who, and by when.

### Ruled, awaiting owner review

The review director ruled on these; the owner has not ratified them.

- Namespace `ifclite::param::`, renamed on adoption (former O1;
  [ADR 0002](adr/0002-ifcx-extension-namespace.md)).
- Authored 2D symbols per view (former O4;
  [ADR 0022](adr/0022-2d-symbols-and-representations.md)).
- SPDX licence plus fixed output grant (former O5;
  [ADR 0028](adr/0028-licence-and-output-grant.md)).
- `definitionKey` derived from the definition id; core and generated schemas inlined
  ([ADR 0002](adr/0002-ifcx-extension-namespace.md)).
- Radians as the angle base; the degree-native base dropped
  ([ADR 0005](adr/0005-units-in-type-system.md)).
- Derived record hashed, only the mesh payload excluded
  ([ADR 0008](adr/0008-always-baked-geometry.md)).
- Federation: owners rebake only their own layers
  ([ADR 0008](adr/0008-always-baked-geometry.md)).
- `BodyBase`/`Body` cutting by the writer; IFC export of uncut hosts
  ([ADR 0011](adr/0011-object-interface-anchors-ports-voids.md),
  [ADR 0015](adr/0015-ifc4-export.md)).
- Milestone split M1a to M1d, `param-ts` parity moved to M4, IFC2x3 export to M5.
