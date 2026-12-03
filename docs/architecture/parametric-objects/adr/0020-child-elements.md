---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Child elements through the `element` op

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

`repeat` in the draft emitted solids into the parent's Body, yet
[0012](0012-bounded-iteration-and-generated-identity.md) promised child IFCX paths that
downstream data attaches to. Curtain-wall panels (`IfcPlate`, `IfcMember`) and stair
flights are separate elements with their own class, properties and schedules. No op could
declare one (finding G4).

## Considered Options

* An `element` op that declares a child element
* Every `repeat` iteration is implicitly an element
* Children only through `use` with `shared: true`

## Decision Outcome

Chosen option: "`element` op".

* `element` declares a child with `class`, `predefinedType`, `properties` (IFC keys to
  expressions), `material`, its own `representations` and optionally its own `interface`.
  It takes `when` and `at` like other ops.
* `repeat` over `element` produces generated children with the identity rules of
  [0012](0012-bounded-iteration-and-generated-identity.md): path is UUIDv5 of (instance
  path, op id, key); the child name in the parent's `children` map is `<opId>:<key>`.
* A child element is content, not cache: it is hashed into the layer id like any element.
  Its baked representations are cache and follow [0008](0008-always-baked-geometry.md).
* Other parties may attach data to a child. If a later evaluation no longer produces its
  key, the writer deletes the child in its layer and reports which keys were removed.
* `use` with `shared: true` ([0019](0019-nested-definitions-and-slots.md)) produces a
  child the same way.
* IFC4 export writes generated children as elements aggregated to the parent
  (`IfcRelAggregates`), GlobalIds as in 0012.

### Consequences

* Good, because curtain walls, stairs and stud frames get schedulable parts.
* Good, because data on `B3` survives when a column is added.
* Bad, because deleted keys drop attached data; the writer must report it, not hide it.
