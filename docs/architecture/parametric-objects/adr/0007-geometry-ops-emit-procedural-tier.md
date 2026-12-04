---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometry ops emit procedural records; the mesh is derived

**Release:** v1.0. `sweep`, `sweepLayers` and `clips` from v1.2; authored 2D ops and `Void` from v1.1.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

What does a definition's geometry graph produce? Two open, unmerged IFC5-development pull
requests propose procedural geometry as a tier above meshes, with the mesh always
derivable: PR #93 (a work-in-progress procedural vocabulary) and PR #130 (a minimal mesh
tier, opened by the owner of this standard)
([research 05](../research/05-ifcx-ifc-parametrics.md)). Neither is part of IFCX today.
ifc-lite's Rust kernel already implements the IFC procedural vocabulary.

## Considered Options

* Ops emit procedural records in ifcx-param's own schema; mesh derived from them
* A standard-specific CSG and sketch op set
* Ops emit meshes directly

## Decision Outcome

Chosen option: "procedural records". ifcx-param defines its own procedural record schema,
aligned with the open IFC5 proposals and with IFC geometry. Records are internal to the
evaluator: files store meshes ([0008](0008-always-baked-geometry.md)). Ops address named
anchors, datums and op outputs, never faces or edges.

Common fields on every op: `id` (required on `element` and `use`), `when` (inactive gives
an empty result), `emit` (default `true`), `at` (a rigid frame,
[0025](0025-geometric-types-and-transforms.md)), `material` on solids
([0021](0021-materials-and-layer-sets.md)), `clips: list<plane>` on solids.

| Group | Ops |
|---|---|
| Profiles | `rectangle`, `rectangleHollow`, `circle`, `circleHollow`, `polygon` |
| Solids | `extrude`, `revolve` (about local y), `sweep` (along a path), `block` (box between datums or values), `sweepLayers` ([0021](0021-materials-and-layer-sets.md)), `difference`, `union` |
| Structure | `group`, `place`, `mirror` (`of` is always a list), `switch`, `repeat` ([0012](0012-bounded-iteration-and-generated-identity.md)), `use` ([0019](0019-nested-definitions-and-slots.md)), `element` ([0020](0020-child-elements.md)) |
| 2D | `line`, `arc`, `polyline`, `fill`, `textAnchor`; optional derived `section` ([0022](0022-2d-symbols-and-representations.md)) |
| 3D curves | `polyline3`, `arc3` (for `Axis`) |

`block` lowers to an extrusion; `sweepLayers` lowers to one sweep per layer
([0021](0021-materials-and-layer-sets.md)). The v1.0 worked examples are the
[basin and elbow](../spec-sketch.md#worked-example-a-wall-hung-basin); the casement window
is the v1.1 preview ([spec sketch](../spec-sketch.md#worked-example-a-casement-window)). The
field-level catalogue with defaults is an M0 deliverable.

**Kernel.** Meshing calls the decoder-free API that `rust/geometry` already exports:
`extrude_profile`, `ClippingProcessor::subtract_mesh` and `clip_mesh`. An M0 check runs
that API on wasm32 and native and compares the output; it replaces the earlier spike, and
there is no STEP fallback. An op that API cannot serve is deferred to the release that
needs it. `revolve` (the v1.0 elbow) has no decoder-free entry today; it needs no boolean,
so `rust/param` tessellates it directly under the segment-count rules
([0006](0006-numeric-determinism.md)). This is unproven until M0.

### Consequences

* Good, because records lower to plain IFC geometry and IFC4 export is a lowering, not a
  conversion ([0015](0015-ifc4-export.md)).
* Good, because the existing Rust kernel meshes records through its public decoder-free
  API, with no STEP path ([0014](0014-ifcx-native-authoring-in-ifc-lite.md)).
* Good, because the record schema does not wait on IFCX; only the stored mesh does.
* Bad, because ifcx-param owns a record schema that may diverge from what IFC5 adopts.

## Amendments

Round 1 (findings G2-G7, G10, G11, P3, P7, T6): `use` replaces "mapped instance";
`element` and `repeat` over `element`; `when` on every op; `switch`, `group`, `place`,
`emit: false`; `at` as a rigid frame; `mirror` with fixed winding; `block`,
`sweepLayers`; `material` on solids; authored 2D ops; boolean overshoot and failure rule
([0006](0006-numeric-determinism.md)); PR citations say what the PRs are.

Round 2 (R2-1, R2-8): retitled. Records use ifcx-param's own schema and stay internal; the
IFCX procedural tier is not presented as an IFCX feature. Op catalogue table added with
common fields, `clips`, 3D curve ops, `mirror.of` as a list and empty results for an
inactive `when`. Field-level detail moved to M0.

Round 3 (R3-1, R3-6): meshing uses the public decoder-free API; the spike becomes an M0
wasm32 check; the STEP fallback is deleted; ops are marked by release.
