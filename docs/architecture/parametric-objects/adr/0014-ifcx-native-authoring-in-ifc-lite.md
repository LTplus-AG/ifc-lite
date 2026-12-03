---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFCX-native authoring in ifc-lite

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

Every ifc-lite authoring path writes IFC STEP into an overlay and re-meshes a STEP
subgraph; IFC5 models are refused for parametric edits
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42` and similar slices)
([06](../research/06-ifclite-seams.md)). IFCX is ifc-lite's native standard.
`@ifc-lite/ifcx` is a light package that must not pull in the full wasm, and IFCX content
enters through three composition entry points, not one.

## Considered Options

* Author parametric instances directly into IFCX layers; STEP becomes an export adapter
* Compile through the existing STEP overlay for v1, IFCX later

## Decision Outcome

Chosen option: "IFCX-native", delivered as the modules in [plan.md](../plan.md#architecture):

* `rust/param`: reference evaluator. Interface: resolve, evaluate, migrate.
* A STEP-free geometry entry in `rust/geometry`, scoped as three pieces of work: public SI
  plan constructors, a decoder-free boolean and clip graph, a decoder-free mapped-item path.
  An M0.5 spike sizes the last two. The first use is one public extrusion constructor.
* `packages/ifcx` declares an async `Evaluator` interface. The wasm adapter that implements
  it is injected by the loaders and runs in the geometry worker pool. Without one, readers
  show baked geometry.
* One evaluation seam in a shared finalize step called by `parseIfcx`,
  `parseFederatedIfcx` and `addIfcxOverlay(s)`.
* `packages/param-runtime` owns bindings, order, cache and dispatch
  ([0029](0029-runtime-ownership-and-performance.md)); the IFCX adapter only maps keys.
* Grip drags preview outside composition and commit one layer on release.
* Viewer edits on IFCX models write layers through that adapter; the IFC5 refusals are
  lifted for parametric instances.
* `packages/collab/src/geometry/parametric.ts` is deleted and replaced by `rust/param`; there
  is one geometry kernel.

### Consequences

* Good, because callers learn one data shape and never touch STEP.
* Good, because `@ifc-lite/ifcx` stays light and sync-capable callers are not forced onto
  the full wasm.
* Bad, because the geometry entry opens private, performance-sensitive code. Every PR there
  needs the perf verdict and determinism re-pins AGENTS.md requires.
* Bad, because `parseIfcx` must be refactored to share the finalize step it duplicates today.

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): M0.5 vertical slice added and the geometry entry
rescoped (architecture 1, geometry 1); single hook replaced by one seam in a shared finalize
step (architecture 2); `Evaluator` injected instead of called from `packages/ifcx`
(architecture 3); param-runtime split out (architecture 6); "grip drags avoid the STEP
detour" replaced by preview-then-commit with a budget (architecture 7); collab mesher
reconciled (architecture 8).
