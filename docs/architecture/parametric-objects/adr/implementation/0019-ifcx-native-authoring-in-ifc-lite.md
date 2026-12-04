---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFCX-native authoring in ifc-lite

**Release:** v1.0. Lifting the IFC5 refusals for hosted edits and joins follows with v1.1
and v1.2.

**Awaiting owner ratification:** geometry goes through the public decoder-free API of `rust/geometry` with no STEP fallback, and an evaluator failure degrades to the stored baked body instead of rolling back.

## Context and Problem Statement

Every ifc-lite authoring path writes IFC STEP into an overlay and re-meshes a STEP
subgraph. IFC5 models are refused for parametric edits
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42` and similar slices,
[research 06](../../research/06-ifclite-seams.md)). The STEP re-mesh path also refuses
IFCX stores (`apps/viewer/src/lib/remesh/remesh-service.ts:296`). IFCX is ifc-lite's
native standard. `@ifc-lite/ifcx` is a light package that must not pull in the full wasm.
IFCX content enters through three composition entry points, and the viewer commits a
layer by reloading the whole stack through `loadFile`. The geometry worker pool serves
only streaming STEP loads.

## Considered Options

* Author parametric instances directly into IFCX layers; STEP becomes an export adapter
* Compile through the existing STEP overlay for v1, IFCX later

## Decision Outcome

Chosen option: "IFCX-native".

* `rust/param` is the reference evaluator and owns every ifcx-param hash. Its interface
  is resolve, evaluate, migrate. It will also be published as a standalone crate, npm
  package and wheel.
* Geometry goes through the decoder-free API `rust/geometry` already exports
  (`extrude_profile`, `ClippingProcessor::subtract_mesh` and `subtract_operand`,
  `clip_mesh`). The crate-private program constructors stay closed. An M0 check will run
  that API on wasm32 and native. `rust/param` will tessellate `revolve` itself, unproven
  until M0. There is no STEP fallback; an op the API cannot serve moves to the release
  that needs it ([0005](../0005-geometry-ops-emit-procedural-tier.md)).
* `packages/ifcx` declares an async `Evaluator` interface. Loaders inject an
  implementation from `packages/param-runtime`
  ([0021](0021-runtime-ownership-and-performance.md)). Without one, readers show baked
  geometry and compare `inputsHash`.
* One evaluation seam sits in an async shared finalize step called by `parseIfcx`,
  `parseFederatedIfcx` and `addIfcxOverlay`, after composition and before scene
  extraction. Evaluated meshes are appended as `MeshData`. For a re-evaluated instance,
  the occurrence's reference to its stale baked node is suppressed before extraction so
  nothing renders twice; a shared baked node is never removed. An evaluator failure
  degrades to the stored baked body plus a diagnostic, with no rollback. The overlay path
  uses `return await` so its existing rollback still sees composition errors.
* Grip drags preview outside composition and commit one layer on release. That commit
  reloads the model today; M0 will measure it, and M1c adds incremental IFCX recompose if
  the cost misses the target set in M0.5.
* M1a makes ifc-lite read v1.0 content: MEP type classes become types
  (`packages/data/src/types.ts`), geometry on IFCX type nodes is suppressed, and
  parameter values surface as properties (`packages/ifcx/src/property-extractor.ts:165`).
  M1a does not depend on M1b.
* Viewer edits on IFCX models write layers through the adapter; the IFC5 refusals are
  lifted for parametric instances.
* `packages/collab/src/geometry/parametric.ts` and `determinism.ts` are deleted with no
  replacement, with a changeset and an API snapshot update. There is one geometry kernel.

### Consequences

* Good, because callers learn one data shape and never touch STEP.
* Good, because `@ifc-lite/ifcx` stays light and sync-capable callers are not forced onto
  the full wasm.
* Good, because `rust/geometry` needs no new public surface for v1.0.
* Bad, because `rust/param` joins the perf-sensitive paths, and its PRs need the perf
  verdict and determinism pins that `AGENTS.md` requires.
* Bad, because `parseIfcx` must be refactored to share the finalize step it duplicates
  today, and that step becomes async.
* Bad, because each commit costs a full reload until incremental recompose exists.
