---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Context only through declared inputs bound to published references

Decided in hillclimb round 1; awaiting owner review. The original decision was accepted
on 2026-12-04; round 1 amendments are listed at the end.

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
`path`, `level`, `grid`, `anchor`, `viewCut`) with the values it reads from each. The
host comes from the parent relation; other context binds with
`ifclite::param::bind::<name>` to a node and, where needed, a named anchor on it. The
evaluator receives resolved values only. Nothing else in the model is readable. Binding
cycles are a validation error.

### Consequences

* Good, because evaluation stays a pure function of its inputs and the `sourceHash`
  covers context.
* Bad, because a host change requires re-evaluating dependents. A param-runtime module
  tracks bindings to find them.

## Amendments

Round 1 (findings T4, G8, G14, A6, L12):

* **Host from the parent.** A hosted occurrence is a child of its host (IFCX hello-wall
  convention, [0011](0011-object-interface-anchors-ports-voids.md#amendments)). `bind::`
  keys remain for non-parent context: levels, paths, grids.
* **Named bindings.** Several bindings of one kind are allowed by name (`base: level`,
  `top: level`).
* **Values come from parameters and anchors only.** A provided value reads the host's
  published interface output if the host is parametric, else a declared attribute (for
  example `bsi::ifc::prop::Width`). Never measured geometry.
* **View cut** is a declared context input fed by the project's bake profile.
* **Joins** enter as declared context (`joins: list<{anchor, neighbourThickness, angle}>`)
  and are applied as half-space clips inside evaluation, so `sourceHash` covers them.
* **Ownership.** A separate param-runtime module owns the binding graph, re-evaluation
  order, the `sourceHash`-keyed cache and worker dispatch. The IFCX adapter only maps keys.
