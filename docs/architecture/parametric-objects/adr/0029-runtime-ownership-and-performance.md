---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# param-runtime owns bindings, order, cache and dispatch; performance budget

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

A host change must re-evaluate its dependents, a type edit can touch 10k instances, and a
grip drag must feel live. Putting the dependency index, invalidation and scheduling in the
IFCX adapter would turn a shallow key-mapping adapter deep and lose locality. Today an IFCX
overlay recomposes the whole stack and re-extracts all geometry
(`packages/ifcx/src/index.ts:660-688`), which is O(model) per edit.

## Considered Options

* A separate `packages/param-runtime` module
* Bindings and scheduling inside the IFCX adapter
* Bindings and scheduling inside `rust/param`

## Decision Outcome

Chosen option: "separate param-runtime module". It owns:

* the binding graph (parent relation, `bind::` context, joins, nested `use`);
* re-evaluation order, with cycles reported as validation errors;
* a cache from `sourceHash` to mesh, and body sharing by the geometry hash
  ([0008](0008-always-baked-geometry.md));
* dispatch to the geometry worker pool through the injected `Evaluator`;
* grip preview and commit: a drag evaluates the preview outside composition; release writes
  one layer and composes once.

The IFCX adapter only maps keys to and from the runtime's data shape. `rust/param` stays a
pure evaluator with no knowledge of models or scheduling. Diagnostics go to the load
diagnostics and the property panel.

Performance rules:

* `rust/param` joins the perf-sensitive paths in AGENTS.md.
* Instances with equal geometry hashes share one body, uploaded once as GPU instances.
* Loading a file whose hashes are current runs no evaluation.
* The budget table in the [plan](../plan.md#performance-budget) holds the targets. They are
  unproven until M0.5 measures them as end-to-end worker-pool numbers, base vs branch.

### Consequences

* Good, because each module has one job: evaluate, schedule, or map keys.
* Good, because caching and sharing live in one place and can be measured there.
* Bad, because a new package and an interface between it and the viewer store.

## More Information

Sources: architecture findings 6, 7, 11 and 14 in [hillclimb round 1](../hillclimb.md).
Replaces the sentence "The IFCX adapter tracks bindings" in
[0010](0010-context-through-declared-inputs.md).
