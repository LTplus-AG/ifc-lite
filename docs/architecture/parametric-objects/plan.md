# ifcx-param plan

Status: proposed. Decisions are in [adr/](adr/README.md); this document ties them into one
plan. Research is in [research/](research/). Review rounds are recorded in
[hillclimb.md](hillclimb.md).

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

## Goals

1. One open, text-based definition format any tool can read, diff, evaluate and validate.
2. The same result in every conforming implementation: no solver, no ambient context, no
   code in the core. Scalar and record outputs are bit-exact; meshes agree within a named
   tolerance.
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
9. Lossy but useful export to IFC2x3, IFC4 and IFC4.3: typed types, mapped geometry,
   materials, a parameter property set and a library reference back to the definition.

## Non-goals

- Exchanging construction history or constraint systems between kernels.
- A constraint solver in v1, in evaluation or in authoring
  ([ADR 0003](adr/0003-declarative-core-no-solver.md)). Datums are sugar over the expression
  graph ([ADR 0023](adr/0023-datums-authoring-without-solver.md)).
- Executable code in definitions in v1. A sandboxed Wasm profile is reserved for v2.
- Parsing or writing `.rfa`, `.gsm` or any other proprietary file, ever. Host add-ins are
  separate closed products outside this repository; this standard defines only the open host
  exchange contract ([ADR 0018](adr/0018-importers.md)).
- Confidential definition logic. Definitions are public by design
  ([ADR 0028](adr/0028-licence-and-output-grant.md)).
- Telemetry of any kind in the standard.
- Option and design-variant management for whole projects. That belongs to IFCX.
- Exact-CAD maths or an OpenUSD runtime dependency.

## Decisions at a glance

Status: `accepted` = owner decision from the design interview; `proposed` = added or changed
in hillclimb round 1, awaiting owner review.

| # | Decision | Status |
|---|---|---|
| [0001](adr/0001-record-decisions-in-madr.md) | Record decisions as MADR 4 in this folder | accepted |
| [0002](adr/0002-ifcx-extension-namespace.md) | Optional IFCX extension "ifcx-param" under the publisher prefix `ifclite::param::`, renamed on bSI adoption; one generated schema per definition key | proposed |
| [0003](adr/0003-declarative-core-no-solver.md) | Declarative core, no solver; datums for authoring; Wasm reserved for v2 behind a threat model | proposed |
| [0004](adr/0004-expression-language.md) | Typed, total expression language with a strict error value; typed JSON literals and AST nodes are the stored form | proposed |
| [0005](adr/0005-units-in-type-system.md) | Units in the type system: dimension vector over SI base plus angle, exact-rational literal factors; IFCX values are plain SI | proposed |
| [0006](adr/0006-numeric-determinism.md) | Bit-exact scalars: 53-bit integers, pinned correctly-rounded libm, no FMA contraction | proposed |
| [0007](adr/0007-geometry-ops-emit-procedural-tier.md) | Geometry ops emit procedural records; `when` on every op, `switch` op; mesh is derived | proposed |
| [0008](adr/0008-always-baked-geometry.md) | Always-baked output; `inputsHash`, `sourceHash`, `outputDigest`; a derived key class that hashing ignores and bake keeps; stale state is data | proposed |
| [0009](adr/0009-types-instances-and-variant-tables.md) | Type/instance via `inherits`; table rows expand to explicit value keys; separately versioned catalog data | proposed |
| [0010](adr/0010-context-through-declared-inputs.md) | Context through declared inputs; host from the parent relation; named bindings; joins as context | proposed |
| [0011](adr/0011-object-interface-anchors-ports-voids.md) | Object interface: anchors, ports, voids, envelopes; IFC representation identifiers | proposed |
| [0012](adr/0012-bounded-iteration-and-generated-identity.md) | Bounded iteration; separate `index` binding and `key` expression; key-derived identity | proposed |
| [0013](adr/0013-versioning-and-distribution.md) | Exact version + digest, explicit upgrade, row migrations, yank reasons, signing in v1.1 | proposed |
| [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring; injected `Evaluator`, one evaluation seam, param-runtime, honestly scoped geometry entry | proposed |
| [0015](adr/0015-ifc4-export.md) | IFC2x3/IFC4/IFC4.3 export with specific types, `IfcxParam_Values`, `IfcRelAssociatesLibrary`, materials | proposed |
| [0016](adr/0016-conformance-and-second-implementation.md) | Record-level conformance bit-exact in two evaluators; meshes within tolerance | proposed |
| [0017](adr/0017-authoring-surfaces.md) | Authoring surfaces round-trip through the JSON AST; MCP publish needs a human | proposed |
| [0018](adr/0018-importers.md) | Importers: ETIM MC, IFC type recovery, the open host exchange contract | proposed |
| [0019](adr/0019-nested-definitions-and-slots.md) | Nested definitions through `use`, typed slots, `shared` flag for separately scheduled parts | proposed |
| [0020](adr/0020-child-elements.md) | `element` op declares child IFCX elements | proposed |
| [0021](adr/0021-materials-and-layer-sets.md) | Material slots, layer sets and profile sets | proposed |
| [0022](adr/0022-2d-symbols-and-representations.md) | Authored 2D symbols per view, derived sections optional | proposed |
| [0023](adr/0023-datums-authoring-without-solver.md) | Datums: authoring without a solver | proposed |
| [0024](adr/0024-parameter-identity-labels-ui.md) | Stable parameter ids, localised labels, bSDD URIs, `ui` block | proposed |
| [0025](adr/0025-geometric-types-and-transforms.md) | Geometric types, rigid frames, mirror with defined handedness | proposed |
| [0026](adr/0026-resource-limits.md) | Normative resource profile | proposed |
| [0027](adr/0027-definition-resolution-and-trust.md) | Offline-first resolution by digest; trust equals trust in the file; publisher policy | proposed |
| [0028](adr/0028-licence-and-output-grant.md) | SPDX licence plus a mandatory fixed output grant | proposed |
| [0029](adr/0029-runtime-ownership-and-performance.md) | param-runtime owns bindings, order, cache and dispatch; performance budget | proposed |

## What we keep and what we drop

| From | Keep | Drop |
|---|---|---|
| Revit | Type/instance split, type catalogs, reference planes as datums, flexing as a test, typed nested slots, shared nested families, MEP connector model | Binary container, opaque solver, weak formula language, bare-GUID parameter identity, category-fixed behaviour |
| GDL / PythonParts | Parameter schema separate from generator, declarative UI conditions, per-view 2D symbols, handles as metadata, per-version migrations, stored geometry | Imperative parameter scripts, ambient view and scale context, stateful primitives, unsandboxed Python |
| BricsCAD / AutoCAD | Exposed-parameter interface, expression DAG with cycle rejection, configuration tables, baked geometry next to the recipe, applicability ranges | Solver in the evaluation path, references to B-rep faces, lost links to external tables |
| CATIA / MCAD | Dual representation, typed signatures, published reference geometry, pinned language versions | Neutral history exchange, topological naming, implicit defaults, event-driven reactions |
| IFC / IFCX / ETIM MC | `inherits` composition, hello-wall hosting convention, explicit-first geometry, procedural tier, ETIM frame/port/envelope conventions, bSDD URIs | Descriptive-only formulas, ambiguous defaults, one blob attribute for all parameters |

## Architecture

Vocabulary: module, interface, implementation, depth, seam, adapter, leverage, locality.

### Modules

```
            authoring surfaces (ADR 0017)
  text view | flow graph | viewer flex/grips | MCP tools
                     │ JSON AST (definitions, values)
                     ▼
  ┌──────────────────────────────────────────────────┐
  │ rust/param (reference evaluator, deep)           │
  │ resolve + typecheck + resource profile → evaluate│
  │ evaluate(def, values, context) → records,        │
  │   properties, outputs, diagnostics, hashes       │
  └──────────────┬───────────────────────────────────┘
                 │ procedural records (ADR 0007)
                 ▼
  rust/geometry: STEP-free entry (public SI constructors) → mesh
                 │
  ┌──────────────┴─────────────────────────────────────┐
  │ packages/param-runtime: bindings, order, cache by  │
  │ sourceHash, worker dispatch, preview/commit        │
  └──────┬───────────────────┬───────────────────┬─────┘
         ▼                   ▼                   ▼
  IFCX adapter         IFC4 export adapter   collab (Y.Doc keys)
  (packages/ifcx,      (packages/create)
   Evaluator interface)
```

- **`rust/param`** (new, deep). Owns the language, units, libm pin, op graph, nested `use`,
  datums, variant tables, iteration bounds, migrations, the resource profile
  ([ADR 0026](adr/0026-resource-limits.md)) and the three hashes
  ([ADR 0008](adr/0008-always-baked-geometry.md)). Small interface: resolve, evaluate,
  migrate. Exposed through `@ifc-lite/wasm` like the other Rust modules (AGENTS.md:6). Added
  to the perf-sensitive paths (AGENTS.md:83).
- **STEP-free geometry entry in `rust/geometry`** (new seam). It is larger than "built on
  owned plans". Today `Constructor` is `pub(crate)` (`rust/geometry/src/program/constructor.rs:14`),
  `OwnedConstructor::new` is `pub(crate)` (`program/mod.rs:38`), plans are minted only by
  `lower_owned(entity, decoder, …)` (`processors/extrusion.rs:126`) and carry file units
  (`program/mod.rs:32`). Booleans read the decoder on source steps
  (`program/boolean/mod.rs:1-12`), and the retained path refuses mirrored placements
  (`document/retained_sweep.rs:247-254`). Three pieces of work, in this order:
  1. public SI plan constructors, starting with one extrusion constructor that feeds the
     existing `OwnedConstructor::evaluate` (`program/mod.rs:47`);
  2. a decoder-free boolean and half-space clip graph;
  3. a decoder-free mapped-item path.
  A spike in M0.5 sizes 2 and 3 before M1a commits to them. Layer sets do not use the STEP
  layer slicer, which needs the decoder and refuses offsets
  (`rust/geometry/src/material_layer_index.rs:14-19`); they evaluate as one sweep per layer
  ([ADR 0021](adr/0021-materials-and-layer-sets.md)).
- **`packages/param-runtime`** (new, deep). Owns the binding graph, re-evaluation order,
  a cache from `sourceHash` to mesh, dispatch to the geometry worker pool, and grip
  preview and commit ([ADR 0029](adr/0029-runtime-ownership-and-performance.md)). It holds
  no IFCX key names.
- **`Evaluator` interface in `packages/ifcx`**. `@ifc-lite/ifcx` depends only on data,
  mutations, pointcloud and `@noble/hashes` (`packages/ifcx/package.json`), and its geometry
  runs through a small wasm2js kernel (`packages/ifcx/src/imported-kernel.ts:5`). It must not
  pull in the full `@ifc-lite/wasm`. So `packages/ifcx` declares an async `Evaluator`
  interface in its parse options; the wasm adapter that implements it is injected by the
  loaders (viewer ingest, CLI) and runs in the geometry worker pool. With no evaluator
  injected, a reader shows baked geometry and compares `inputsHash` only.
- **IFCX adapter in `packages/ifcx`** (shallow on purpose). Maps `ifclite::param::*` keys
  to and from the runtime's data shape. Nothing else.
- **One evaluation seam** in a shared finalize step. There are three composition entry
  points: `parseIfcx` (`packages/ifcx/src/index.ts:137`, composes at :164),
  `parseFederatedIfcx` (:460) and `addIfcxOverlay` (:629). The last two end in
  `finalizeFederatedResult` (:537); `parseIfcx` repeats the same extraction phases inline
  (:168-195). The viewer's layer edits reach `addIfcxOverlay` through `addIfcxOverlays`
  (`apps/viewer/src/lib/layers/draft-workflow.ts:27`). M0.5 extracts one finalize function
  that all three call and puts the seam there, before scene extraction. Tested at
  `models.size` 1 and N (AGENTS.md:67).
- **Baked output key class**. Baked children use the key class defined in
  [ADR 0008](adr/0008-always-baked-geometry.md): ignored by layer hashing and kept by bake.
  Today `ifclite::derived` is stripped by both: `canonicalizeLayer`
  (`packages/ifcx/src/canonical.ts:82-84`, `stripDerivedAttributes` :116-124) and
  `BAKE_STRIPPED_PREFIXES` (`packages/ifcx/src/bake.ts:28`). The change adds the new prefix to
  the canonical strip list and leaves it off the bake strip list. `bakeLayers` also resolves
  `inherits` into plain attributes (`bake.ts:49`, `materializeNode` :86); a param-aware bake
  keeps the type node and the instance's `inherits`.
- **IFC4 export adapter**: new module in `packages/create`. No IFCX to STEP writer exists.
  `rust/export` re-serialises a parsed STEP buffer (`rust/export/src/step.rs:2-9`),
  `packages/export` overlays a source buffer, and `rust/export/src/ifc5.rs` goes the other
  way (STEP to IFCX). The only from-scratch STEP writer is `IfcCreator`
  (`packages/create/src/ifc-creator.ts:75`), which already emits `IfcRelVoidsElement`
  (:2680), `IfcRelAssociatesMaterial` (:2173), `IfcMaterialLayerSet` (:1672), `IfcRelNests`
  (:1880) and `IfcRelFillsElement` (`ifc-creator-relationships.ts:72`). It lacks type
  products, `IfcRepresentationMap`, `IfcMappedItem`, `IfcRelDefinesByType` and
  `IfcRelAssociatesLibrary`. `@ifc-lite/create` depends on `@ifc-lite/export`, so the adapter
  cannot live in `packages/export` without a cycle. It gets its own milestone (M1b). Moving
  it to Rust later is possible; no Rust from-scratch STEP writer exists to build on today.
- **`packages/param-ts`** (new, independent). Second implementation of the whole
  evaluation down to procedural records, written from the spec by a different author.
- **Collab**. Parameter values are ordinary attributes, one key per parameter, in the
  per-entity `attributes` Y.Map (`packages/collab/src/doc/schema.ts:61`). Concurrent edits to
  different parameters merge; the same parameter is last-writer-wins per Yjs map semantics.
  Baked output does not ride the CRDT: the Y.Doc holds geometry references only
  (`packages/collab/src/doc/geometry.ts:5-10`), so each peer regenerates through
  param-runtime or fetches by `outputDigest`. `packages/collab/src/geometry/parametric.ts` is
  a second TS mesher (extrude, box, cylinder, revolve) whose only importers are its test and
  `geometry/determinism.ts:17`. It is replaced by `rust/param` through the wasm adapter and
  deleted in the same PR (AGENTS.md:113); the determinism harness is retargeted.
  `geometry/csg.ts` is a CRDT list of boolean ops with no evaluator; it stays and is not a
  carrier for definitions.
- **Authoring surfaces**. Flow geometry nodes, viewer flex panel and grips, MCP tools, text
  view. All read and write the JSON AST; none is a source of truth.

### Hosted openings and who cuts the host

IFCX hello-wall (`apps/viewer/public/samples/hello-wall.ifcx`) places the window occurrence
as the `Window` child of the wall, inheriting a window type whose `Void` child is a mesh with
`usd::usdgeom::visibility: invisible`. Composition copies inherited children, so the void
is a child of the occurrence. ifc-lite does not subtract it at load: invisible frames are
not eligible for meshing (`rust/imported-geometry/src/graph.rs:253-263`), and the wall body
in the file is already cut. The rule follows from that:

- An opening's occurrence is a child of its host; its void is a child node of the
  occurrence. Host context comes from the parent relation; `bind::` keys stay for levels,
  paths and grids ([ADR 0010](adr/0010-context-through-declared-inputs.md)).
- Readers never cut at load. The writer that places, moves or resizes an opening writes the
  host's re-cut Body in the same layer. If the host is a parametric instance, child voids
  enter its evaluation as context and it re-evaluates. If the host is plain IFCX geometry,
  the writer runs the boolean through the STEP-free entry and writes the result as baked
  output.
- IFC4 export adds `IfcOpeningElement`, `IfcRelVoidsElement` and `IfcRelFillsElement`.

### Joins

Joins enter evaluation as declared context and are applied as half-space clips inside
evaluation, so `sourceHash` covers them. The existing wall-join module writes STEP and
refuses IFC5 (`apps/viewer/src/store/slices/mutation-wall-joins.ts:42`), so M3 adds an
IFCX-native join seam that computes join context from the declared anchors of both members.

### Diagnostics

`rust/param` diagnostics go to the existing load diagnostics and to the property panel. A
failed evaluation (including a boolean failure) keeps the stale baked body, marks it stale
as data, and shows the diagnostic. A missing definition shows baked geometry plus a
diagnostic ([ADR 0027](adr/0027-definition-resolution-and-trust.md)).

### What callers learn

- Callers of `rust/param` learn one data shape (definition + values + context) and one
  result shape. They never see STEP, the mesher or composition.
- The IFCX adapter is the only place that knows IFCX keys. Unsettled IFCX alpha details
  (`null` vs `DELETE`, procedural record names, the post-alpha component form) stay there.
- param-runtime is the only place that knows evaluation order and caching.
- The geometry entry is the only place that knows how procedural records become meshes.

### Leverage

The Rust kernel (extrusions, revolves, sweeps, booleans, half-spaces, profile families, mapped
items) and its cross-architecture determinism pins; IFCX composition with `inherits`
([`composition.ts`](../../../packages/ifcx/src/composition.ts)); the layer model; GPU
instancing (`packages/renderer/src/gpu-instance-pool.ts`); the geometry worker pool; the
viewer's grip and property-card patterns; the flow node graph; the MCP tool surface;
`IfcCreator` for STEP output.

## Milestones

Each milestone ends with conformance cases, a worked example file and an ifc-lite demo.

| M | Scope | Exit criteria |
|---|---|---|
| M0 | Spec skeleton and harness. Expression language with error value, units, libm pin, typed JSON AST, text view, resource profile for expressions, conformance runner. `param-ts` for expressions. | Both evaluators pass the expression, unit, error and resource-limit suite bit-exactly. Licence of the chosen libm checked (no LGPL). |
| M0.5 | Vertical slice. One extrude definition, two length inputs, no tables. `rust/param` through wasm, one public SI extrusion constructor, `Evaluator` injected by the loader, shared finalize seam, loaded through `loadFile`, stale detection. Spike on decoder-free booleans and mapped items. | Determinism pin on x86_64, arm64 and wasm32. End-to-end worker-pool perf verdict, base vs branch. A `test:wasm-contract` case; `pkg/ifc-lite.d.ts` regenerated; a recorded decision on `rust/python` exposure. Spike report with go/no-go for M1a geometry scope. |
| M1a | Catalog products in Rust and IFCX. Generated per-definition schema, typed values, variant tables and data packages, nested `use`, `element`, materials, datums, `when`/`switch`, geometric types and transforms, ports, envelopes, parameter ids and `ui`, baked key class, param-runtime with cache, definition resolution and publisher policy, collab reconciliation. Public SI constructors for extrude, revolve and sweep; decoder-free boolean graph if the spike passed. | A manufacturer table renders as instances via `loadFile` at `models.size` 1 and N. Stale detection by `inputsHash` without an evaluator. Record-level conformance bit-exact in both evaluators. 10k-instance budget met. A parameter edit merges across two collab peers. Files pass the bSI reference validator with the generated schema imported. |
| M1b | IFC4 export adapter in `packages/create`, ETIM MC reference definitions for three classes, viewer flex panel. | IFC2x3, IFC4 and IFC4.3 exports open in two third-party viewers, with specific type entities, `IfcxParam_Values`, `IfcRelAssociatesLibrary`, materials and deterministic GlobalIds. |
| M2 | Hosted openings. Parent-relation hosting, host re-cut rule, voids, authored 2D symbols, grips bound to inputs. | A door placed in an IFCX wall cuts it, re-evaluates when wall thickness changes, and exports with `IfcRelVoidsElement` and `IfcRelFillsElement`. The plan symbol comes from authored 2D ops and passes the 2D/3D extent lint. |
| M3 | Layered and linear systems. Path inputs, layer sets as per-layer sweeps, profile sets, IFCX-native join seam. | Wall and railing definitions along a polyline; an L and a T join resolve inside evaluation and `sourceHash` changes when a neighbour does. |
| M4 | Generative assemblies. `repeat` over `element`, `range`/`map`, key-derived identity; curtain wall, stair, stud frame. | Data attached to a generated panel survives a count change. Wasm v2 threat model written. Decision on the v2 Wasm profile, with the cases the core could not express. |
| M5 | Distribution and interop. Static index, upgrade tool with migrations (including `renameRow`, `removeRow`→`mapTo`), yank reasons, IFC type recovery, host exchange contract schema and cases, flow round trip, MCP tools. Signing (v1.1). | A definition published, pinned, upgraded and migrated across two versions. A host exchange document validates against the contract and loads as a definition with baked types. |
| M6 | Proposal to buildingSMART: spec, suite, two implementations, namespace rename migration. | Submitted through the route the owner picks (Q1). |

## Performance budget

Targets, not measurements. M0.5 produces the first real numbers; until then every row is
unproven.

| Case | Target |
|---|---|
| Load 10k instances, 200 distinct bodies, hashes current | No evaluation. Cost is the `inputsHash` check plus normal IFCX load; bodies shared by hash and uploaded once as GPU instances. |
| Load the same file with all bodies stale | Evaluation in the worker pool, deduplicated by geometry hash: 200 evaluations, not 10k. |
| Grip drag on one instance | Preview evaluated outside composition, one frame (16 ms) per update. No recomposition during the drag. |
| Commit after a drag | One layer written and composed once; under 200 ms on the default fixture plus the parametric file. |
| Type edit affecting 10k instances | Re-evaluation scheduled by param-runtime, visible progress, bodies deduplicated by geometry hash. |

Bodies are shared by a hash over geometry-affecting inputs only, computed statically from
the DAG ([ADR 0008](adr/0008-always-baked-geometry.md)). Perf claims follow AGENTS.md:84-85:
end-to-end worker-pool numbers, base vs branch.

## Risks

| Risk | Mitigation |
|---|---|
| The STEP-free entry is larger than it looks (decoder-bound booleans, file units, `pub(crate)` constructors). | M0.5 spike before M1a; three named work items; perf verdict and determinism re-pins on every PR (AGENTS.md:83). |
| Bit-exact scalars need one libm in two languages. | Pinned correctly-rounded functions (candidate CORE-MATH, MIT), degree-native or `sinpi`/`cospi` trig, few functions in v1. |
| The declarative core cannot express real stairs or curtain walls. | M4 is the proving ground; Wasm profile designed but shipped only if M4 shows the need. |
| IFCX alpha keeps changing. | All IFCX keys behind one adapter; publisher prefix now, rename on adoption. |
| Untrusted definitions exhaust memory or CPU, or trigger network fetches. | Resource profile ([0026](adr/0026-resource-limits.md)); offline-first resolution and publisher policy ([0027](adr/0027-definition-resolution-and-trust.md)). |
| Baked geometry disagrees with its inputs (bug or tampering). | `outputDigest`, stale state as data, evaluating validators error. |
| Generated child identity breaks downstream data. | Key-derived identity ([0012](adr/0012-bounded-iteration-and-generated-identity.md)) and a conformance case. |
| A second kernel appears in TS. | `collab/geometry/parametric.ts` deleted when `rust/param` lands; one geometry kernel. |
| Manufacturers reject the licence terms. | Fixed output grant, legal review before M1b (Q4). |
| Nobody else implements it. | `param-ts` by a different author (Q3); publish the suite early; invite IfcOpenShell. |

## Open questions for the owner

Closed in round 1: O1 (namespace, [ADR 0002](adr/0002-ifcx-extension-namespace.md)), O4
(2D symbols, [ADR 0022](adr/0022-2d-symbols-and-representations.md)), O5 (licence floor,
[ADR 0028](adr/0028-licence-and-output-grant.md)).

- Q1. Route into buildingSMART: which Room, which sponsor, which IPR and copyright route, and
  under what licence the spec text itself is published.
- Q2. Which three ETIM MC classes go first in M1b?
- Q3. Who writes `param-ts` so it is independent of the Rust author?
- Q4. Legal review of the fixed output grant in [ADR 0028](adr/0028-licence-and-output-grant.md).
