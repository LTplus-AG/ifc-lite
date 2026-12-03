---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Nested definitions through `use` and typed slots

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

A door is a leaf, a handle and a closer. Content teams swap the handle per door type and
schedule handles separately. Revit does this with nested shared families and Family Type
parameters ([01](../research/01-revit-families.md)). The draft only had a "mapped
instance" op with no target, so a window could not reuse a handle definition (findings
P1, G3).

## Decision Drivers

* Reuse one definition inside another without copying it.
* Swap a component per type or per instance with type safety.
* Keep evaluation pure, bounded and hashable.

## Considered Options

* A `use` op with pinned references and typed slots
* Copy-in (inline the nested definition at authoring time)
* Mapped geometry only, no parameters

## Decision Outcome

Chosen option: "`use` op with typed slots".

* `use` takes either `ref` (`definition@version` + digest) or `slot` (the name of a slot
  input). It binds the nested definition's inputs with expressions in the parent's scope
  (`values`), places it with a rigid frame (`at`), and passes context only when listed
  (`context`).
* A **slot input** declares an IFC class and the inputs and ports a candidate must have.
  Its value is `id@version#digest`. A candidate that lacks a required input or port is a
  load error.
* `shared: true` makes the nested result its own child element with class, properties
  and baked Body, scheduled independently; its path follows
  [0012](0012-bounded-iteration-and-generated-identity.md). Without it the geometry merges
  into the parent's representations.
* The nested definition's cost counts against the parent's resource limit, and so does
  the import depth.
* Nested digests enter the parent's `sourceHash`. Cycles between definitions are a load
  error.

### Consequences

* Good, because manufacturers publish hardware once and many doors and windows use it.
* Good, because swapping a slot is one value key, overridable per instance.
* Bad, because a definition's evaluation now depends on others; resolution must be
  offline-first and digest-checked ([spec sketch](../spec-sketch.md#evaluation)).
* Bad, because a shared child is a new element whose identity must survive edits, which
  needs the [0020](0020-child-elements.md) rules.
