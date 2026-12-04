---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# param-runtime owns bindings, order, cache and dispatch; performance budget

**Release:** v1.0. The host stages apply from v1.1, joins from v1.2.

Decided in review rounds 1 to 3; awaiting owner review.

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

* the binding graph (nested `use`; from v1.1 the parent relation, `bind::` context,
  interface outputs and the three host stages of
  [0011](0011-object-interface-anchors-ports-voids.md), including cut pending hosts; from
  v1.2 joins);
* re-evaluation order, with cycles reported as validation errors;
* a result cache keyed by the body key ([spec sketch](../spec-sketch.md#hashes)): the
  `sourceHash` fields that reach one representation (use-site evaluation digests, lookup
  package evaluation digests, `handedness` when read, the bake profile, values, context and
  cuts) plus the representation. The key is local and never an identity. The cache holds
  only output this evaluator computed, never meshes read from a file;
* the evaluator worker client, on the `RemeshClient` pattern
  ([0014](0014-ifcx-native-authoring-in-ifc-lite.md)), cancellable under the per-file
  watchdogs of [0026](0026-resource-limits.md);
* grip preview and commit: a drag evaluates the preview outside composition; release writes
  one layer.

The IFCX adapter only maps keys to and from the runtime's data shape. `rust/param` stays a
pure evaluator with no knowledge of models or scheduling. Diagnostics go to the load
diagnostics and the property panel.

Performance rules:

* `rust/param` joins the perf-sensitive paths in AGENTS.md.
* Equal baked geometry is one node, since its path comes from `outputDigest`
  ([0008](0008-always-baked-geometry.md)). Uploading it once as GPU instances needs IFCX
  instancing in ingest (M1c).
* Loading a file whose hashes are current runs no evaluation.
* Occurrence work (resolving values and context, hashing) and shared meshing are budgeted
  separately.
* No number is a commitment. M0.5 measures end to end, base vs branch, with a new IFCX load
  probe; the [plan](../plan.md#performance) lists the cases, and targets are set from those
  measurements.

### Consequences

* Good, because each module has one job: evaluate, schedule, or map keys.
* Good, because caching and sharing live in one place and can be measured there.
* Bad, because a new package and an interface between it and the viewer store.
* Bad, because commit cost stays a full reload until incremental recompose lands.

## More Information

Sources: R1-ARCH-6, R1-ARCH-7, R1-ARCH-11 and R1-ARCH-14 in
[review round 1](../hillclimb.md#round-1-2026-12-04). This ADR owns binding tracking,
which [0010](0010-context-through-declared-inputs.md) delegates to it.

## Amendments

Round 2 (R2-3, R2-6, R2-10): cache keyed by body key and holding only local output; the
viewer's reload-on-commit stated; worker client; budget numbers withdrawn until M0.5;
host stages and federated budgets.

Round 3 (R3-1, R3-2, R3-3): release line; the body key covers packages, use sites and
handedness and is a cache key only (R3-CON-3, R3-IMP-1, R3-IMP-7, R3-SEC-8); shared nodes
come from `outputDigest`; cut pending hosts scheduled.
