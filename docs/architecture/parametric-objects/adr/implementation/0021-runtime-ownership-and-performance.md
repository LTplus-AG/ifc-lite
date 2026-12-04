---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# param-runtime owns bindings, order, cache and dispatch; performance budget

**Release:** v1.0. The host stages apply from v1.1, joins from v1.2.

## Context and Problem Statement

A host change must re-evaluate its dependents, a type edit can touch 10k instances, and a
grip drag must feel live. Putting the dependency index, invalidation and scheduling in the
IFCX adapter would load scheduling work onto a key-mapping adapter and lose locality. A layer
commit in the viewer reloads the whole stack through `loadFile`
(`apps/viewer/src/hooks/useIfcFederation.ts:476`), which re-parses, recomposes and
re-extracts all geometry: O(model) per edit. No IFCX load has been measured.

## Considered Options

* A separate `packages/param-runtime` module
* Bindings and scheduling inside the IFCX adapter
* Bindings and scheduling inside `rust/param`

## Decision Outcome

Chosen option: "separate param-runtime module". It owns:

* the binding graph: nested `use`; from v1.1 the parent relation, `bind::` context,
  interface outputs and the three host stages of
  [0009](../0009-object-interface-anchors-ports-voids.md), including cut pending hosts;
  from v1.2 joins;
* re-evaluation order, with cycles reported as validation errors;
* a result cache keyed by the body key: the `sourceHash` fields that reach one
  representation plus the representation ([hashes](../../spec-sketch.md#hashes)). The key
  is local and never an identity. The cache holds only output this evaluator computed,
  never meshes read from a file;
* the evaluator worker client, on the `RemeshClient` pattern (one long-lived worker,
  ordered replies, a deadline that kills the worker), cancellable under the per-file
  watchdogs of [0017](../0017-resource-limits.md);
* grip preview and commit: a drag evaluates the preview outside composition, and release
  writes one layer.

`packages/ifcx` declares the async `Evaluator` interface in its own PR, which lands before
the param-runtime PR. The implementing module is
`packages/param-runtime/src/ifcx-evaluator.ts`, which depends on `@ifc-lite/ifcx` types
and wraps the worker client. The IFCX adapter only maps keys to and from the runtime's
data shape. `rust/param` stays a pure evaluator with no knowledge of models or scheduling.
Diagnostics go to the load diagnostics and the property panel.

Performance rules:

* `rust/param` joins the perf-sensitive paths in `AGENTS.md`. That line lands with the
  first Rust PR.
* Equal baked geometry is one node, since its path comes from `outputDigest`
  ([0006](../0006-always-baked-geometry.md)). Uploading it once as GPU instances needs
  IFCX instancing in ingest (M1c).
* Loading a file whose stamps match their raw inputs and pinned dependencies needs no
  evaluation for display. It does not show that the geometry follows from them; that needs
  an evaluator.
* Occurrence work (resolving values and context, hashing) and shared meshing are budgeted
  separately.
* No number is a commitment yet. M0.5 will measure end to end, base against branch, with
  a new IFCX load probe, and targets will be set from those measurements.

### Consequences

* Good, because each module has one job: evaluate, schedule, or map keys.
* Good, because caching and sharing live in one place and can be measured there.
* Bad, because it adds a package and an interface between it and the viewer store.
* Bad, because commit cost stays a full reload until incremental recompose lands.

### More Information

This ADR owns binding tracking, which [0008](../0008-context-through-declared-inputs.md)
delegates to it. The ifc-lite seams are in
[0019](0019-ifcx-native-authoring-in-ifc-lite.md).
