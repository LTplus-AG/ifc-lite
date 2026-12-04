# ifcx-param ADRs

Architecture decision records in MADR 4 format. ifcx-param may later be submitted to
buildingSMART, and readers there would need each choice with the options it beat and the
evidence behind it. MADR 4 records considered options and consequences, so each decision
gets one file. Data shapes, hash preimages and limit tables are in the
[spec sketch](../spec-sketch.md); terms are defined in its [glossary](../spec-sketch.md#glossary).

ADRs 0001 to 0018 decide the standard. ADRs under
[implementation/](#implementation-decisions-ifc-lite) decide how ifc-lite builds it and bind no
other implementation.

Numbering is frozen from first publication. After that a decision is never renumbered: a
replaced ADR keeps its file and gets `status: superseded by NNNN`.

Status values: `draft` means the record is the author's current position and open to comment;
`accepted` would mean the author has settled it after comment. Neither means any standards
group has agreed to it. Every ADR is currently a draft; the last column names the main
choices it records.

Each ADR has a `**Release:**` line that summarises the [releases](../README.md#releases) it
covers. The release of each construct is in the Release columns of the
[spec sketch](../spec-sketch.md)'s tables, which govern where a summary differs. M0 to M5
are milestones of the ifc-lite [implementation plan](../implementation.md#milestones), which
gives each one's release and binds no other implementation.

| ADR | Title | Release | Status | Main choices |
|---|---|---|---|---|
| [0001](0001-ifcx-extension-namespace.md) | Optional IFCX extension "ifcx-param" under the neutral prefix `ifcxparam::` | v1.0 | draft | neutral prefix `ifcxparam::`, namespace control open; inlined schemas and empty imports; last layer wins; enums typed `String`; publisher keys for properties the stock schemas lack |
| [0002](0002-declarative-core-and-datums.md) | Declarative core, no constraint solver, datums for authoring | v1.0; datums v1.1; frame datums v1.3 | draft | no solver; datums as the authoring answer (v1.1); Wasm only a future investigation |
| [0003](0003-expression-language-units-and-geometric-types.md) | Typed expression language with units, load-time cost checks and geometric types | v1.0; paths v1.2 | draft | source and canonical forms, lowering, radian base, geometric types, division keeps dimensions |
| [0004](0004-numeric-determinism.md) | Bit-identical scalars from one pinned math library, tolerant geometry | v1.0 | draft | one pinned math library for bit-identical scalars |
| [0005](0005-geometry-ops-emit-procedural-tier.md) | Geometry ops emit procedural records; the mesh is derived | v1.0; some ops v1.1 and v1.2 | draft | own record schema inside the evaluator; ops split by release; supplied meshes placed and unioned, never in a `difference` operand (load or evaluation error; `use` cases partly open) |
| [0006](0006-always-baked-geometry.md) | Every successfully evaluated instance stores its geometry with its hashes | v1.0 | draft | content-derived paths, stamp dependencies, `Clearance` bake, compaction rule, `unverified` reader status |
| [0007](0007-types-instances-variant-tables-and-parameter-identity.md) | Types and instances via `inherits`, one attribute per parameter, tables and parameter identity | v1.0 | draft | catalog packages and roles, classification, optional inputs, unset rule, URIs as schedule identity |
| [0008](0008-context-through-declared-inputs.md) | Context only through declared inputs bound to published references | v1.1; `handedness` v1.0; `level`, `joins` v1.2 | draft | named bindings, host outputs, join record, `handedness` |
| [0009](0009-object-interface-anchors-ports-voids.md) | Object interface: anchors, outputs, ports, voids, envelopes, representations | v1.0; outputs, voids, hosts, anchor bindings v1.1 | draft | ETIM port fields, `Clearance` envelopes, `BodyBase`/`Body` cutting |
| [0010](0010-composition-iteration-and-generated-identity.md) | Composition: nested definitions, child elements, bounded iteration and generated identity | v1.0; `element`, `place`, `mirror` and keyed shared use v1.1; repeat over element v1.3 | draft | `use` with slots, `element`, UUIDv5 identity, keys required around `use` and `element` |
| [0011](0011-versioning-distribution-and-resolution.md) | Exact versions and digests, resolution without network by default, explicit upgrades | v1.0; index, yanks and signing M5 | draft | digest resolution, local pin lists, catalog packages pinned by the type node, a language string per release |
| [0012](0012-ifc4-export.md) | IFC4/IFC4.3 export (IFC2x3 later): specific types, mapped items, parameters, library reference | v1.0; openings v1.1; IFC2x3 M5 | draft | per-schema library references, classification, baked-only hosts, type-level port rule, settable-attribute allowlist, catalog fields in their own set; mapping rules in [export-ifc4.md](../export-ifc4.md) |
| [0013](0013-conformance-and-second-implementation.md) | Conformance suite; Rust reference plus a second TypeScript evaluator | v1.0 | draft | per-role pass criteria; `param-ts` parity at M4; shared math library |
| [0014](0014-importers.md) | Host exchange contract and ETIM MC reference definitions | v1.0; final contract M5 | draft | ETIM MC importer in M1b; bounded formula parsing; CLI plans in the implementation plan |
| [0015](0015-materials-and-layer-sets.md) | Materials, layer sets and profile sets | v1.0; layer and profile sets v1.2 | draft | `material` input as a node reference; baked parts per material; layer and profile sets as input types (v1.2) |
| [0016](0016-2d-symbols-and-representations.md) | Authored 2D symbols per view, `section` optional | v1.1; `section` pending | draft | authored 2D ops per view with a lint; `FootPrint` and `Annotation` in v1.1; `section` pending |
| [0017](0017-resource-limits.md) | Resource profile | v1.0 | draft | semantic counters and watchdogs; per-file limits leave instances pending |
| [0018](0018-licence-and-output-grant.md) | Licences, output grant and disclaimer | v1.0 | draft | specification text CC BY 4.0, reference code MPL-2.0; SPDX `licence` per document; recommended output grant, required on a data package; `disclaimer` |

## Implementation decisions (ifc-lite)

| ADR | Title | Release | Status | Main choices |
|---|---|---|---|---|
| [0019](implementation/0019-ifcx-native-authoring-in-ifc-lite.md) | IFCX-native authoring in ifc-lite | v1.0; hosted edits v1.1; joins v1.2 | draft | public geometry API only, no STEP fallback; failure keeps the stored body |
| [0020](implementation/0020-authoring-surfaces.md) | Authoring surfaces round-trip through the stored form | v1.0; grips v1.1; node graph and MCP M5 | draft | text and AST forms; grips from datums; MCP publish needs a person |
| [0021](implementation/0021-runtime-ownership-and-performance.md) | param-runtime owns bindings, order, cache and dispatch; performance budget | v1.0 | draft | param-runtime owns bindings, order, cache and worker dispatch; `rust/param` stays a pure evaluator |
