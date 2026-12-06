---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Authored 2D symbols per view, `section` optional

**Release:** v1.1 for `line`, `arc` and `polyline`. `section`, `fill` and `textAnchor` are named but
in no release yet.

## Context and Problem Statement

Practices are paid for drawings. A door that plans as a sliced mesh is unusable: swing
arcs, opening triangles in elevation, overhead and hidden lines are symbols, not sections.
The cut height belongs to the view, not to the object. `section` exists only in ifc-lite's
TypeScript and GPU code and emits no procedural records.

## Considered Options

* Authored 2D ops per view, `section` optional, a consistency lint
* Always derived by `section`
* Authored only, no relation to 3D

## Decision Outcome

Chosen option: "authored 2D with a lint".

* 2D ops are `line`, `arc` and `polyline` (v1.1,
  [Member kinds](../spec-sketch.md#member-kinds)). `fill` and `textAnchor` are named but have no
  row, so no release allows them yet ([Annex C](../spec-sketch.md#annex-c-open-items) item 37).
  Each 2D op has `class: cut` or `class: projection` and a `style` role (`frame`, `glazing`,
  `door-swing`, `hidden`, ...) that the host maps to its own line styles.
* `representations` entries are `{identifier, targetView?, when?, ops}`
  ([0009](0009-object-interface-anchors-ports-voids.md)). 2D uses `FootPrint` and
  `Annotation` with an IFC `targetView` (`PLAN_VIEW`, `ELEVATION_VIEW`, `SECTION_VIEW`).
  The baked child is named `FootPrint@PLAN_VIEW`. Window and door swings go in
  `FootPrint`. `Body` and `Clearance` stay 3D. The v1.0 bake profile holds only `Body` and
  `Clearance`; `FootPrint` and `Annotation` come in 1.1, `Axis` in 1.2.
* `targetView` maps to the IFC geometric representation subcontext; schema-specific
  export rules are in [0012](0012-ifc4-export.md).
* The cut height is a context of kind `viewCut`, fed by the bake profile and expressed in the
  object frame. 2D ops use `when` against it, for example to draw a high window dashed.
* `section` would be optional and derived from `Body`, for authors who need only a cut. It is
  pending: named, not yet specified, and not yet in any release
  ([spec sketch Annex C](../spec-sketch.md#annex-c-open-items)).
* A lint compares authored 2D extents with the `Body` footprint and warns past tolerance.
* Baked 2D will use `usd::usdgeom::basiscurves` for lines and meshes for fills. How one
  child carries several styled curve sets is open until v1.1. The v1.1 example file,
  [casement-in-wall.ifcx](../examples/casement-in-wall.ifcx), bakes 3D geometry with cut and
  void data and no authored 2D.

### Consequences

* Plan symbols such as swing arcs are stored as drawn and read without an evaluator.
* The view cut is data, so the drawing does not depend on ambient view settings.
* Authors maintain 2D next to 3D. The lint limits drift but does not prevent it.
* Each cut height needs its own 2D bake; the bake profile picks one.

### More Information

The `viewCut` context is in the [spec sketch](../spec-sketch.md#view-cut-and-authored-2d).
