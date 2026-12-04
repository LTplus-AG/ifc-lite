---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometry ops emit procedural records; the mesh is derived

**Release:** v1.0 for the ops marked v1.0 below. `repeat` with keyed children sharing a `use`: v1.1. Authored 2D ops, datums and `Void`: v1.1. `sweep`, `sweepLayers` and `clips`: v1.2. `repeat` over `element`: v1.3. 3D curve ops are not in v1.0.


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
store meshes ([0006](0006-always-baked-geometry.md)). Ops address named anchors and op
outputs (from v1.1 also datums), never faces or edges.

Common fields on every op (v1.0): `id` (required on `element` and `use`), `when` (inactive
gives an empty result), `emit` (default `true`), `at` (a rigid frame,
[0003](0003-expression-language-units-and-geometric-types.md)), `material` on solids
([0015](0015-materials-and-layer-sets.md)). From v1.2 solids also take `clips: list<plane>`.

| Group | Release | Ops |
|---|---|---|
| Profiles | v1.0 | `rectangle`, `rectangleHollow`, `circle`, `circleHollow`, `polygon` |
| Solids | v1.0 | `extrude`, `revolve` (about local y), `block` (box between values; between datums from v1.1), `difference`, `union` |
| Structure | v1.0 | `group`, `place`, `mirror` (`of` is always a list), `switch`, `repeat`, `use`, `element` ([0010](0010-composition-iteration-and-generated-identity.md) gives the release of each `repeat` form) |
| 2D | v1.1 | `line`, `arc`, `polyline`, `fill`, `textAnchor`; optional derived `section` ([0016](0016-2d-symbols-and-representations.md)) |
| Sweeps | v1.2 | `sweep`, `sweepLayers` ([0015](0015-materials-and-layer-sets.md)) |

`block` lowers to an extrusion. The v1.0 worked examples are a wall-hung basin and a pipe
elbow ([examples](../examples/README.md)). The field-level catalogue with defaults is an M0
deliverable.

**Kernel.** A kernel meshes records under the segment-count rules
([0004](0004-numeric-determinism.md)). A boolean the kernel rejects is an evaluation
failure; a boolean cancelled by a work budget leaves the instance pending
([0017](0017-resource-limits.md)). For ifc-lite, M0 will determine what the existing public
geometry API can support, including budget-failure reporting; the per-op mapping is in the
[implementation plan](../implementation.md#geometry-through-the-public-api). None of this
has run.

### Consequences

* The proposed exporter maps supported extrusions to `IfcExtrudedAreaSolid`
  and can use stored meshes for other bodies under its export rules
  ([0012](0012-ifc4-export.md)).
* The record schema is independent of any one kernel.
* The record schema does not wait on IFCX; only the stored mesh does.
* ifcx-param owns a record schema that may diverge from what IFC5 adopts.
