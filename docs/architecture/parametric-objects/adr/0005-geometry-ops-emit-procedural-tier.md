---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometry ops emit procedural records; the mesh is derived

**Release:** v1.0 for the op set below. `repeat` with keyed children sharing a `use`: v1.1. Authored 2D ops and `Void`: v1.1. `sweep`, `sweepLayers` and `clips`: v1.2. `repeat` over `element`: v1.3. 3D curve ops are not in v1.0.

**Awaiting owner ratification:** records use ifcx-param's own schema and stay inside the evaluator, and the op set is cut by release.

## Context and Problem Statement

What does a definition's geometry graph produce? IFC5-development PR #93, open and
unmerged, proposes procedural geometry as a tier above meshes, with the mesh always
derivable ([research 05](../research/05-ifcx-ifc-parametrics.md)). PR #130, also open, is
the owner's own proposal for a minimal mesh tier. Neither is part of IFCX today. ifc-lite's
Rust kernel already implements the IFC procedural vocabulary.

## Considered Options

* Ops emit procedural records in ifcx-param's own schema; the mesh is derived from them
* A standard-specific CSG and sketch op set
* Ops emit meshes directly

## Decision Outcome

Chosen option: "procedural records". ifcx-param defines its own procedural record schema,
aligned with PR #93 and with IFC geometry. Records are internal to the evaluator: files
store meshes ([0006](0006-always-baked-geometry.md)). Ops address named anchors, datums and
op outputs, never faces or edges.

Common fields on every op: `id` (required on `element` and `use`), `when` (inactive gives
an empty result), `emit` (default `true`), `at` (a rigid frame,
[0003](0003-expression-language-units-and-geometric-types.md)), `material` on solids
([0015](0015-materials-and-layer-sets.md)), `clips: list<plane>` on solids.

| Group | Ops |
|---|---|
| Profiles | `rectangle`, `rectangleHollow`, `circle`, `circleHollow`, `polygon` |
| Solids | `extrude`, `revolve` (about local y), `block` (box between datums or values), `difference`, `union`; later `sweep`, `sweepLayers` ([0015](0015-materials-and-layer-sets.md)) |
| Structure | `group`, `place`, `mirror` (`of` is always a list), `switch`, `repeat` and `use` and `element` ([0010](0010-composition-iteration-and-generated-identity.md)) |
| 2D | `line`, `arc`, `polyline`, `fill`, `textAnchor`; optional derived `section` ([0016](0016-2d-symbols-and-representations.md)) |

`block` lowers to an extrusion. The v1.0 worked examples are a wall-hung basin and a pipe
elbow ([examples](../examples/README.md)). The field-level catalogue with defaults is an M0
deliverable.

**Kernel.** Meshing will call the decoder-free API that `rust/geometry` already exports:
`extrude_profile` (`extrusion.rs`), `ClippingProcessor::clip_mesh` and
`ClippingProcessor::subtract_operand` (`csg/mod.rs`) for `difference`, and `union`
(`kernel/mesh_bridge.rs`). A boolean that trips the kernel budget must surface as an
evaluation failure; exposing that trip is an M0.5 work item. An M0 check will run this API,
`union` included, on wasm32 and native and compare the output; it also decides whether
degraded fallbacks count as failure. There is no STEP fallback. `revolve` has no
decoder-free entry today; it needs no boolean, so `rust/param` will tessellate it directly
under the segment-count rules ([0004](0004-numeric-determinism.md)). None of this has run
yet.

### Consequences

* Good, because records lower to plain IFC geometry, and IFC4 export is a lowering, not a
  conversion ([0012](0012-ifc4-export.md)).
* Good, because the existing Rust kernel's public API is planned to mesh records with no
  STEP path; the M0 check will show which ops it serves.
* Good, because the record schema does not wait on IFCX; only the stored mesh does.
* Bad, because ifcx-param owns a record schema that may diverge from what IFC5 adopts.
