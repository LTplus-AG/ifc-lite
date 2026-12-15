# @ifc-lite/provenance

## 0.2.1

### Patch Changes

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

- [#13735](https://github.com/LTplus-AG/ifc-lite/pull/13735) [`c9a8ed0`](https://github.com/LTplus-AG/ifc-lite/commit/c9a8ed0cd22bbdc61cc459cecbb82d9f37b5b510) Thanks [@louistrue](https://github.com/louistrue)! - Move the merge model's canonical state bytes and Merkle DAG (`canonicalStateBytes`, `buildStateDag`, `hashModelState`, `MERGE_MODEL_ROOT_NODE_ID`) out of `merge-model.ts` into an internal `merge-model-dag.ts`. `merge-model.ts` re-exports them, so the package's exports, the canonical bytes and the root hashes are unchanged.

## 0.2.0

### Minor Changes

- [#3564](https://github.com/LTplus-AG/ifc-lite/pull/3564) [`6b577f6`](https://github.com/LTplus-AG/ifc-lite/commit/6b577f647661b24ec40fa9a47b1dd2935ff4bc63) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A commutation certificate minted with a weakened `epsilonMm` can now be caught at verification time: `verifyCommutationCertificate` accepts a new `expectedEpsilonMm` option and fails with `epsilon-mismatch` when the certificate's own epsilon doesn't match it, the same protection `expectedTrustRoot`/`expectedClientA`/`expectedClientB` already give the other unbindable fields.

## 0.1.1

### Patch Changes

- [#2332](https://github.com/LTplus-AG/ifc-lite/pull/2332) [`4e15665`](https://github.com/LTplus-AG/ifc-lite/commit/4e15665345eaab47b824e3fce9b4222595f1c26f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `computeMergeOpFootprint` silently dropping the host/opening spatial coupling when a caller supplies its own `region` on an `entity-remove` or `geometry-replace` op.

  `entity-add`'s footprint already unions a caller-supplied `region` with the computed (host-aware) one ("union, never substitute" — a narrower override must never shrink the region below what the op actually touches). `entity-remove` and `geometry-replace` did not follow the same rule: any caller-supplied `region` replaced the computed region outright, discarding the hosted-openings/host-box coverage that makes the B4.2 spatial conflict rule catch the host-move-plus-opening-move pair that structurally looks disjoint but does not commute (recutHost reads live opening geometry under lazy cut semantics). A disjoint caller-supplied region on either op type let `conflictPredicate`/`findCrossConflicts` clear a pair that genuinely diverges.

  `createCommutationCertificate` was not compromised end-to-end by this — it always replays both op orders after the predicate passes and refuses on divergence — but `findCrossConflicts`/`conflictPredicate` used standalone (as `merge-battery.ts`'s own comments describe pairing with `attemptBothOrders` for ground truth) would return a false negative. Both op types now union the caller-supplied region with the computed one, matching `entity-add`.
