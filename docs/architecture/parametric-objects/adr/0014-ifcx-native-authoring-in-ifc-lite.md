---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFCX-native authoring in ifc-lite

**Release:** v1.0. Lifting the IFC5 refusals for hosted edits and joins follows v1.1 and
v1.2.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

Every ifc-lite authoring path writes IFC STEP into an overlay and re-meshes a STEP
subgraph; IFC5 models are refused for parametric edits
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42` and similar slices)
([06](../research/06-ifclite-seams.md)). The STEP re-mesh path also refuses IFCX stores
(`apps/viewer/src/lib/remesh/remesh-service.ts:296`). IFCX is ifc-lite's native standard.
`@ifc-lite/ifcx` is a light package that must not pull in the full wasm. IFCX content
enters through three composition entry points, and the viewer commits a layer by reloading
the whole stack through `loadFile`, not through `addIfcxOverlay`. The geometry worker pool
serves only streaming STEP loads.

## Considered Options

* Author parametric instances directly into IFCX layers; STEP becomes an export adapter
* Compile through the existing STEP overlay for v1, IFCX later

## Decision Outcome

Chosen option: "IFCX-native", delivered as the modules in [plan.md](../plan.md#modules):

* `rust/param`: reference evaluator and owner of every ifcx-param hash. Interface: resolve,
  evaluate, migrate. Also published as a standalone crate, npm package and wheel.
* Geometry through the decoder-free API `rust/geometry` already exports (`extrude_profile`,
  `ClippingProcessor::subtract_mesh`, `clip_mesh`); the crate-private program constructors
  stay closed. An M0 check runs that API on wasm32 and native. `rust/param` tessellates
  `revolve` itself (unproven until M0). There is no STEP fallback; an op the API cannot
  serve is deferred to the release that needs it
  ([0007](0007-geometry-ops-emit-procedural-tier.md)).
* `packages/ifcx` declares an async `Evaluator` interface. Loaders inject an
  implementation backed by an evaluator worker client in `packages/param-runtime`, built
  on the `RemeshClient` pattern (one long-lived worker, ordered replies, a deadline that
  kills the worker). Without one, readers show baked geometry and compare `inputsHash`.
* One evaluation seam in an async shared finalize step called by `parseIfcx`,
  `parseFederatedIfcx` and `addIfcxOverlay`, after composition and before scene
  extraction. Evaluated meshes are appended as `MeshData`; baked nodes of re-evaluated
  instances are dropped before extraction so nothing renders twice. An evaluator failure
  degrades to the stored baked body plus a diagnostic, with no rollback. The overlay path
  uses `return await` so its existing rollback still sees composition errors.
* `packages/param-runtime` owns bindings, order, cache and the worker client
  ([0029](0029-runtime-ownership-and-performance.md)); the IFCX adapter only maps keys. A
  thin version ships in M0.5.
* Grip drags preview outside composition and commit one layer on release. Today that
  commit reloads the model; M0 measures it, and M1c adds incremental IFCX recompose if the
  cost misses the target set in M0.5.
* M1a makes ifc-lite read v1.0 content: MEP type classes become types
  (`packages/data/src/types.ts`), geometry on IFCX type nodes is suppressed, and parameter
  values surface as properties (`packages/ifcx/src/property-extractor.ts:165`).
* Viewer edits on IFCX models write layers through the adapter; the IFC5 refusals are
  lifted for parametric instances.
* `packages/collab/src/geometry/parametric.ts` and `determinism.ts` are deleted with no
  replacement, with a changeset and an API snapshot update; there is one geometry kernel.

### Consequences

* Good, because callers learn one data shape and never touch STEP.
* Good, because `@ifc-lite/ifcx` stays light and sync-capable callers are not forced onto
  the full wasm.
* Good, because `rust/geometry` needs no new public surface for v1.0.
* Bad, because `rust/param` joins the perf-sensitive paths and its PRs need the perf
  verdict and determinism pins AGENTS.md requires.
* Bad, because `parseIfcx` must be refactored to share the finalize step it duplicates
  today, and that step becomes async.
* Bad, because until incremental recompose exists, each commit costs a full reload.

## Amendments

Round 1 (R1-27): M0.5 vertical slice; one seam in a shared finalize step; injected
`Evaluator`; param-runtime split out; preview-then-commit; one kernel.

Round 2 (R2-10): reload-on-commit stated; worker client; meshes as `MeshData`; metres;
collab files deleted.

Round 3 (R3-1, R3-4, R3-6): the public decoder-free API replaces opening crate-private
constructors, and the spike and STEP fallback are removed (R3-DEL-1, R3-DEL-3); failure
degrades instead of rolling back, and stale baked nodes are dropped before extraction
(R3-DEL-4, R3-DEL-5); M1a ifc-lite work items added (R3-VAL-5).
