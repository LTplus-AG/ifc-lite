---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFCX-native authoring in ifc-lite

Decided in hillclimb rounds 1 and 2; awaiting owner review.

## Context and Problem Statement

Every ifc-lite authoring path writes IFC STEP into an overlay and re-meshes a STEP
subgraph; IFC5 models are refused for parametric edits
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42` and similar slices)
([06](../research/06-ifclite-seams.md)). IFCX is ifc-lite's native standard.
`@ifc-lite/ifcx` is a light package that must not pull in the full wasm. IFCX content
enters through three composition entry points, and the viewer commits a layer by reloading
the whole stack through `loadFile`, not through `addIfcxOverlay`. The geometry worker pool
serves only streaming STEP loads.

## Considered Options

* Author parametric instances directly into IFCX layers; STEP becomes an export adapter
* Compile through the existing STEP overlay for v1, IFCX later

## Decision Outcome

Chosen option: "IFCX-native", delivered as the modules in [plan.md](../plan.md#modules):

* `rust/param`: reference evaluator. Interface: resolve, evaluate, migrate.
* A STEP-free geometry entry in `rust/geometry`, scoped as three pieces of work: public
  constructors that take metres and `nalgebra` types, a decoder-free boolean and clip
  graph, a decoder-free mapped-item path. The first is one extrusion constructor in M0.5;
  an M0.5 spike decides the other two, with a stated no-go path
  ([plan](../plan.md#geometry-entry-spike)).
* `packages/ifcx` declares an async `Evaluator` interface. Loaders inject an
  implementation backed by an evaluator worker client in `packages/param-runtime`, built
  on the `RemeshClient` pattern (one long-lived worker, ordered replies, a deadline that
  kills the worker). Without one, readers show baked geometry.
* One evaluation seam in an async shared finalize step called by `parseIfcx`,
  `parseFederatedIfcx` and `addIfcxOverlay`, after composition and before scene
  extraction. Evaluated meshes are appended as `MeshData`. The overlay rollback covers
  evaluator failure.
* `packages/param-runtime` owns bindings, order, cache and the worker client
  ([0029](0029-runtime-ownership-and-performance.md)); the IFCX adapter only maps keys. A
  thin version ships in M0.5.
* Grip drags preview outside composition and commit one layer on release. Today that
  commit reloads the model; M0.5 measures it, and M1c adds incremental IFCX recompose if
  the cost misses the target set then.
* Viewer edits on IFCX models write layers through that adapter; the IFC5 refusals are
  lifted for parametric instances.
* `packages/collab/src/geometry/parametric.ts` and `determinism.ts` are deleted with no
  replacement, with a changeset and an API snapshot update; there is one geometry kernel.

### Consequences

* Good, because callers learn one data shape and never touch STEP.
* Good, because `@ifc-lite/ifcx` stays light and sync-capable callers are not forced onto
  the full wasm.
* Bad, because the geometry entry opens private, performance-sensitive code. Every PR there
  needs the perf verdict and determinism re-pins AGENTS.md requires.
* Bad, because `parseIfcx` must be refactored to share the finalize step it duplicates
  today, and that step becomes async.
* Bad, because until incremental recompose exists, each commit costs a full reload.

## Amendments

Round 1 ([hillclimb](../hillclimb.md), R1-27): M0.5 vertical slice added and the geometry
entry rescoped (R1-ARCH-1, R1-GEO-1); single hook replaced by one seam in a shared
finalize step (R1-ARCH-2); `Evaluator` injected instead of called from `packages/ifcx`
(R1-ARCH-3); param-runtime split out (R1-ARCH-6); "grip drags avoid the STEP detour"
replaced by preview-then-commit (R1-ARCH-7); collab mesher reconciled (R1-ARCH-8).

Round 2 (R2-10): the viewer's reload-on-commit path stated and measured in M0.5
(R2-DEL-1); evaluation runs in a worker client on the `RemeshClient` pattern, not the
geometry worker pool (R2-DEL-2); meshes appended as `MeshData`, rollback covers evaluator
failure, thin param-runtime in M0.5 (R2-DEL-3); constructors take metres (R2-DEL-4); collab
files deleted with no replacement (R2-DEL-7).
