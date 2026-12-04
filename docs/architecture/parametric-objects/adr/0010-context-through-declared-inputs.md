---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Context only through declared inputs bound to published references

**Release:** v1.1. The reserved `handedness` context is v1.0; `path`, `level` and `joins`
are v1.2.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

A door needs its wall's thickness; a wall needs a path and level heights. GDL scripts read
view, scale and story globals, so the same stored values draw differently
([02](../research/02-gdl-pythonparts.md)). CATIA scaled because parts bind to published
skeleton geometry, not faces ([04](../research/04-catia-mcad-codecad.md)).

## Considered Options

* Declared, typed context inputs bound to named published references
* Host element only
* No context

## Decision Outcome

Chosen option: "declared context inputs". A definition lists its context inputs (`host`,
`path`, `level`, `grid`, `anchor`, `viewCut`, `joins`) with the fields it reads from each.
The evaluator receives resolved values only; nothing else in the model is readable.
Binding cycles are a validation error.

* **Host from the parent.** A hosted occurrence is a child of its host, as in hello-wall.
* **Other context** binds through
  `ifclite::param::bind::<definitionKey>::<contextName>` to a node and an optional anchor
  (`{node: {ref: <path>}, anchor?}`). Several bindings of one kind are allowed by name
  (`base: level`, `top: level`).
* **Values come from interface outputs, anchors and parameters only.** A parametric host
  provides its `interface.outputs` (a wall's `thickness`), recorded in its derived record; a
  plain host provides a declared attribute (for example `bsi::ifc::prop::Width`). Never
  measured geometry.
* **View cut** is fed by the project's bake profile; its `height` is a local plane in the
  object frame. Hosted placements are upright in v1.1.
* **Joins** are a list of `{end, plane: {point, normal}, mode: butt | miter}`, applied as
  `clips` on solids ([0021](0021-materials-and-layer-sets.md)).
* **`handedness`** (`normal` or `mirrored`) is a reserved context every definition may
  read ([0025](0025-geometric-types-and-transforms.md)).
* `isBound(context)` tests an optional context; reading an unbound one is an error.

Resolved context values enter `sourceHash`. `handedness` enters it when an expression in the
definition or a nested one names it, and always for an element produced by a `use`. Detail
is in the [spec sketch](../spec-sketch.md#hashes).

### Consequences

* Good, because evaluation stays a pure function of its inputs and the `sourceHash`
  covers context.
* Bad, because a host change requires re-evaluating dependents. param-runtime tracks
  bindings to find them ([0029](0029-runtime-ownership-and-performance.md)).

## Amendments

Round 1 (findings T4, G8, G14, A6, L12): host from the parent; named bindings; values from
parameters and anchors only; view cut and joins as context.

Round 2 (R2-7, R2-8): `interface.outputs`; `definitionKey` in bind keys; join record and
`clips`; reserved `handedness`; `isBound`; view cut in the object frame.

Round 3 (R3-1, R3-2, R3-3): release marked; `handedness` inclusion rule; upright hosts;
binding node as `{ref}`.
