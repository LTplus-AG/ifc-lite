---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Geometric types, rigid frames and mirror

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

The draft could only `translate`. Casement hinge sides, door handing, pipe elbows, posts
on a curved railing and mullion orientation need rotation, frames from anchors and
mirroring. The language had no point, vector, frame or path type and no way to build a
list, so "posts at most 1.2 m apart along a curve" could not be written (findings G2, G7,
G14, G15). Mirroring flips winding, and ifc-lite's retained path refuses transforms with
negative determinant (`rust/geometry` `document/retained_sweep.rs`).

## Considered Options

* Value types for points, vectors, frames and paths; `at` as a rigid frame; `mirror` as
  an op
* 4×4 matrices as plain lists
* Translation only, rotation through anchors

## Decision Outcome

Chosen option: "geometric value types, rigid frames, `mirror` op".

* Types: `point` (3 lengths), `vector` (3 dimensionless or 3 lengths), `frame` (origin,
  axis, refDirection) and `path` (polyline or arcs). 2D ops use `point2`.
* Functions: `length(path)`, `pointAt(path, s)`, `tangentAt(path, s)`, `frameAt(path, s)`,
  `range(n, max)` and `map(list, x => expr, max)`. Arc-length functions are specified over
  the reference libm ([0006](0006-numeric-determinism.md)).
* `at` is a rigid frame: `origin`, `axis` (local z), `refDirection` (local x), or `origin`
  plus `rotate: { axis, angle }`. Frames compose parent first. A non-orthogonal or
  zero-length axis is an evaluation error.
* `mirror` is an op with a plane. Its output has fixed winding (outward normals kept), and
  any placement it writes keeps determinant +1: the mirrored mesh is baked, the frame
  stays rigid. Mirroring a `use` passes `handedness: mirrored` to the nested evaluation,
  which enters its `sourceHash`.
* Handedness for `left`/`right` options follows the object frame in
  [0011](0011-object-interface-anchors-ports-voids.md#amendments).
* Several named context bindings of one kind are allowed (`base: level`, `top: level`).
* Angle is its own dimension ([0005](0005-units-in-type-system.md)), so a pipe elbow's
  revolve angle type-checks.

### Consequences

* Good, because railings, stairs, elbows and handed doors become expressible in the core.
* Good, because rigid placements stay compatible with the retained path and IFC mapped
  items.
* Bad, because mirrored components cannot share a mapped representation with the
  unmirrored one; they bake their own body.
