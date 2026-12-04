---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authored 2D symbols per view, `section` optional

**Release:** v1.1.

Decided in review rounds 1 to 3; awaiting owner review. Plan question O4: ruled, awaiting
owner review.

## Context and Problem Statement

Practices are paid for drawings. A door that plans as a sliced mesh is unusable: swing
arcs, opening triangles in elevation, overhead and hidden lines are symbols, not sections.
The draft cut plans at a fixed `1 m` in the object frame, while the cut height belongs to
the view. `section` exists only in TS/GPU code in ifc-lite and emits no procedural records.

## Considered Options

* Authored 2D ops per view, `section` optional, a consistency lint
* Always derived by `section`
* Authored only, no relation to 3D

## Decision Outcome

Chosen option: "authored 2D with a lint".

* 2D ops: `line`, `arc`, `polyline`, `fill`, `textAnchor`. Each has `class: cut` or
  `class: projection` and a `style` role (`frame`, `glazing`, `door-swing`, `hidden`, ...)
  that the host maps to its own line styles.
* `representations` entries are `{identifier, targetView?, when?, ops}`
  ([0011](0011-object-interface-anchors-ports-voids.md)). 2D uses `FootPrint` and
  `Annotation` with an IFC `targetView` (`PLAN_VIEW`, `ELEVATION_VIEW`, `SECTION_VIEW`);
  the baked child is named `FootPrint@PLAN_VIEW`. Window and door swings go in `FootPrint`.
  `Body`, `Clearance` and `Axis` stay 3D; `Axis` uses `polyline3` and `arc3`.
* `targetView` maps to the IFC geometric representation subcontext. IFC2x3 has no
  `Clearance` identifier; IFC2x3 export drops that representation and says so.
* The cut height is the `viewCut` context, fed by the bake profile and expressed in the
  object frame. 2D ops use `when` against it, for example to draw a high window dashed.
* `section` is optional and derived from `Body`; authors use it where a cut is enough.
* A lint compares authored 2D extents with the `Body` footprint and warns past tolerance.
* Baked 2D uses `usd::usdgeom::basiscurves` for lines and meshes for fills, as hello-wall
  does for `Axis`. How one child carries several styled curve sets is open until v1.1;
  the v1.1 preview file bakes `Body` only.

### Consequences

* Good, because drawings look as practices expect and read without an evaluator.
* Good, because the view cut is data, so the same values always draw the same.
* Bad, because authors maintain 2D next to 3D; the lint limits drift but does not prevent
  it.
* Bad, because a bake per cut height multiplies 2D output; the bake profile picks one.

## Amendments

Round 2 (R2-8, R2-10): one representation list shape; `targetView` in child names; swing
in `FootPrint`; 3D curve ops for `Axis`; IFC2x3 identifier gaps stated; "closes O4"
becomes "ruled, awaiting owner review".

Round 3 (R3-1): marked v1.1; 2D bake carrier stated as open.
