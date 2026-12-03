---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometry ops emit IFCX procedural records; the mesh is derived

Decided in hillclimb round 1; awaiting owner review. The original decision was accepted
on 2026-12-04; round 1 amendments are listed at the end.

## Context and Problem Statement

What does a definition's geometry graph produce? Two open, unmerged IFC5-development pull
requests propose procedural geometry as a tier above meshes, with the mesh always
derivable: PR #93 (a work-in-progress procedural vocabulary) and PR #130 (a minimal mesh
tier, opened by the owner of this standard)
([research 05](../research/05-ifcx-ifc-parametrics.md)). Neither is part of IFCX today.
ifc-lite's Rust kernel already implements the IFC procedural vocabulary.

## Considered Options

* Ops emit IFCX procedural-tier records; mesh derived from them
* A standard-specific CSG and sketch op set
* Ops emit meshes directly

## Decision Outcome

Chosen option: "procedural-tier records". The v1 op catalogue mirrors IFC geometry:
parameterised profiles, arbitrary profiles from point lists, extrude, revolve, sweep along
a path, boolean difference/union, half-space clip, `use` of another definition, plus
`repeat` ([0012](0012-bounded-iteration-and-generated-identity.md)). Ops address named
anchors, datums and op outputs, never faces or edges.

### Consequences

* Good, because output is plain IFC geometry and IFC4 export is a lowering, not a
  conversion ([0015](0015-ifc4-export.md)).
* Good, because the existing Rust kernel evaluates it once a STEP-free entry exists
  ([0014](0014-ifcx-native-authoring-in-ifc-lite.md)).
* Bad, because the procedural tier's IFCX key names are not settled. ifc-lite keeps them
  behind its IFCX adapter until they are; until then only the mesh is written to files.

## Amendments

Round 1 (findings G2-G7, G10, G11, P3, P7, T6). Ops added or changed:

* `use` replaces "mapped instance": it inserts another definition by `ref@version+digest`
  or through a typed slot ([0019](0019-nested-definitions-and-slots.md)).
* `element` declares a child IFCX element with class, properties and representations;
  `repeat` over `element` generates children ([0020](0020-child-elements.md)).
* `when` on every op and representation; `switch` selects one op by an enum or table key.
  `group`, `place` and `emit: false` let one op be defined once and placed by others.
* `at` is a rigid frame; `mirror` is an op with fixed winding
  ([0025](0025-geometric-types-and-transforms.md)).
* `block` (axis-aligned box between datums or values) and `sweepLayers`
  ([0021](0021-materials-and-layer-sets.md)) are sugar that lowers to extrusions.
* `material` on every solid op ([0021](0021-materials-and-layer-sets.md)).
* Authored 2D ops `line`, `arc`, `polyline`, `fill`, `textAnchor`. `section` is optional
  and derived ([0022](0022-2d-symbols-and-representations.md)).
* Boolean semantics: voids overshoot, failure is an evaluation error
  ([0006](0006-numeric-determinism.md)).
* Context: the PR citations now say what the PRs are.
