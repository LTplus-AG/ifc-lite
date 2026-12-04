# ifcx-param plan

Status: proposed. Decisions are in [adr/](adr/README.md); this document ties them into one
plan. The [spec sketch](spec-sketch.md) fixes names and rules on worked examples; full
example objects are in [examples/](examples/README.md). Research is in
[research/](research/). Review rounds are recorded in [hillclimb.md](hillclimb.md).

These documents are a design. The normative grammar, operator and unit tables, op
catalogue, hash byte vectors, record schemas and conformance vectors are written in M0
([M0 specification deliverables](#m0-specification-deliverables)).

## Problem

Parametric building content is locked into one authoring tool per format. A manufacturer
maintains the same product as `.rfa`, `.gsm`, `.dwg` and SketchUp files. Revit content only
upgrades forward, so it is re-saved as host versions change; research found no survey of
what this costs ([research 07](research/07-ecosystem-runtime.md)). When that content reaches
IFC, the parametric intent is gone: Revit, Archicad, Allplan and BricsCAD all export
evaluated geometry plus flat property sets ([01](research/01-revit-families.md),
[02](research/02-gdl-pythonparts.md), [03](research/03-bricscad-autocad.md)). STEP
parametric exchange (Parts 55, 108, 111) never reached production because it moved
construction history and constraints between different kernels and solvers
([04](research/04-catia-mcad-codecad.md)). IFC has parametric-looking entities
(`IfcPropertyDependencyRelationship`, bSDD dynamic properties) with no executable semantics
([05](research/05-ifcx-ifc-parametrics.md)).

## Releases

One specification, released in stages. Each release gets its own conformance suite subset
and is announced when its last milestone exits.

| Release | Scope | Milestones |
|---|---|---|
| **v1.0** | Catalog products: definitions, typed values, tables and data packages, ports, envelopes, materials, nested `use`, `element`, hashes, baked geometry, resolution and trust, resource profile, IFC4 and IFC4.3 export. **This is the release that is announced.** | M0, M0.5, M1a to M1d |
| v1.1 | Hosted openings: host context, voids, `BodyBase`/`Body` cutting, keyed children, authored 2D, datums | M2 |
| v1.2 | Layered and linear systems: paths, layer sets, profile sets, joins | M3 |
| v1.3 | Generative assemblies: nested `repeat` over `element`, stairs, railings, curtain walls | M4 |

M5 items ship with the first release that needs them. Signing ships with the distribution
work (M5), after v1.0. The buildingSMART proposal (M6) waits for the
[evidence gate](#buildingsmart-proposal-gate). Material for v1.2 and v1.3 is design
direction and draft examples, not specified further until those releases are planned
([spec sketch](spec-sketch.md#releases)).

## Prior art and incumbents

**ISO 16757** (Data structures for electronic product catalogues for building services) is
the closest standard. Part 1 (2015) defines product class and catalogue metamodels and
dependent properties with computational functions. Part 2 (2016, geometry) models product
shapes, symbolic shapes, functional spaces, surfaces and ports, and derives variant
geometry from a generic parametric CSG model
([ISO 16757-2](https://www.iso.org/standard/62080.html)). Part 5 (2025, exchange format)
covers exchange through IFC and EN 17549-2, including parametric geometry and generating IFC
geometry for selected variants ([ISO 16757-5](https://www.iso.org/standard/85071.html)).
It descends from **VDI 3805**, a German guideline series for building services product data
exchange with a manufacturer-neutral dataset format per product group
([VDI 3805 Blatt 1, 2022](https://www.dinmedia.de/de/technische-regel/vdi-3805-blatt-1/350219035)).
Manufacturers publish VDI 3805 datasets today, for example
[TROX](https://www.trox.de/bim/daten-nach-vdi-3805-c84ad7a7428039d9.pdf).

**CADENAS** (PARTsolutions, 3Dfindit) offers manufacturers ETIM MC conformant BIM models
generated from their ETIM-classified product data, published to their own site, 3Dfindit
and plug-ins for Revit, Archicad, Allplan, SketchUp and Tekla
([CADENAS on ETIM MC](https://cadenas.de/es/news/implement-etim-modeling-classes-mc-with-cadenas)).
ETIM Deutschland and CADENAS announced a manufacturer-neutral BIM library based on ETIM MC
([cooperation](https://www.cadenas.de/it/news/etim-deutschland-and-cadenas-will-jointly-provide-bim-data-for-etim-mc)).
Prices are not public; whether CADENAS charges per format is unverified.

These incumbents own building services catalogues, the domain where ETIM MC content and the
v1.0 pipe-elbow example sit. A manufacturer already on VDI 3805 or CADENAS would publish
ifcx-param too only for what they lack: one open text format that any tool can evaluate
(including in a browser) under a specified expression language and a public conformance
suite, IFCX-native storage, and no dependency on one vendor's platform. ifcx-param does not
replace ISO 16757 data: an ISO 16757 importer is a candidate beside ETIM MC
([ADR 0018](adr/0018-importers.md)). Owner question Q3 weighs product classes these
incumbents cover less, such as sanitary and architectural products; which classes those are
is unverified.

**ISO 23387** (data templates for construction objects; 2nd edition 2025) defines data
template structure and links to IFC classes and dictionaries under ISO 12006-3; it supplies
no geometry. Parameter URIs ([ADR 0024](adr/0024-parameter-identity-labels-ui.md)) can point
at properties defined through such templates. Titles, editions and scope were checked
against public catalogue and vendor pages, not the standard texts.

## Adopters

No public client is a credible early adopter: none will specify a format with one
implementation. The plan targets three groups, in this order.

| Adopter | What they gain | What blocks them |
|---|---|---|
| A manufacturer that already holds ETIM MC data in a 2BA or similar national feed (NL/DE building services) | Existing MC values become browser-viewable IFCX objects and IFC4 types with no CAD authoring; attribution travels in the data | CADENAS already sells this; no native Revit or Archicad output until a host add-in exists |
| Bonsai/IfcOpenShell | A portable form for the parameters it keeps next to baked geometry (reported on the OSArch forum: [1](https://community.osarch.org/discussion/comment/26910/), [2](https://community.osarch.org/discussion/comment/24127/); not re-read) | A Rust/wasm evaluator inside the ifc-lite monorepo for a Python-first tool; a maintainer's public doubt that IFC will define parametric rules beyond standard cases ([research 05](research/05-ifcx-ifc-parametrics.md)) |
| A content platform or national library, later (about a year after v1.0) | One neutral master instead of per-format maintenance | Platforms sell per-format maintenance, so their incentive runs the other way |

Answers: the evaluator and suite are published as standalone packages
([Modules](#modules)); IfcOpenShell is asked for review at M0, not invited after the fact.

**Manufacturer value proposition.** One master per product with many outputs: IFCX with
baked geometry, IFC4 types, and native host objects where an add-in exists. Lighter files,
since occurrences share bodies. Catalog changes (price, article number) never touch a
definition or a geometry hash. Attribution inside the data: `manufacturer` and `uri`, and
`articleNumber` where the catalog row has one, are mandatory catalog fields that survive
export
([spec sketch](spec-sketch.md#tables-and-data-packages),
[ADR 0015](adr/0015-ifc4-export.md)). In return the manufacturer accepts public definition
logic, an irrevocable output grant ([ADR 0028](adr/0028-licence-and-output-grant.md)) and
no telemetry.

**Host add-ins** (Revit, Archicad) are an external dependency, maintained outside this
repository; contact: the owner. This standard defines only the open host exchange contract
([ADR 0018](adr/0018-importers.md)); a draft schema of it is published at M1b.

## Goals

1. One open, text-based definition format any tool can read, diff, evaluate and validate.
2. The same result in every conforming implementation: no solver, no ambient context, no
   code in the core. Scalar and record outputs are bit-exact; meshes agree within a
   tolerance the verifier chooses.
3. Works with IFCX composition as it is: types and instances through `inherits`, overrides
   through layers, evaluated geometry always present for readers that do not evaluate.
4. Covers four object classes, one per release: catalog products (v1.0), hosted openings
   (v1.1), layered and linear systems (v1.2), generative assemblies (v1.3).
5. Content authors work without writing coordinates: materials, nested definitions and
   conditional geometry in v1.0; datums and authored 2D symbols in v1.1.
6. Versioned content: instances pin exact versions and digests; upgrades are explicit.
7. Bounded loading of untrusted files: aggregate intake caps, offline-first resolution,
   digest checks and a normative resource profile. v1.0 is unsigned and makes only the
   claims in [ADR 0027](adr/0027-definition-resolution-and-trust.md).
8. Open by test: a second evaluator passes the suite down to procedural records.
9. Lossy but useful export to IFC4 and IFC4.3 (v1.0) and IFC2x3 (M5): typed types, mapped
   geometry where occurrences share a body, materials, a parameter property set, catalog
   fields and a library reference back to the definition.

## Outcomes

Reviewed at every milestone exit. Engineering exit criteria say a milestone is done; these
say whether the project works.

1. **Publishers.** Definitions published by parties other than ifc-lite: at least 50 from
   at least 3 publishers before the bSI proposal.
2. **Implementers.** At least one implementation not written by ifc-lite contributors
   passes the catalog suite before the bSI proposal (target: Bonsai/IfcOpenShell).
3. **Coverage.** Share of the 20 highest-volume ETIM MC classes in the chosen domain that
   v1.0 expresses without workarounds, measured by flex cases. Target 80%.
4. **Export acceptance.** Every published definition's IFC4 export passes the bSI
   validation service and opens with correct types in three named tools, one of them Revit
   or Archicad, with no manual fixes.
5. **Author cost.** Median hours for a content author to produce a conformant catalog
   definition from an MC data sheet, measured with at least 3 external authors, against
   their current `.rfa` time.

## Non-goals

- Exchanging construction history or constraint systems between kernels.
- A constraint solver, in evaluation or in authoring
  ([ADR 0003](adr/0003-declarative-core-no-solver.md)). Datums are sugar over the expression
  graph ([ADR 0023](adr/0023-datums-authoring-without-solver.md)).
- Executable code in definitions. A sandboxed Wasm profile is reserved for v2.
- Parsing or writing `.rfa`, `.gsm` or any other proprietary file, ever.
- Host add-in code in this repository.
- Confidential definition logic. Definitions are public by design
  ([ADR 0028](adr/0028-licence-and-output-grant.md)).
- Telemetry of any kind in the standard.
- Option and design-variant management for whole projects. That belongs to IFCX.
- Exact-CAD maths or an OpenUSD runtime dependency.

## Decisions at a glance

Status values: `accepted` is an owner decision from the design interview, unchanged since;
`proposed` was added or changed in a review round and awaits owner review;
`superseded by NNNN` keeps the file and points to its replacement. A review ruling is not
owner ratification. Release is the first release a decision applies to.

| # | Decision | Release | Status |
|---|---|---|---|
| [0001](adr/0001-record-decisions-in-madr.md) | Record ifcx-param decisions as MADR 4 | all | accepted |
| [0002](adr/0002-ifcx-extension-namespace.md) | Optional IFCX extension under `ifclite::param::`; `definitionKey` derived from the id; every schema inlined, stock ones included | v1.0 | proposed |
| [0003](adr/0003-declarative-core-no-solver.md) | Declarative core, no solver; datums for authoring; Wasm reserved for v2 behind a threat model | v1.0 | proposed |
| [0004](adr/0004-expression-language.md) | Typed, total expression language; `=`-prefixed text for authoring, one-shape AST as canonical form | v1.0 | proposed |
| [0005](adr/0005-units-in-type-system.md) | Units in the type system; exact-rational literal factors; SI and radians in storage and evaluation | v1.0 | proposed |
| [0006](adr/0006-numeric-determinism.md) | Bit-exact scalars and records with a pinned libm; meshes compared within a verifier-chosen tolerance | v1.0 | proposed |
| [0007](adr/0007-geometry-ops-emit-procedural-tier.md) | Geometry ops emit procedural records; meshing through the public decoder-free kernel API | v1.0 | proposed |
| [0008](adr/0008-always-baked-geometry.md) | Always baked; `inputsHash`, `sourceHash`, per-representation `outputDigest`; payloads hashed as layer data; content paths from `outputDigest` | v1.0 | proposed |
| [0009](adr/0009-types-instances-and-variant-tables.md) | Types and instances via `inherits`; one key per parameter; typed tables, data packages, catalog fields | v1.0 | proposed |
| [0010](adr/0010-context-through-declared-inputs.md) | Context through declared inputs; host from the parent; interface outputs; joins; `handedness` | v1.1 | proposed |
| [0011](adr/0011-object-interface-anchors-ports-voids.md) | Object interface: anchors, outputs, ports, voids, envelopes; `BodyBase`/`Body` cutting | v1.0 | proposed |
| [0012](adr/0012-bounded-iteration-and-generated-identity.md) | Bounded iteration; UUIDv5 child paths in a fixed namespace | v1.0 | proposed |
| [0013](adr/0013-versioning-and-distribution.md) | Exact version + digest, explicit upgrade, row migrations, yank reasons and their offline limit | v1.0 | proposed |
| [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring; evaluator worker client, shared finalize seam, public geometry API, degrade on failure | v1.0 | proposed |
| [0015](adr/0015-ifc4-export.md) | IFC4/IFC4.3 export (IFC2x3 at M5): per-schema mapping, maps only for shared bodies, catalog fields kept, uncut hosts with openings | v1.0 | proposed |
| [0016](adr/0016-conformance-and-second-implementation.md) | Record-level conformance bit-exact; independent TS evaluator at parity by M4 | v1.0 | proposed |
| [0017](adr/0017-authoring-surfaces.md) | Authoring surfaces round-trip through the stored form; MCP publish needs a human | v1.0 | proposed |
| [0018](adr/0018-importers.md) | Importers: ETIM MC, IFC type recovery, the open host exchange contract with parsed formulas | v1.0 | proposed |
| [0019](adr/0019-nested-definitions-and-slots.md) | Nested definitions through `use`, typed slots, `shared` flag | v1.0 | proposed |
| [0020](adr/0020-child-elements.md) | `element` op declares child IFCX elements | v1.0 | proposed |
| [0021](adr/0021-materials-and-layer-sets.md) | Material slots, layer sets, profile sets, join clips | v1.0 | proposed |
| [0022](adr/0022-2d-symbols-and-representations.md) | Authored 2D symbols per view, derived sections optional | v1.1 | proposed |
| [0023](adr/0023-datums-authoring-without-solver.md) | Datums in named frames: authoring without a solver | v1.1 | proposed |
| [0024](adr/0024-parameter-identity-labels-ui.md) | Stable parameter ids, labels, dictionary URIs, `ui` block; document and evaluation digests | v1.0 | proposed |
| [0025](adr/0025-geometric-types-and-transforms.md) | Geometric types, rigid frames, mirror with defined handedness | v1.0 | proposed |
| [0026](adr/0026-resource-limits.md) | Normative resource profile; semantic counters apart from implementation watchdogs | v1.0 | proposed |
| [0027](adr/0027-definition-resolution-and-trust.md) | Offline-first resolution by digest; publisher names are claims; pins provisioned outside model data | v1.0 | proposed |
| [0028](adr/0028-licence-and-output-grant.md) | SPDX licence plus a mandatory fixed output grant across dependencies | v1.0 | proposed |
| [0029](adr/0029-runtime-ownership-and-performance.md) | param-runtime owns bindings, order, cache and dispatch; targets set after M0.5 | v1.0 | proposed |

Where an ADR covers features of several releases, its `**Release:**` line says which part
comes when.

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
  rust/geometry: existing public decoder-free API → mesh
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
  tables, iteration bounds, migrations, the resource profile
  ([ADR 0026](adr/0026-resource-limits.md)) and every ifcx-param hash
  ([ADR 0008](adr/0008-always-baked-geometry.md)). Small interface: resolve, evaluate,
  migrate. Exposed through `@ifc-lite/wasm` like the other Rust modules, and added to the
  perf-sensitive paths (AGENTS.md:83). The evaluator and the conformance suite are also
  published standalone, as a crate, an npm package and a Python wheel with their own
  licence and semver, so an external implementer or a Python tool can use the reference
  evaluator without adopting ifc-lite's build.
- **Geometry through the public decoder-free API of `rust/geometry`.** `rust/param` calls
  what the crate already exports and tests: `extrude_profile` (`rust/geometry/src/lib.rs:243`)
  over `Profile2D` (`lib.rs:276`); `ClippingProcessor::subtract_mesh` and `clip_mesh`
  (`lib.rs:235`, `csg/mod.rs:295`, `:438`); the kernel's `subtract`
  (`kernel/mesh_bridge.rs:162`). Property tests cover them
  (`tests/csg_property_test.rs:431`, `:635`). The program constructors stay crate-private
  (`program/mod.rs:9-10`); this plan does not open them. `rust/param` passes metres and
  `nalgebra` types. `revolve` (the v1.0 elbow) has no decoder-free entry; it needs no
  boolean, so `rust/param` tessellates it directly under the segment-count rules
  ([ADR 0007](adr/0007-geometry-ops-emit-procedural-tier.md)). That is unproven until M0.
  An op the public API cannot serve is deferred to the release that needs it. There is no
  STEP fallback: the STEP re-mesh path refuses IFCX stores
  (`apps/viewer/src/lib/remesh/remesh-service.ts:296`). Layer sets (v1.2) evaluate as one
  sweep per layer, not through the STEP layer slicer
  ([ADR 0021](adr/0021-materials-and-layer-sets.md)).
- **`packages/param-runtime`** (new, deep). Owns the binding graph, re-evaluation order,
  a cache keyed by the body key, the evaluator worker client, and grip preview and commit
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
  compares `inputsHash` only, computed by `packages/ifcx/src/param/inputs-hash.ts`
  (proposed). Loaders that inject none show baked geometry: `packages/mcp/src/loader.ts:98`,
  `packages/clash/src/adapters/ifcx.ts:88` and
  `apps/viewer/src/lib/collab/room-reconstruct.ts:141`.
- **IFCX adapter in `packages/ifcx`** (shallow on purpose). Maps `ifclite::param::*` keys
  to and from the runtime's data shape. Nothing else.
- **One evaluation seam** in a shared finalize step. There are three composition entry
  points. `parseIfcx` (`packages/ifcx/src/index.ts:137`) composes with `composeIfcx` (:164)
  and repeats the extraction phases inline (:168-195, scene at :181). `parseFederatedIfcx`
  (:460) and `addIfcxOverlay` (:629) compose with `composeFederated` (:511, :667) and end in
  `finalizeFederatedResult` (:537, scene at :564), which is synchronous. M0.5 extracts one
  async finalize that all three call and puts the seam there: after composition, before
  `extractImportedScene`. Evaluated meshes are appended as `MeshData` beside the extracted
  scene, not re-encoded as `usd::usdgeom::mesh` nodes, which would convert twice. Baked
  nodes whose instance was re-evaluated are dropped from the composed map before
  extraction, since `rust/imported-geometry/src/graph.rs:262` would otherwise extract them
  and the object would render twice. An evaluator failure degrades to the stored baked body
  plus a diagnostic; nothing is rolled back. `addIfcxOverlay` keeps its rollback (:689-690)
  for composition errors only, and its finalize call becomes `return await` (:682) so an
  async rejection still reaches that `catch`. Tested at `models.size` 1 and N (AGENTS.md:67).
- **How the viewer loads layers today.** The viewer never calls `addIfcxOverlay`; only
  `packages/parser/src/index.ts:99` re-exports it. A layer commit goes through
  `addIfcxOverlays` (`apps/viewer/src/hooks/useIfcFederation.ts:415`, called from
  `apps/viewer/src/lib/layers/draft-workflow.ts:27`), which re-runs `loadFile` as a primary
  reset with the whole stack (`useIfcFederation.ts:476`). `loadFile` composes through
  `composeIfcxViewerModel` (`useIfcLoader.ts:1002`,
  `apps/viewer/src/hooks/ingest/federatedIfcxComposition.ts:34-40`), which calls
  `parseFederatedIfcx`. So every layer commit re-parses, recomposes and re-uploads the
  model. M0 measures that cost on an existing IFCX stack; if it misses the target set at
  M0.5, M1c adds an incremental IFCX recompose module.
- **Layer hashing and bake**. Per [ADR 0008](adr/0008-always-baked-geometry.md): derived
  records, `baked` markers and mesh payloads are ordinary hashed layer data, so canonical
  layer hashing (`packages/ifcx/src/canonical.ts`) is unchanged. A baked node's path is
  UUIDv5 over `"baked/" + outputDigest`. One verifier, `checkBakedNodes` (proposed, in
  `packages/ifcx`), runs at the four registry and store sites ADR 0008 names.
  `BAKE_STRIPPED_PREFIXES` (`packages/ifcx/src/bake.ts:28`) is unchanged. `bakeLayers`
  resolves `inherits` into plain attributes (`materializeNode`, `bake.ts:86`); a
  param-aware bake keeps the type node and the instance's `inherits`.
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
- **Collab and merge**. Parameter values are ordinary attributes, one key per parameter, in
  the per-entity `attributes` map (`packages/collab/src/doc/schema.ts:61`). Concurrent edits
  to different parameters merge; the same parameter is last-writer-wins. Derived records
  never conflict: a merge that changes a node's inputs drops its derived record and marks
  it stale. The rule lands beside the existing skip of ifc-lite's own derived key
  (`packages/merge/src/component-state.ts:257`), which `ifclite::param::derived` does not
  match today. Publish scopes come from the last key segment
  (`packages/cli/src/commands/layer-publish.ts:92-95`), so a rebake asks for
  `model.mutate:derived` and `model.mutate:mesh`. Scope rule: a writer allowed to edit a
  node's parameters holds those two scopes for that node and its baked children, and no
  more. Baked output does not ride the CRDT: the
  seed strips mesh payloads (`packages/collab/src/snapshot/from-ifcx.ts:160-166`), the Y.Doc
  holds geometry references only (`packages/collab/src/doc/geometry.ts:4-10`), and each peer
  regenerates through param-runtime or fetches by `outputDigest`.
  `packages/collab/src/geometry/parametric.ts` is a second TS mesher whose only importers
  are its test and `geometry/determinism.ts`. Both files are deleted in M1c with no
  replacement, together with the orphaned `'parametric'` member of `GeometryType`
  (`collab/src/doc/geometry.ts:16`). They are public through
  `packages/collab/src/geometry/index.ts:8-9`, so removal carries a changeset and an update
  of `scripts/api-surface.json` (AGENTS.md:110). `geometry/csg.ts` stays.
- **Authoring surfaces**. Text form, flow geometry nodes, viewer flex panel and grips, MCP
  tools. All read and write the stored form; none is a source of truth.

### Hosted openings and who cuts the host

*Release: v1.1.*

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

A writer with write authority over the host's layer cuts and writes the host in the same
write as the opening change. A writer without it writes only the opening; the host is then
*cut pending*, which any reader detects because a composed `Void` child is missing from the
host's `cuts` stamp. Evaluating readers cut in memory under budget; any party with write
authority on the host's layer rebakes at its next save. `Body` is authoritative for display,
clash and net quantities; `BodyBase` serves only re-cutting, gross quantities and the export
base. `BodyBase` is written only by an evaluator or a writer that knows the geometry is
uncut; otherwise the host carries `baseKnown: false` and removing an opening is refused.
v1.1 restricts hosted placements to upright hosts. IFC export writes `BodyBase` with
`IfcOpeningElement`, `IfcRelVoidsElement` and `IfcRelFillsElement`, and refuses a cut
pending host ([ADR 0015](adr/0015-ifc4-export.md)).

### Federation

A party writes derived records and baked nodes only for nodes in its own layer. A type edit
that stales instances owned by other layers leaves them stale in storage; evaluating
readers re-evaluate in memory under the per-file budget and show pending or failed when it
runs out; each owner rebakes at its next save
([ADR 0008](adr/0008-always-baked-geometry.md)).

### Joins

*Release: v1.2.*

Joins enter evaluation as declared context records and are applied as `clips` on solids,
so `sourceHash` covers them. The existing wall-join module writes STEP and refuses IFC5
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42`), so M3 adds an IFCX-native join
seam. Which anchors establish a branch-to-interior (T) join is unresolved
([spec sketch](spec-sketch.md#layer-set-and-join-clips)).

### Diagnostics

`rust/param` diagnostics go to the existing load diagnostics and to the property panel. A
failed evaluation (a boolean failure included) keeps the stored body and shows the
diagnostic; the owning writer may set `ifclite::param::stale` to `failed`. A missing or
unpinned definition shows baked geometry plus a diagnostic
([ADR 0027](adr/0027-definition-resolution-and-trust.md)).

### What callers learn

- Callers of `rust/param` learn one data shape (definition + values + context) and one
  result shape. They never see STEP, the mesher or composition.
- The IFCX adapter is the only place that knows IFCX keys. Unsettled IFCX alpha details
  (`null` vs `DELETE`, the post-alpha component form) stay there.
- param-runtime is the only place that knows evaluation order, caching and the worker.
- `rust/param` is the only place that turns procedural records into calls on the geometry
  API.

### Leverage

The Rust kernel's public decoder-free API (extrusion, mesh subtraction, plane clips) and its
cross-architecture determinism pins; IFCX composition with `inherits`
([`composition.ts`](../../../packages/ifcx/src/composition.ts)); the layer model; the
`RemeshClient` worker pattern; GPU instancing (`packages/renderer/src/gpu-instance-pool.ts`),
which IFCX ingest does not use yet; the viewer's grip and property-card patterns; the flow
node graph; the MCP tool surface; `IfcCreator` for STEP output.

## Milestones

Every milestone ends with conformance cases, an example file and an ifc-lite demo. Sizes:
S, M, L, XL, re-estimated for the v1.0 cut. Calendar and staffing are owner question Q6;
none is assumed here.

| M | Release | Scope | Exit criteria | Size | Main cost driver |
|---|---|---|---|---|---|
| M0 | v1.0 | Specification and harness: the [M0 specification deliverables](#m0-specification-deliverables); Rust evaluator for expressions, units and errors; conformance runner. Cheap risk reducers: commit cost through `addIfcxOverlays` measured on an existing IFCX stack; a wasm32 determinism check of `extrude_profile`, `subtract_mesh` and `clip_mesh` plus a prototype revolve tessellation, against native output; a TS test that two different payloads at one body key get different baked paths. A review request to IfcOpenShell. | Rust passes the expression, unit, error and expression-limit suite. Text grammar round-trips every v1.0 example. libm licence checked (no LGPL). The wasm32 check report says which ops the public API serves; ops it cannot serve move to the release that needs them. Commit cost recorded. Degraded-boolean policy question handed to M0.5. | L | Language spec breadth; numeric annex and libm pin |
| M0.5 | v1.0 | Vertical slice: one extrude definition, two length inputs, no tables. Delivered as the [ordered PR list](#m05-pull-requests). Informal engagement with the IFC5 task group, showing the slice. | Every PR passes its gates. Determinism pins on x86_64, arm64 and wasm32. IFCX load probe numbers, base vs branch (AGENTS.md:85). Performance targets set from the measurements. Degraded-boolean policy decided. | M | wasm surface, worker, finalize refactor |
| M1a | v1.0 | Core: definitions, typed values, generated and core schemas, `use`, `element`, materials, `when`/`switch`, geometric types, parameter ids and `ui`, hashes, baked bodies, stale handling, `checkBakedNodes`, resolution and trust policy, resource profile at intake, load and evaluation. Revolve tessellation in `rust/param`. ifc-lite work items: MEP type classes recognised as types (`packages/data/src/types.ts`); geometry on IFCX type nodes suppressed; parameter values surfaced as properties (`packages/ifcx/src/property-extractor.ts:165` skips every `ifclite::` key today). | A definition renders as instances via `loadFile` at `models.size` 1 and N. Stale detection by `inputsHash` without an evaluator. Rust passes the record-level suite for M1a scope. Every limit in [ADR 0026](adr/0026-resource-limits.md) for M1a has a case. Example files pass the bSI reference validator (single-file load, inlined schemas) with zero errors. `catalog-products.ifcx` shows `DefinesByType` links in ifc-lite. | 2 × XL | Breadth of the core and the record suite |
| M1b | v1.0 | Catalog: tables and data packages, `lookup`, ports, envelopes, catalog fields, ETIM MC reference definitions for three classes (Q3). Draft JSON schema of the host exchange contract. Legal review of the output grant (Q5) completes first, since these are the first published definitions. | A manufacturer table and a catalog package render; a package price change repins type nodes and changes no definition pin or hash. Three ETIM MC definitions pass their flex cases. Contract schema draft published. | L | Table and package semantics; ETIM mapping |
| M1c | v1.0 | Runtime and collab: binding graph, cache, CRDT transport with merge and scope rules, seed without mesh payloads, deletion of collab `parametric.ts` and `determinism.ts` with changeset and API snapshot, IFCX instancing work item, incremental IFCX recompose if commit cost misses its target. | A parameter edit merges across two collab peers. Equal baked nodes upload once. Commit cost meets the M0.5 target. | L | Incremental recompose and instancing in ingest |
| M1d | v1.0 | IFC4 and IFC4.3 export in sibling modules beside `IfcCreator`; viewer flex panel. Standalone crate, npm package and wheel of the evaluator and suite. **v1.0 is announced at this exit.** | Exports open in two third-party viewers with specific types, maps only for shared bodies, `IfcxParam_Values`, catalog fields, library references, constituent sets and deterministic GlobalIds. Outcomes 3 and 4 measured for the first time. | L | `IfcCreator` gaps: triangulated bodies, types, maps, library references, mirrored placement, keyed GUIDs |
| M2 | v1.1 | Hosted openings: parent-relation hosting, `BodyBase`/`Body` cutting, cut pending, datums, voids, keyed `repeat` producing children, authored 2D, grips. Ports a named set of door, window and casework families, chosen at M2 start, to test the datum hypothesis ([ADR 0003](adr/0003-declarative-core-no-solver.md)). | A door placed in a plain IFCX wall cuts it, re-cuts on move and wall thickness change, and exports uncut with openings. Plan symbol from authored 2D ops. Datum port report: which families needed a workaround. | XL | Mesh-operand booleans and the re-cut writer |
| M3 | v1.2 | Linear systems and joins: path inputs, `sweepLayers`, profile sets, join records, IFCX-native join seam. | Wall and railing along a polyline; L joins resolve inside evaluation; `sourceHash` changes when a neighbour does. | L | Sweep through the public API, clip seam and joins |
| M4 | v1.3 | Generative assemblies: nested `repeat` over `element`, `range`/`map`, key-derived identity at scale; curtain wall, stair, stud frame. Wasm v2 decision. | Data on a generated panel survives a count change. `param-ts` at record-level parity over the whole suite. Wasm v2 threat model written; decision on the v2 profile. | L | Identity rules and generative cases; second evaluator parity |
| M5 | after v1.0; each item with the first release that needs it | Distribution and interop: static index, upgrade tool with migrations, IFC2x3 export, flow round trip, MCP tools with publish confirmation, final host exchange contract, IFC type recovery, 2D extent lint (with v1.1). Signing and authenticated revocation. | A definition published, pinned, upgraded and migrated across two versions. A host exchange document validates and loads as a definition with baked types. IFC2x3 export opens in a third-party viewer with stated losses. | XL | Index, migrations, importers |
| M6 | after the gate | Proposal to buildingSMART: spec, suite, implementations, namespace rename migration. | The [evidence gate](#buildingsmart-proposal-gate) is met; submitted through the route the owner picks (Q1). | M | Non-engineering: process and review |

### M0.5 pull requests

In this order. Gate names are the repository's own checks.

| # | PR | Size | Gates |
|---|---|---|---|
| a | Extract one async finalize shared by `parseIfcx`, `parseFederatedIfcx` and `addIfcxOverlay`; `return await` in the overlay path | ~300 lines | `pnpm check:module-size` (`packages/ifcx/src/index.ts` sits at its 693-line budget, `scripts/module-size-allowlist.txt:207`); tests at `models.size` 1 and N |
| b | `rust/param` exported through `@ifc-lite/wasm` | ~800 lines | `pnpm test:wasm-contract`; regenerated and committed `packages/wasm/pkg/ifc-lite.d.ts` ("Verify committed wasm types are in sync" in `test.yml`); perf verdict (AGENTS.md:83); changeset |
| c | `packages/param-runtime` with the evaluator worker client | ~1,400 lines | `pnpm docs:check-readmes`; test wiring; `pnpm check:api-surface` with `scripts/api-surface.json`; changeset; `pnpm docs:check-generated` for the package table; `scripts/check-test-revert-oracle.mjs` with a `--mutation` patch |
| d | `Evaluator` interface, `inputs-hash.ts`, stale check and removal of re-evaluated baked nodes before `extractImportedScene` | ~800 lines | `pnpm check:api-surface`; changeset |
| e | Viewer injects the evaluator in ingest | | tests at `models.size` 1 and N; a screenshot of the slice |
| f | IFCX load probe and ledger entry | | Probe run base vs branch (AGENTS.md:85); verdict recorded in `scripts/perf/README.md` (AGENTS.md:84) |
| g | `rust/param` legs in `.github/workflows/determinism.yml` | | The workflow runs weekly (`determinism.yml:29-34`), so it is dispatched on this PR (AGENTS.md:79); it is not a per-PR gate |
| h | `rust/param` added to the perf-sensitive paths in AGENTS.md | | `scripts/check-agents-md-size.mjs`: AGENTS.md has 58 bytes of headroom, so the line replaces text or carries a justified `--allow-raise` |
| i | Recorded decision on exposing `rust/param` through `rust/python` | | |

The IFCX probe is a new harness. AGENTS.md:84 asks for end-to-end worker-pool numbers, but
IFCX bypasses the worker pool, so the probe measures `loadFile` end to end in the viewer:
main-thread parse and composition plus evaluator worker time.

### buildingSMART proposal gate

M6 starts only when all three hold:

1. A demo: an ETIM MC data row becomes an IFCX instance and an IFC4 export that opens with
   correct types in Revit and Archicad.
2. At least 50 definitions from at least 3 publishers (outcome 1).
3. At least one named external implementer passes the catalog suite (outcome 2).

Before that, engagement with the IFC5 task group is informal, starting at M0.5.

### M0 specification deliverables

Each closes a gap the second-implementer review found; the sketch shows the shape, M0 writes
the text and vectors. Class-specific parts follow in their milestones.

1. **Wire schema and text grammar.** A versioned, discriminated schema for definition
   documents with `form: source | canonical`: required and optional keys, unknown fields,
   which fields take expressions and which only literals, literal wrapping, mixed literal
   and expression tuples. The text grammar: lexing, escapes (including a string that begins
   with `=`), precedence, associativity, member paths, lists, records, lambdas, and one AST
   lowering per production.
2. **Type and numeric annex.** A closed type and operator signature matrix (mixed
   arithmetic and comparison, branch unification, dimensional exponents, integer overflow,
   floor division, typed collections, errors). The unit registry and factor table, decimal
   syntax, ties-to-even conversion, accepted spellings. Angle conversion both ways. Trig
   argument reduction, domain, pole, subnormal and sign rules, `atan2` quadrants, each
   helper's arithmetic order. Input and output bit vectors.
3. **Builtin catalogue.** Overloads, Unicode normalisation points, `lookup` key order,
   metric, ties, range endpoints and misses, `format` grammar, `roundTo` validation,
   `approx` tolerance semantics, empty `sum`, `map` closure typing, golden boundary vectors.
4. **Value and binding resolution table.** Own versus inherited scope checks,
   multi-inheritance conflicts, missing, null and unknown values, precedence of defaults,
   rows, slot values and overrides, no-row and ambiguous-row behaviour, range endpoints and
   step origin, output versus attribute fallback, optional bindings, migration order and
   map misses, with error codes and a loadable fixture bundle.
5. **Evaluation order and diagnostics.** One typed DAG across derived values, ops and
   bindings; cycle rejection; static branch validation; canonical order; stable error codes
   and field paths; which errors are fatal; no partial writes.
6. **Op catalogue.** Input and output schema for every v1.0 op, defaults, id uniqueness and
   forward references, `of` semantics, switch exhaustiveness, invalid profile bounds,
   material defaults, traversal order and lowering pseudocode.
7. **Transform equations.** Basis normalisation versus rejection, tolerances, composition
   order, matrix convention, reflection and winding per record kind, with origin-only,
   rotated nesting and mirrored-use vectors.
8. **Identity fixtures.** Canonical name bytes for child paths and GlobalIds, with nested,
   skipped and mirrored child cases.
9. **Hash preimages.** Exact objects and bytes for both digests, `inputsHash`,
   `sourceHash`, `outputDigest`, the body key and baked paths, with vectors for a
   metadata-only repin, defaults, inherited values, nested versions per use site, data
   packages, handedness and bake profiles.
10. **Procedural record schema.** Versioned records with golden bytes; the stored bake
    projection that `outputDigest` hashes.
11. **Worked example vectors.** Expected records and material partition for the basin and
    the elbow.
12. **Resource weights.** The weight and counter table, the static recurrence over
    expressions, ops and expansion, runtime meters, error codes and boundary vectors.

Tables and ports follow in M1b; host cut fixtures, 2D, datums and the window's cut-height
vectors in M2; paths, joins and the `profileSet` encoding in M3; generative identity in M4.

## Performance

There are no numbers yet, and no number in these documents is a commitment. IFCX has no
load probe (`scripts/perf/probe.sh` drives STEP loads), and the fixtures the existing probes
use are STEP. M0 measures commit cost on an existing IFCX stack; M0.5 builds the IFCX probe,
measures the cases below end to end, base vs branch (AGENTS.md:85), and sets the targets.

| Case | What is measured | Target |
|---|---|---|
| Load a file with 10k instances, hashes current | `inputsHash` checks plus normal IFCX load; no evaluation | set after M0.5 |
| Load the same file with every body stale | Occurrence work (resolve, hash) per instance, and shared meshing per distinct body key, budgeted separately | set after M0.5 |
| Grip drag on one instance | Preview evaluation outside composition, per update | set after M0.5 |
| Commit after a drag | Layer write plus today's full reload through `addIfcxOverlays` | set after M0.5; M1c adds incremental recompose if missed |
| Type edit affecting 10k instances | Re-evaluation scheduled by param-runtime with visible progress | set after M0.5 |

Equal baked geometry is one node. Uploading shared bodies once as GPU instances needs an
IFCX instancing work item (M1c): IFCX ingest converts flat meshes per occurrence today
(`viewerModelIngest.ts:139-160`).

## Risks

### Strategic risks

Ranked by likelihood times damage. The owner holds every row until Q6 assigns staff.

| # | Risk | Mitigation | Review point |
|---|---|---|---|
| 1 | Scope exceeds capacity: nine milestones, no calendar or staffing. | Release cut; v1.0 announced alone; owner question Q6. | Every milestone exit |
| 2 | No adopter beyond ifc-lite. | [Adopters](#adopters); outcomes 1 and 2; standalone packages; IfcOpenShell review at M0. | M0, M1d |
| 3 | No Revit or Archicad path while host add-ins do not exist; a manufacturer keeps maintaining `.rfa`. | Contract schema draft at M1b; add-ins tracked as an external dependency with the owner as contact. | M1b, M5 |
| 4 | Incumbents (CADENAS, VDI 3805 / ISO 16757, ETIM MC tooling) own the catalog domain. | [Prior art and incumbents](#prior-art-and-incumbents); ISO 16757 importer candidate; Q3 weighs less-covered classes. | M1b |
| 5 | IFC5 adopts a different procedural vocabulary. The record schema follows open proposals, one of which (IFC5-development PR #130) is the owner's own open proposal. | Record schema versioned; mapping layer to whatever IFC5 adopts; re-check at each IFC5 release; informal engagement from M0.5. | Each IFC5 release |
| 6 | Authors used to Revit flex constraints reject the no-solver model; datums are directional. | Datum hypothesis tested in M2 by porting named families. | M2 |
| 7 | The standard is seen as ifc-lite's format. | Publisher prefix renamed on adoption; standalone packages; external implementer before the bSI proposal. | M6 gate |

### Engineering risks

| Risk | Mitigation |
|---|---|
| The public geometry API does not cover an op, or differs between wasm32 and native. | M0 wasm32 check; uncovered ops move to the release that needs them; revolve tessellated in `rust/param`. |
| Every layer commit reloads the whole model. | Measured in M0; incremental recompose in M1c if needed. |
| Bit-exact scalars need one libm in two languages. | Pinned correctly-rounded functions (candidate CORE-MATH, MIT), radians, few functions in v1.0. |
| The declarative core cannot express real stairs or curtain walls. | M4 is the proving ground; Wasm profile designed but shipped only if M4 shows the need. |
| IFCX alpha keeps changing. | All IFCX keys behind one adapter; publisher prefix now, rename on adoption. |
| Untrusted files exhaust memory or CPU, or trigger network fetches. | Intake caps and resource profile ([0026](adr/0026-resource-limits.md)); offline-first resolution and pins provisioned outside model data ([0027](adr/0027-definition-resolution-and-trust.md)). |
| Baked geometry disagrees with its inputs (bug or tampering). | `checkBakedNodes` at ingest and before analysis or export; hashes show consistency only; checking output means local re-evaluation ([0008](adr/0008-always-baked-geometry.md)). |
| Generated child identity breaks downstream data. | UUIDv5 paths in a fixed namespace ([0012](adr/0012-bounded-iteration-and-generated-identity.md)) and identity fixtures. |
| A second kernel appears in TS. | Collab `parametric.ts` deleted in M1c; one geometry kernel. |
| Manufacturers reject the licence terms. | Fixed output grant, legal review before M1b (Q5). |

## Open questions for the owner

- Q1. Route into buildingSMART: which Room, which sponsor, which IPR route.
- Q2. Under what licence the spec text and the standalone packages are published.
- Q3. Which three ETIM MC classes go first in M1b, weighing classes the incumbents cover
  less.
- Q4. Who writes the independent TypeScript evaluator (`param-ts`)?
- Q5. Legal review of the fixed output grant in
  [ADR 0028](adr/0028-licence-and-output-grant.md): who, and by when.
- Q6. Staffing and calendar: who works on M0 to M1d, and by when v1.0 should ship.
- Q7. Ratify or cut the `proposed` ADRs before any external circulation, including the
  IfcOpenShell review request at M0 and the IFC5 engagement at M0.5.

### Ruled, awaiting owner review

Review rounds ruled on these; the owner has not ratified them.

- Release cut: v1.0 catalog products (M0 to M1d), v1.1 hosted openings, v1.2 layered and
  linear systems, v1.3 generative assemblies; only v1.0 is announced first.
- Namespace `ifclite::param::`, renamed on adoption (former O1;
  [ADR 0002](adr/0002-ifcx-extension-namespace.md)).
- Authored 2D symbols per view (former O4;
  [ADR 0022](adr/0022-2d-symbols-and-representations.md)).
- SPDX licence plus fixed output grant (former O5;
  [ADR 0028](adr/0028-licence-and-output-grant.md)).
- `definitionKey` derived from the definition id; every schema inlined, stock ones included
  ([ADR 0002](adr/0002-ifcx-extension-namespace.md)).
- Radians as the angle base; the degree-native base dropped
  ([ADR 0005](adr/0005-units-in-type-system.md)).
- Mesh payloads hashed as ordinary layer data; baked paths from `outputDigest`
  ([ADR 0008](adr/0008-always-baked-geometry.md)).
- Federation: owners rebake only their own layers; cut pending hosts
  ([ADR 0008](adr/0008-always-baked-geometry.md),
  [ADR 0011](adr/0011-object-interface-anchors-ports-voids.md)).
- `BodyBase`/`Body` cutting; IFC export of uncut hosts
  ([ADR 0011](adr/0011-object-interface-anchors-ports-voids.md),
  [ADR 0015](adr/0015-ifc4-export.md)).
- Geometry through the public decoder-free API; no STEP fallback
  ([ADR 0007](adr/0007-geometry-ops-emit-procedural-tier.md),
  [ADR 0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md)).
- Milestone split M1a to M1d, `param-ts` parity at M4, IFC2x3 export at M5.
