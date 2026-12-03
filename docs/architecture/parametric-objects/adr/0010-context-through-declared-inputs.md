---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Context only through declared inputs bound to published references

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
`path`, `level`, `grid`, `anchor`) with the values it reads from each. An instance binds
them with `ifcx::param::bind::<name>` to a node and, where needed, a named anchor on it.
The evaluator receives resolved values only. Nothing else in the model is readable.
Binding cycles are a validation error.

### Consequences

* Good, because evaluation stays a pure function of its inputs and the `sourceHash`
  covers context.
* Bad, because a host change requires re-evaluating dependents. The IFCX adapter tracks
  bindings to find them.
