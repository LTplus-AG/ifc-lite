---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authored 2D symbols per view, `section` optional

Decided in hillclimb round 1; awaiting owner review. Closes plan question O4.

## Context and Problem Statement

Practices are paid for drawings. A door that plans as a sliced mesh is unusable: swing
arcs, opening triangles in elevation, overhead and hidden lines are symbols, not sections
(findings P3, G10). The draft cut plans at a fixed `1 m` in the object frame, while the cut
height belongs to the view. `section` exists only in TS/GPU code in ifc-lite and emits no
procedural records.

## Considered Options

* Authored 2D ops per view, `section` optional, a consistency lint
* Always derived by `section`
* Authored only, no relation to 3D

## Decision Outcome

Chosen option: "authored 2D with a lint".

* 2D ops: `line`, `arc`, `polyline`, `fill`, `textAnchor`. Each has `class: cut` or
  `class: projection` and a `style` role (`frame`, `glazing`, `door-swing`, `hidden`, ...)
  that the host maps to its own line styles.
* Representations use IFC identifiers: `FootPrint` and `Annotation` for 2D, with an IFC
  `targetView` (`PLAN_VIEW`, `ELEVATION_VIEW`, `SECTION_VIEW`). `Body`, `Axis` and
  `Clearance` stay 3D.
* The cut height is a declared `viewCut` context input, fed by the project's bake
  profile. 2D ops use `when` against it, for example to draw a high window dashed.
* `section` is optional and derived from Body; authors use it where a cut is enough.
* A lint compares authored 2D extents with the Body footprint and warns past tolerance.
* Baked 2D uses `usd::usdgeom::basiscurves` for lines and meshes for fills, as hello-wall
  does for `Axis`.

### Consequences

* Good, because drawings look as practices expect and read without an evaluator.
* Good, because the view cut is data, so the same values always draw the same.
* Bad, because authors maintain 2D next to 3D; the lint limits drift but does not prevent
  it.
* Bad, because a bake per cut height multiplies 2D output; the bake profile picks one.
