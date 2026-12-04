---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Child elements through the `element` op

**Release:** v1.0. `repeat` over `element` is v1.3.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

`repeat` in the draft emitted solids into the parent's Body, yet
[0012](0012-bounded-iteration-and-generated-identity.md) promised child IFCX paths that
downstream data attaches to. Curtain-wall panels (`IfcPlate`, `IfcMember`) and stair
flights are separate elements with their own class, properties and schedules. No op could
declare one.

## Considered Options

* An `element` op that declares a child element
* Every `repeat` iteration is implicitly an element
* Children only through `use` with `shared: true`

## Decision Outcome

Chosen option: "`element` op".

* `element` has a required `id` and declares a child with `class`, an `ifc` attribute
  block, `properties` (IFC keys to expressions), `material`, its own `representations`
  and optionally its own `interface`. It takes `when` and `at` like other ops. Elements
  may nest.
* Paths and child names follow
  [0012](0012-bounded-iteration-and-generated-identity.md#decision-outcome):
  UUIDv5(identity namespace, `<parent path>/<op id>[/<key>...]`), child name
  `<op id>[:<key>...]`.
* A child element is ordinary hashed layer data. Its baked representations follow
  [0008](0008-always-baked-geometry.md).
* Other parties may attach data to a child. If a later evaluation no longer produces its
  key, the writer deletes the child in its own layer and reports which keys were removed.
* `use` with `shared: true` ([0019](0019-nested-definitions-and-slots.md)) produces a
  child the same way.
* IFC4 export writes generated children as elements aggregated to the parent
  (`IfcRelAggregates`), with the GlobalId compressed from the path.

### Consequences

* Good, because curtain walls, stairs and stud frames get schedulable parts.
* Good, because data on `B3` survives when a column is added.
* Bad, because deleted keys drop attached data; the writer must report it, not hide it.

## Amendments

Round 2 (R2-3, R2-8): required `id`; nesting; `ifc` block replaces `predefinedType`;
identity from the fixed namespace; child data is hashed like any element.

Round 3 (R3-1): release marked. No change of substance.
