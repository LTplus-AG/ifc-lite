---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# param-runtime owns bindings, order, cache and dispatch; performance budget

Decided in hillclimb rounds 1 and 2; awaiting owner review.

## Context and Problem Statement

A host change must re-evaluate its dependents, a type edit can touch 10k instances, and a
grip drag must feel live. Putting the dependency index, invalidation and scheduling in the
IFCX adapter would turn a shallow key-mapping adapter deep and lose locality. Today a layer
commit in the viewer reloads the whole stack through `loadFile`
(`apps/viewer/src/hooks/useIfcFederation.ts:476`), which re-parses, recomposes and
re-extracts all geometry: O(model) per edit. No IFCX load has been measured.

## Considered Options

* A separate `packages/param-runtime` module
* Bindings and scheduling inside the IFCX adapter
* Bindings and scheduling inside `rust/param`

## Decision Outcome

Chosen option: "separate param-runtime module". It owns:

* the binding graph (parent relation, `bind::` context, interface outputs, joins, nested
  `use`), and the three host stages (host evaluation, opening evaluation, cutting) of
  [0011](0011-object-interface-anchors-ports-voids.md);
* re-evaluation order, with cycles reported as validation errors;
* a result cache keyed by body key: evaluation digests, representation, bake profile and
  the geometry-affecting values and context ([spec sketch](../spec-sketch.md#hashes)). It
  holds only output this evaluator computed, never meshes read from a file;
* the evaluator worker client, on the `RemeshClient` pattern
  ([0014](0014-ifcx-native-authoring-in-ifc-lite.md)), cancellable under the per-file
  budgets of [0026](0026-resource-limits.md);
* grip preview and commit: a drag evaluates the preview outside composition; release writes
  one layer.

The IFCX adapter only maps keys to and from the runtime's data shape. `rust/param` stays a
pure evaluator with no knowledge of models or scheduling. Diagnostics go to the load
diagnostics and the property panel.

Performance rules:

* `rust/param` joins the perf-sensitive paths in AGENTS.md.
* Instances with equal body keys share one baked node. Uploading it once as GPU instances
  needs IFCX instancing in ingest (M1c).
* Loading a file whose hashes are current runs no evaluation.
* Occurrence work (resolving values and context, hashing) and shared meshing are budgeted
  separately.
* No number is a commitment before M0.5 measures it end to end, base vs branch. The
  [plan](../plan.md#performance) lists the cases; targets are set from those
  measurements.

### Consequences

* Good, because each module has one job: evaluate, schedule, or map keys.
* Good, because caching and sharing live in one place and can be measured there.
* Bad, because a new package and an interface between it and the viewer store.
* Bad, because commit cost stays a full reload until incremental recompose lands.

## More Information

Sources: R1-ARCH-6, R1-ARCH-7, R1-ARCH-11 and R1-ARCH-14 in
[hillclimb round 1](../hillclimb.md#round-1-2026-12-04). This ADR owns binding tracking,
which [0010](0010-context-through-declared-inputs.md) delegates to it.

## Amendments

Round 2 (R2-3, R2-6, R2-10): cache keyed by body key and holding only local output
(R2-SEC-8, R2-CON-10); the viewer's reload-on-commit stated (R2-DEL-1); worker client
instead of the geometry worker pool (R2-DEL-2); budget numbers withdrawn until M0.5, with
occurrence work and shared meshing budgeted apart (R2-DEL-8, R2-CON-10); host stages and
federated budgets added (R2-CON-3, R2-SEC-12).
