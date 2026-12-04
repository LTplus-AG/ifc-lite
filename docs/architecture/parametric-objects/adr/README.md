# ifcx-param ADRs

MADR 4. One decision per file, numbered, never renumbered. One-line summaries are in the
[plan](../plan.md#decisions-at-a-glance); detail beyond an ADR is in the
[spec sketch](../spec-sketch.md).

Status values:

- `accepted`: an owner decision from the design interview, unchanged since.
- `proposed`: added or changed in a [hillclimb](../hillclimb.md) round; awaits owner
  review. A director ruling is not owner ratification.
- `superseded by NNNN`: the file stays and points to its replacement.

Each amended ADR lists its changes per round under "Amendments", citing ruling ids (R1-n,
R2-n) and finding ids (for example R2-SEC-1) from [hillclimb.md](../hillclimb.md).

| ADR | Title | Status |
|---|---|---|
| [0001](0001-record-decisions-in-madr.md) | Record ifcx-param decisions as MADR 4 | accepted |
| [0002](0002-ifcx-extension-namespace.md) | Optional IFCX extension "ifcx-param" under the publisher prefix `ifclite::param::` | proposed |
| [0003](0003-declarative-core-no-solver.md) | Declarative core, no constraint solver, Wasm reserved for v2 | proposed |
| [0004](0004-expression-language.md) | Typed, total expression language with a JSON AST | proposed |
| [0005](0005-units-in-type-system.md) | Units are part of the type system | proposed |
| [0006](0006-numeric-determinism.md) | Bit-exact scalars, tolerant geometry | proposed |
| [0007](0007-geometry-ops-emit-procedural-tier.md) | Geometry ops emit procedural records; the mesh is derived | proposed |
| [0008](0008-always-baked-geometry.md) | Every instance stores evaluated geometry with its hashes | proposed |
| [0009](0009-types-instances-and-variant-tables.md) | Types and instances via `inherits`; one attribute per parameter; variant tables | proposed |
| [0010](0010-context-through-declared-inputs.md) | Context only through declared inputs bound to published references | proposed |
| [0011](0011-object-interface-anchors-ports-voids.md) | Object interface: anchors, outputs, ports, voids, envelopes, representations | proposed |
| [0012](0012-bounded-iteration-and-generated-identity.md) | Bounded iteration and key-derived identity for generated children | proposed |
| [0013](0013-versioning-and-distribution.md) | Exact versions and digests, explicit upgrades, static index | proposed |
| [0014](0014-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring in ifc-lite | proposed |
| [0015](0015-ifc4-export.md) | IFC2x3/IFC4/IFC4.3 export: specific types, mapped items, parameters, library reference | proposed |
| [0016](0016-conformance-and-second-implementation.md) | Conformance suite; Rust reference plus independent TypeScript evaluator | proposed |
| [0017](0017-authoring-surfaces.md) | Authoring surfaces round-trip through the stored form | proposed |
| [0018](0018-importers.md) | Importers: ETIM MC, IFC type recovery, host exchange contract | proposed |
| [0019](0019-nested-definitions-and-slots.md) | Nested definitions through `use` and typed slots | proposed |
| [0020](0020-child-elements.md) | Child elements through the `element` op | proposed |
| [0021](0021-materials-and-layer-sets.md) | Materials, layer sets and profile sets | proposed |
| [0022](0022-2d-symbols-and-representations.md) | Authored 2D symbols per view, `section` optional | proposed |
| [0023](0023-datums-authoring-without-solver.md) | Datums: reference planes without a solver | proposed |
| [0024](0024-parameter-identity-labels-ui.md) | Parameter identity, labels and UI hints | proposed |
| [0025](0025-geometric-types-and-transforms.md) | Geometric types, rigid frames and mirror | proposed |
| [0026](0026-resource-limits.md) | Normative resource profile | proposed |
| [0027](0027-definition-resolution-and-trust.md) | Offline-first definition resolution by digest; trust in v1 | proposed |
| [0028](0028-licence-and-output-grant.md) | SPDX licence plus a mandatory fixed output grant | proposed |
| [0029](0029-runtime-ownership-and-performance.md) | param-runtime owns bindings, order, cache and dispatch; performance budget | proposed |
