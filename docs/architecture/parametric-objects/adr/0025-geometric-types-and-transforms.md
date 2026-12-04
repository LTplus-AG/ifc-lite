---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometric types, rigid frames and mirror

**Release:** v1.0. `path` and the path functions are v1.2.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

The draft could only `translate`. Casement hinge sides, door handing, pipe elbows, posts
on a curved railing and mullion orientation need rotation, frames from anchors and
mirroring. The language had no point, vector, frame or path type and no way to build a
list. Mirroring flips winding, and ifc-lite's retained path refuses transforms with
negative determinant (`rust/geometry` `document/retained_sweep.rs`).

## Considered Options

* Value types for points, vectors, frames and paths; `at` as a rigid frame; `mirror` as
  an op
* 4×4 matrices as plain lists
* Translation only, rotation through anchors

## Decision Outcome

Chosen option: "geometric value types, rigid frames, `mirror` op".

* Types: `point` (3 lengths), `vector` (3 dimensionless or 3 lengths), `frame` (origin,
  axis, refDirection) and `path` (a start point and line or arc segments). 2D ops use
  `point2`. IFCX encodings are in the [spec sketch](../spec-sketch.md#ifcx-carrier).
* Functions: `length(path)`, `pointAt(path, s)`, `tangentAt(path, s)`, `frameAt(path, s)`,
  `offsetPath(path, dy, dz)`. `s` is arc length in metres. `frameAt` has X along the
  tangent, Z the world up projected perpendicular to X, Y = Z × X. Arc-length functions
  are specified over the reference libm ([0006](0006-numeric-determinism.md)).
* `at` is a rigid frame: `origin`, `axis` (local z), `refDirection` (local x), or `origin`
  plus `rotate: {axis, angle}`. Frames compose parent first. A non-orthogonal or
  zero-length axis is an evaluation error.
* `mirror` is an op with a plane and `of`, always a list of op ids. Its output keeps
  outward normals, and any placement it writes keeps determinant +1: the mirrored mesh is
  baked, the frame stays rigid.
* Mirroring a `use` passes the reserved context `handedness: mirrored`; the child is
  placed at the reflected frame with local x negated. `handedness` enters `sourceHash`
  when an expression in the definition or a nested one names it, and always for an
  element produced by a `use`.
* Handedness for `left`/`right` options follows the object frame in
  [0011](0011-object-interface-anchors-ports-voids.md).
* Angle is its own dimension in radians ([0005](0005-units-in-type-system.md)), so a pipe
  elbow's revolve angle type-checks.

### Consequences

* Good, because railings, stairs, elbows and handed doors become expressible in the core.
* Good, because rigid placements stay compatible with the retained path and IFC mapped
  items.
* Bad, because mirrored components cannot share a mapped representation with the
  unmirrored one; they bake their own body.

## Amendments

Round 2 (R2-8): path encoding; arc length and `frameAt` axes defined; `offsetPath`;
`mirror.of` is a list; reserved `handedness` and the reflected-frame rule; named bindings
moved to [0010](0010-context-through-declared-inputs.md).

Round 3 (R3-1, R3-2): `handedness` inclusion rule; paths marked v1.2.
