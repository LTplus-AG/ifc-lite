---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFCX-native authoring in ifc-lite

**Release:** v1.0. Lifting the IFC5 refusals for hosted edits and joins follows with v1.1
and v1.2.


## Context and Problem Statement

Geometry authoring in ifc-lite writes IFC STEP into an overlay and re-meshes a STEP
subgraph; edits on an IFCX stack are published as an IFCX layer and reloaded through `loadFile`. IFC5 models are refused for parametric edits
(`apps/viewer/src/store/slices/mutation-wall-joins.ts:42` and similar slices,
[research 06](../../research/06-ifclite-seams.md)). The STEP re-mesh path also refuses
IFCX stores (`apps/viewer/src/lib/remesh/remesh-service.ts:296`). IFCX is ifc-lite's
native standard. `@ifc-lite/ifcx` is a light package that must not pull in the full wasm.
IFCX content enters through three composition entry points, and the viewer commits a
layer by reloading the whole stack through `loadFile`. The geometry worker pool serves
only streaming STEP loads.

## Considered Options

* Author parametric instances directly into IFCX layers; STEP becomes an export adapter
* Compile through the existing STEP overlay for v1.0, IFCX later

## Decision Outcome

Chosen option: "IFCX-native".

* `rust/param` is the reference evaluator and the source of truth for every ifcx-param hash. Its
  interface is resolve, evaluate, migrate. One exception to Rust as the source of truth:
  `@ifc-lite/ifcx` computes document digests, `inputsHash` and `outputDigest` in TypeScript so that
  readers without the wasm can compare stamps and verify baked nodes. Both languages share one RFC
  8785 canonicaliser test vector set ([implementation plan](../../implementation.md)). It will also
  be published as a standalone crate, npm package and wheel.
* Geometry goes through the decoder-free API `rust/geometry` already exports
  (`extrude_profile`, `ClippingProcessor::subtract_operand` for `difference`, `clip_mesh`,
  `kernel::mesh_bridge::union`, and `ClippingProcessor::subtract_mesh` for M2 openings
  only). The crate-private program constructors stay closed. M0 will determine what the
  existing public API can support on wasm32 and native, including budget-failure
  reporting, and publish one per-op mapping. `rust/param` will tessellate `revolve` itself,
  unproven until M0. There is no STEP fallback; an op the API cannot serve moves to the release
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
  uses `return await` so a rejection from the finalize step, such as an invalid map conversion,
  still rolls the layer back.
* Grip drags preview outside composition and commit one layer on release. That commit
  reloads the model today; M0 will measure it, and M1c adds incremental IFCX recompose if
  the cost misses the target set in M0.5.
* M1a makes ifc-lite read v1.0 content: MEP type classes become types
  (`packages/data/src/types.ts`), geometry on IFCX type nodes is suppressed, and
  parameter values surface as properties or quantities while the other `ifcxparam::` keys,
  the derived record included, do not. Today `extractProperties` in
  `packages/ifcx/src/property-extractor.ts` skips `ifclite::` keys but not `ifcxparam::` keys, so
  each reaches a property set or, through `routesToQuantityTable`, the quantity table.
  M1a does not depend on M1b.
* Viewer edits on IFCX models write layers through the adapter; the IFC5 refusals are
  lifted for parametric instances.
* `packages/collab/src/geometry/parametric.ts` and `determinism.ts` are deleted with no
  replacement, with a changeset and an API snapshot update. There is one geometry kernel.

### Consequences

* Callers learn one data shape and never touch STEP.
* `@ifc-lite/ifcx` stays light, and sync-capable callers are not forced onto the full
  wasm.
* If M0 shows the existing API is not enough, `rust/geometry` needs new public surface,
  with its own review.
* Hashing lives in two languages, so the shared canonicaliser vectors gate both.
* `rust/param` joins the repository's perf-sensitive paths, and its PRs need a perf verdict and
  the determinism pins the
  [contributing guide](https://github.com/LTplus-AG/ifc-lite/blob/main/CONTRIBUTING.md) requires.
* `parseIfcx` must be refactored to share the finalize step it duplicates today, and that
  step becomes async.
* Each commit costs a full reload until incremental recompose exists.
