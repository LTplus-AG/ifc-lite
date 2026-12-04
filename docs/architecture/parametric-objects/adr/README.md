# ifcx-param ADRs

Architecture decision records in MADR 4 format. ifcx-param will be proposed to
buildingSMART, and reviewers there need each choice with the options it beat and the
evidence behind it. MADR 4 records considered options and consequences, so each decision
gets one file. Data shapes, hash preimages and limit tables are in the
[spec sketch](../spec-sketch.md); terms are defined in its [glossary](../spec-sketch.md#glossary).

ADRs 0001 to 0018 decide the standard. ADRs under [implementation/](implementation/) decide
how ifc-lite builds it and bind no other implementation.

Numbering is frozen from first publication. After that a decision is never renumbered: a
replaced ADR keeps its file and gets `status: superseded by NNNN`.

Status values:

- `accepted`: the owner decided it in the design interview. An "Awaiting owner
  ratification" line in the ADR names any part that changed in review since.
- `draft`: written during review, awaiting owner ratification.

Each ADR has a `**Release:**` line naming the first release it applies to: v1.0 catalog
products (M0 to M1d), v1.1 hosted openings (M2), v1.2 layered and linear systems (M3),
v1.3 generative assemblies (M4). Where parts of one decision arrive later, the line says so.
The cut of features into these releases was made in review and awaits owner ratification.

| ADR | Title | Release | Status |
|---|---|---|---|
| [0001](0001-ifcx-extension-namespace.md) | Optional IFCX extension "ifcx-param" under the publisher prefix `ifclite::param::` | v1.0 | accepted |
| [0002](0002-declarative-core-and-datums.md) | Declarative core, no constraint solver, datums for authoring, Wasm reserved for v2 | v1.0; datums v1.1 | accepted |
| [0003](0003-expression-language-units-and-geometric-types.md) | Typed, total expression language with units and geometric types | v1.0; paths v1.2 | accepted |
| [0004](0004-numeric-determinism.md) | Bit-exact scalars from one pinned math library, tolerant geometry | v1.0 | accepted |
| [0005](0005-geometry-ops-emit-procedural-tier.md) | Geometry ops emit procedural records; the mesh is derived | v1.0; some ops v1.1 to v1.3 | accepted |
| [0006](0006-always-baked-geometry.md) | Every successfully evaluated instance stores its geometry with its hashes | v1.0 | accepted |
| [0007](0007-types-instances-variant-tables-and-parameter-identity.md) | Types and instances via `inherits`, one attribute per parameter, tables and parameter identity | v1.0 | accepted |
| [0008](0008-context-through-declared-inputs.md) | Context only through declared inputs bound to published references | v1.1; `handedness` v1.0; `path`, `level`, `joins` v1.2 | accepted |
| [0009](0009-object-interface-anchors-ports-voids.md) | Object interface: anchors, outputs, ports, voids, envelopes, representations | v1.0; voids and hosts v1.1 | accepted |
| [0010](0010-composition-iteration-and-generated-identity.md) | Composition: nested definitions, child elements, bounded iteration and generated identity | v1.0; keyed shared use v1.1; repeat over element v1.3 | accepted |
| [0011](0011-versioning-distribution-and-resolution.md) | Exact versions and digests, offline-first resolution, explicit upgrades | v1.0; index, yanks and signing M5 | accepted |
| [0012](0012-ifc4-export.md) | IFC2x3/IFC4/IFC4.3 export: specific types, mapped items, parameters, library reference | v1.0; openings v1.1; IFC2x3 M5 | accepted |
| [0013](0013-conformance-and-second-implementation.md) | Conformance suite; Rust reference plus independent TypeScript evaluator | v1.0 | accepted |
| [0014](0014-importers.md) | Importers: ETIM MC, IFC type recovery, host exchange contract | v1.0; final contract and IFC type recovery M5 | accepted |
| [0015](0015-materials-and-layer-sets.md) | Materials, layer sets and profile sets | v1.0; layer and profile sets v1.2 | draft |
| [0016](0016-2d-symbols-and-representations.md) | Authored 2D symbols per view, `section` optional | v1.1 | draft |
| [0017](0017-resource-limits.md) | Normative resource profile | v1.0 | draft |
| [0018](0018-licence-and-output-grant.md) | Licences, output grant and disclaimer | v1.0 | draft |

## Implementation decisions (ifc-lite)

| ADR | Title | Release | Status |
|---|---|---|---|
| [0019](implementation/0019-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring in ifc-lite | v1.0; hosted edits v1.1; joins v1.2 | accepted |
| [0020](implementation/0020-authoring-surfaces.md) | Authoring surfaces round-trip through the stored form | v1.0; grips v1.1; node graph and MCP M5 | accepted |
| [0021](implementation/0021-runtime-ownership-and-performance.md) | param-runtime owns bindings, order, cache and dispatch; performance budget | v1.0 | draft |
