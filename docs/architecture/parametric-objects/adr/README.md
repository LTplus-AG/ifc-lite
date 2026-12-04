# ifcx-param ADRs

MADR 4. One decision per file, numbered, never renumbered. One-line summaries are in the
[plan](../plan.md#decisions-at-a-glance); detail beyond an ADR is in the
[spec sketch](../spec-sketch.md).

Status values:

- `accepted`: an owner decision from the design interview, unchanged since.
- `proposed`: added or changed in a [review round](../hillclimb.md); awaits owner
  review. A review ruling is not owner ratification.
- `superseded by NNNN`: the file stays and points to its replacement.

Each amended ADR lists its changes per round under "Amendments", citing ruling ids (R1-n,
R2-n, R3-n) and finding ids (for example R3-SEC-1) from [hillclimb.md](../hillclimb.md).

Each ADR has a `**Release:**` line naming the first release it applies to: v1.0 catalog
products (M0 to M1d), v1.1 hosted openings (M2), v1.2 layered and linear systems (M3),
v1.3 generative assemblies (M4). Where parts of one decision arrive later, the line says so.

| ADR | Title | Release | Status |
|---|---|---|---|
| [0001](0001-record-decisions-in-madr.md) | Record ifcx-param decisions as MADR 4 | all | accepted |
| [0002](0002-ifcx-extension-namespace.md) | Optional IFCX extension "ifcx-param" under the publisher prefix `ifclite::param::` | v1.0 | proposed |
| [0003](0003-declarative-core-no-solver.md) | Declarative core, no constraint solver, Wasm reserved for v2 | v1.0; datums v1.1 | proposed |
| [0004](0004-expression-language.md) | Typed, total expression language with a JSON AST | v1.0 | proposed |
| [0005](0005-units-in-type-system.md) | Units are part of the type system | v1.0 | proposed |
| [0006](0006-numeric-determinism.md) | Bit-exact scalars, tolerant geometry | v1.0 | proposed |
| [0007](0007-geometry-ops-emit-procedural-tier.md) | Geometry ops emit procedural records; the mesh is derived | v1.0; some ops v1.1, v1.2 | proposed |
| [0008](0008-always-baked-geometry.md) | Every instance stores evaluated geometry with its hashes | v1.0 | proposed |
| [0009](0009-types-instances-and-variant-tables.md) | Types and instances via `inherits`; one attribute per parameter; variant tables | v1.0 | proposed |
| [0010](0010-context-through-declared-inputs.md) | Context only through declared inputs bound to published references | v1.1; `handedness` v1.0 | proposed |
| [0011](0011-object-interface-anchors-ports-voids.md) | Object interface: anchors, outputs, ports, voids, envelopes, representations | v1.0; voids and hosts v1.1 | proposed |
| [0012](0012-bounded-iteration-and-generated-identity.md) | Bounded iteration and key-derived identity for generated children | v1.0; keyed children v1.1 | proposed |
| [0013](0013-versioning-and-distribution.md) | Exact versions and digests, explicit upgrades, static index | v1.0; index and signing M5 | proposed |
| [0014](0014-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring in ifc-lite | v1.0 | proposed |
| [0015](0015-ifc4-export.md) | IFC2x3/IFC4/IFC4.3 export: specific types, mapped items, parameters, library reference | v1.0; openings v1.1; IFC2x3 M5 | proposed |
| [0016](0016-conformance-and-second-implementation.md) | Conformance suite; Rust reference plus independent TypeScript evaluator | v1.0 | proposed |
| [0017](0017-authoring-surfaces.md) | Authoring surfaces round-trip through the stored form | v1.0; grips v1.1; MCP M5 | proposed |
| [0018](0018-importers.md) | Importers: ETIM MC, IFC type recovery, host exchange contract | v1.0; contract M5 | proposed |
| [0019](0019-nested-definitions-and-slots.md) | Nested definitions through `use` and typed slots | v1.0 | proposed |
| [0020](0020-child-elements.md) | Child elements through the `element` op | v1.0; repeat over element v1.3 | proposed |
| [0021](0021-materials-and-layer-sets.md) | Materials, layer sets and profile sets | v1.0; layer and profile sets v1.2 | proposed |
| [0022](0022-2d-symbols-and-representations.md) | Authored 2D symbols per view, `section` optional | v1.1 | proposed |
| [0023](0023-datums-authoring-without-solver.md) | Datums: reference planes without a solver | v1.1 | proposed |
| [0024](0024-parameter-identity-labels-ui.md) | Parameter identity, labels and UI hints | v1.0 | proposed |
| [0025](0025-geometric-types-and-transforms.md) | Geometric types, rigid frames and mirror | v1.0; paths v1.2 | proposed |
| [0026](0026-resource-limits.md) | Normative resource profile | v1.0 | proposed |
| [0027](0027-definition-resolution-and-trust.md) | Offline-first definition resolution by digest; trust in v1 | v1.0 | proposed |
| [0028](0028-licence-and-output-grant.md) | SPDX licence plus a mandatory fixed output grant | v1.0 | proposed |
| [0029](0029-runtime-ownership-and-performance.md) | param-runtime owns bindings, order, cache and dispatch; performance budget | v1.0 | proposed |
