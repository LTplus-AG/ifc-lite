# ifcx-param plan

Status: proposed. Decisions are recorded in [adr/](adr/README.md); this document ties them
into one plan. Research is in [research/](research/).

## Problem

Parametric building content today is locked into one authoring tool per format. A
manufacturer maintains the same product as `.rfa`, `.gsm`, `.dwg` and SketchUp, and
re-upgrades each every year ([research 07](research/07-ecosystem-runtime.md)). When that
content reaches IFC, the parametric intent is gone: Revit, Archicad, Allplan and BricsCAD
all export evaluated geometry plus flat property sets ([01](research/01-revit-families.md),
[02](research/02-gdl-pythonparts.md), [03](research/03-bricscad-autocad.md)). Twenty years
of STEP parametric exchange (Parts 55, 108, 111) never reached production because it tried
to move construction history and constraints between different kernels and solvers
([04](research/04-catia-mcad-codecad.md)). IFC has parametric-looking entities
(`IfcPropertyDependencyRelationship`, bSDD dynamic properties) with no executable
semantics ([05](research/05-ifcx-ifc-parametrics.md)).

## Goals

1. One open, text-based definition format any tool can read, diff, evaluate and validate.
2. Evaluation that gives the same result in every conforming implementation: no solver,
   no ambient context, no code in the core.
3. Works with IFCX composition as it is: types and instances through `inherits`,
   overrides through layers, evaluated geometry always present for dumb readers.
4. Covers four object classes, delivered in order: catalog products, hosted openings,
   layered and linear systems, generative assemblies.
5. Versioned content: instances pin exact versions and digests; upgrades are explicit.
6. Proven open: a second, independent evaluator passes the same conformance suite.
7. Lossy but useful export to IFC2x3/IFC4: types, mapped geometry, a parameter pset and a
   reference back to the definition.

## Non-goals

- Exchanging construction history or constraint systems between kernels.
- A constraint solver in v1, in evaluation or in authoring ([ADR 0003](adr/0003-declarative-core-no-solver.md)).
- Executable code in definitions in v1. A sandboxed Wasm profile is reserved for v2.
- Parsing `.rfa`, `.gsm` or other proprietary files. Revit content comes through the Revit API only.
- Option and design-variant management for whole projects. That belongs to IFCX itself.
- Exact-CAD maths or an OpenUSD runtime dependency.

## Decisions at a glance

| # | Decision |
|---|---|
| [0001](adr/0001-record-decisions-in-madr.md) | Record decisions as MADR 4 in this folder |
| [0002](adr/0002-ifcx-extension-namespace.md) | Optional IFCX extension `ifcx::param`, governed from ifc-lite first, proposed to bSI after a second implementation |
| [0003](adr/0003-declarative-core-no-solver.md) | Declarative core; no solver; Wasm escape hatch reserved for v2 |
| [0004](adr/0004-expression-language.md) | Typed, total expression language, JSON AST canonical, text syntax round-trips |
| [0005](adr/0005-units-in-type-system.md) | Units are part of the type system |
| [0006](adr/0006-numeric-determinism.md) | Bit-exact scalars with a reference libm; geometry compared within tolerance |
| [0007](adr/0007-geometry-ops-emit-procedural-tier.md) | Geometry ops emit IFCX procedural records; mesh is derived |
| [0008](adr/0008-always-baked-geometry.md) | Every instance stores evaluated geometry with a `sourceHash`; stale caches are re-evaluated or flagged |
| [0009](adr/0009-types-instances-and-variant-tables.md) | Type/instance via `inherits`, one attribute per parameter, variant tables as data |
| [0010](adr/0010-context-through-declared-inputs.md) | Context only through declared inputs bound to published references |
| [0011](adr/0011-object-interface-anchors-ports-voids.md) | Public interface: anchors, ports, voids, envelopes, representations |
| [0012](adr/0012-bounded-iteration-and-generated-identity.md) | Bounded iteration and key-derived identity for generated children |
| [0013](adr/0013-versioning-and-distribution.md) | Exact version + digest, explicit upgrade with declarative migrations, static index, signing in v1.1 |
| [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring in ifc-lite; new `param` module and STEP-free geometry entry |
| [0015](adr/0015-ifc4-export.md) | IFC2x3/IFC4 export: types, mapped items, parameter pset, definition reference |
| [0016](adr/0016-conformance-and-second-implementation.md) | Conformance suite; Rust reference plus independent TS evaluator |
| [0017](adr/0017-authoring-surfaces.md) | Text, node graph, viewer and MCP authoring all round-trip through the JSON AST |
| [0018](adr/0018-importers.md) | Importers: ETIM MC, IFC type recovery, Revit add-in via API |

## What we keep and what we drop

| From | Keep | Drop |
|---|---|---|
| Revit | Type/instance split, type catalogs, flexing as a test, typed nested slots, MEP connector model | Binary container, opaque solver, weak formula language, bare-GUID parameter identity, category-fixed behaviour |
| GDL / PythonParts | Parameter schema separate from generator, declarative UI conditions, handles as metadata, per-version migrations, capability-gated I/O, stored geometry | Imperative parameter scripts, ambient view/scale context, stateful primitives, hand-drawn 2D drifting from 3D, unsandboxed Python |
| BricsCAD / AutoCAD | Exposed-parameter interface, expression DAG with cycle rejection, configuration tables, baked geometry next to the recipe, applicability ranges | Solver in the evaluation path, references to B-rep faces, lost links to external tables |
| CATIA / MCAD | Dual representation, typed signatures, published reference geometry (skeletons), pinned language versions (FeatureScript) | Neutral history exchange, topological naming, implicit defaults, event-driven reactions |
| IFC / IFCX / ETIM MC | `inherits` composition, explicit-first geometry, procedural tier, ETIM frame/port/envelope conventions, bSDD URIs | Descriptive-only formulas, ambiguous defaults, one blob attribute for all parameters |

## Architecture

Vocabulary: module, interface, implementation, depth, seam, adapter, leverage, locality.

### Modules

```
                 authoring surfaces (ADR 0017)
   text syntax | flow graph | viewer flex/grips | MCP tools
                          │  JSON AST (definitions, values)
                          ▼
   ┌──────────────────────────────────────────────────────┐
   │ rust/param  (reference evaluator, new)               │
   │  load + typecheck + cost bound → evaluate            │
   │  interface: evaluate(def, values, context)           │
   │    → { records, properties, outputs, diagnostics,    │
   │        sourceHash }                                  │
   └──────────────┬───────────────────────────────────────┘
                  │ procedural records (ADR 0007)
                  ▼
   rust/geometry: STEP-free recipe entry (new seam) → mesh
                  │
   ┌──────────────┴───────────┬──────────────────────────┐
   ▼                          ▼                          ▼
 IFCX adapter            IFC4 export adapter        viewer remesh
 (packages/ifcx hook)    (ADR 0015)                 (existing store)
```

- **`rust/param`** (new, deep). Owns the language, units, reference libm, op graph,
  variant tables, iteration bounds, migrations and `sourceHash`. Small interface:
  load a definition, evaluate it, migrate values between versions. Exposed through
  `@ifc-lite/wasm` like the other Rust modules; Rust is the source of truth per AGENTS.md.
- **STEP-free recipe entry in `rust/geometry`** (new seam). Today every authoring path
  writes STEP and re-meshes a STEP subgraph ([06 §3](research/06-ifclite-seams.md)).
  IFCX-native authoring ([ADR 0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md)) needs a
  public, decoder-free entry that takes procedural records and returns meshes, built on the
  existing owned plans. This is the research report's "Seam B" and is the largest
  engineering risk.
- **IFCX adapter in `packages/ifcx`**. One hook after composition (`index.ts`, after
  `composeIfcx`, before scene extraction) that finds instances carrying `ifcx::param`,
  checks their `sourceHash`, and re-evaluates or flags stale ones
  ([ADR 0008](adr/0008-always-baked-geometry.md)). Writer support for definitions and
  baked children. `bake.ts` must stop dropping `inherits` for `ifcx::param` content.
- **IFC4 export adapter**. Lowers evaluated instances to `IfcTypeProduct` +
  `RepresentationMaps` + `IfcMappedItem` + a parameter pset.
- **`packages/param-ts`** (new, independent). Second implementation of the expression
  language, units and variant tables only. Written from the spec, not ported from Rust.
- **Authoring surfaces**. Flow geometry nodes, viewer flex panel and grips, MCP tools,
  text syntax. All read and write the JSON AST; none is a source of truth.

### Seams and what callers learn

- Callers of `rust/param` learn one data shape (definition + values + context) and one
  result shape. They never see STEP, the mesher, or composition.
- The IFCX adapter is the only place that knows IFCX attribute keys. Unsettled IFCX alpha
  details (`null` vs `DELETE`, procedural record key names) are confined there
  ([05 Avoid](research/05-ifcx-ifc-parametrics.md)).
- The geometry entry is the only place that knows how procedural records become meshes.

### Leverage

The existing Rust kernel (extrusions, revolves, sweeps, booleans, half-spaces, 14 profile
families, mapped items), its cross-architecture determinism pins, IFCX composition with
`inherits` ([`composition.ts`](../../../packages/ifcx/src/composition.ts)), the layer
model that already treats `ifclite::derived` content as non-identity, the viewer's grip
and property-card patterns, the flow node graph, and the MCP tool surface.

## Milestones

Each milestone ends with conformance cases, a worked example file, and an ifc-lite demo.

| M | Scope | Exit criteria |
|---|---|---|
| M0 | Spec skeleton and harness. Expression language, units, reference libm, JSON AST, text syntax, conformance runner. `param-ts` for expressions. | Both evaluators pass the expression and unit suite bit-exactly. |
| M1 | Catalog products. Definitions, variant tables, ports, envelopes, `inherits`-based types, baked geometry, STEP-free geometry entry for extrude/revolve/sweep/boolean, viewer flex panel, IFC4 export, ETIM MC reference definitions for three high-volume classes. | A manufacturer table renders as instances in the viewer; IFC4 export opens in two third-party viewers; stale-hash detection works. |
| M2 | Hosted openings. Host inputs, anchors, void outputs, plan symbols and representation contexts, grips bound to parameters. | A door definition placed in an IFCX wall cuts it, re-evaluates when wall thickness changes, and exports with `IfcRelVoidsElement`. |
| M3 | Layered and linear systems. Path inputs, layer sets, profile sweeps along paths. Joins stay in the existing wall-join module, fed by declared anchors. | Wall and railing definitions along a polyline; joins resolve through the existing module. |
| M4 | Generative assemblies. Bounded iteration, key-derived child identity, curtain wall, stair, stud frame. | Data attached to a generated panel survives a count change. Decide whether the v2 Wasm profile is needed, with the cases the core could not express. |
| M5 | Distribution and interop. Static index, upgrade tool with migrations, IFC type recovery, Revit add-in exporter, flow round trip, MCP tools. Signing (v1.1). | A definition published, pinned, upgraded and migrated across two versions; one Revit family exported via the add-in evaluates in ifc-lite. |
| M6 | Proposal to buildingSMART with spec, conformance suite and two implementations. | Submitted. |

## Risks

| Risk | Mitigation |
|---|---|
| The STEP-free geometry entry opens performance-sensitive private code in `rust/geometry`. | Build on owned plans; perf verdict and determinism re-pins on every PR as AGENTS.md requires. Measure end-to-end before optimising. |
| Bit-exact scalars need a shared libm in two languages. | Use a small, published, correctly-rounded or table-specified function set; keep v1 functions few. |
| The declarative core cannot express real stairs or curtain walls. | M4 is the proving ground; Wasm profile designed but not shipped until M4 shows the need. |
| IFCX alpha keeps changing. | All IFCX keys behind one adapter; extension is optional so the core is never blocked. |
| Generated child identity breaks downstream data on regeneration. | Key-derived identity ([ADR 0012](adr/0012-bounded-iteration-and-generated-identity.md)) and a conformance case for it. |
| Nobody else implements it. | `param-ts` from the spec by a different author; publish the suite early; invite IfcOpenShell. |
| The `ifcx::` prefix implies bSI ownership before bSI agrees. | Open question O1 below. |

## Open questions still to settle

- O1. Can ifc-lite use the `ifcx::param` prefix before bSI adoption, or should it publish
  under an ifc-lite namespace and rename on adoption?
- O2. Which three ETIM MC classes go first in M1?
- O3. Who writes `param-ts` so it is genuinely independent of the Rust author?
- O4. How plan symbols relate to 3D: always derived by section, declared separately, or both
  with a consistency check.
- O5. Content licence floor: which grant must every published definition make for baked
  instances inside project deliverables.
