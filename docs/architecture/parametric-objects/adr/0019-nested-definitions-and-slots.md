---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Nested definitions through `use` and typed slots

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

A door is a leaf, a handle and a closer. Content teams swap the handle per door type and
schedule handles separately. Revit does this with nested shared families and Family Type
parameters ([01](../research/01-revit-families.md)). The draft only had a "mapped
instance" op with no target, so a window could not reuse a handle definition.

## Decision Drivers

* Reuse one definition inside another without copying it.
* Swap a component per type or per instance with type safety.
* Keep evaluation pure, bounded and hashable.

## Considered Options

* A `use` op with pinned references and typed slots
* Copy-in (inline the nested definition at authoring time)
* Mapped geometry only, no parameters

## Decision Outcome

Chosen option: "`use` op with typed slots". Detail is in the
[spec sketch](../spec-sketch.md#use-and-slots).

* `use` has a required `id` and either `ref` (`{definition: "<id>@<version>", digest}`) or
  `slot` (the name of a slot input). It binds nested inputs with expressions in the
  parent's scope (`values`), places the result with `at`, and passes context only when
  listed (`context`).
* A **slot input** declares an IFC class and the inputs and ports a candidate must have.
  Its value is `{definition, digest, values}` in the definition and in IFCX
  (`ifclite::param::slot::<definitionKey>::<inputId>`). A candidate that lacks a required
  input or port is a load error. A slot input is an ordinary input: type-scoped by
  default, per instance only with `scope: instance`.
* **Nested value precedence**, highest first: the `use` op's `values`, the slot value's
  `values`, the nested definition's defaults. A slot value that sets an input the `use`
  binds is a validation error.
* `shared: true` makes the result a child element with class, pin, values and baked
  `Body`; its path follows [0012](0012-bounded-iteration-and-generated-identity.md).
  It has no type node: the writer stores the resolved value of every nested input on it
  as evaluator output, outside the scope rules. Without `shared` the geometry merges into
  the parent's representations.
* Mirroring a `use` passes `handedness: mirrored`; the child is placed at the reflected
  frame with local x negated and its mesh is baked mirrored
  ([0025](0025-geometric-types-and-transforms.md)).
* Every expanded `use` is charged against the parent's resource limit during resolution
  ([0026](0026-resource-limits.md)). Nested evaluation digests enter the parent's
  `sourceHash` keyed by use site (`handle:sash1`), not deduplicated, so switching a slot
  between two versions always changes it. Cycles between definitions are a load error.
* A trust policy pins slot candidates and their own dependencies by digest
  ([0027](0027-definition-resolution-and-trust.md)).

### Consequences

* Good, because manufacturers publish hardware once and many doors and windows use it.
* Good, because swapping a slot is one value key, overridable per instance.
* Bad, because a definition's evaluation now depends on others; resolution must be
  offline-first and digest-checked
  ([spec sketch](../spec-sketch.md#evaluation-and-errors)).
* Bad, because a shared child is a new element whose identity must survive edits, which
  needs the [0020](0020-child-elements.md) rules.

## Amendments

Round 2 (R2-4, R2-5, R2-8): slot values are objects `{definition, digest, values}`, not
strings; required `id` on `use`; `handedness` on mirroring; every expanded `use` charged;
transitive slot pins.

Round 3 (R3-2, R3-6): slot scope and value precedence; use-site digests replace
first-visit order; generated children carry resolved values.
