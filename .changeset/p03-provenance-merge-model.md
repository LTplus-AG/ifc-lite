---
"@ifc-lite/provenance": patch
---

Move the merge model's canonical state bytes and Merkle DAG (`canonicalStateBytes`, `buildStateDag`, `hashModelState`, `MERGE_MODEL_ROOT_NODE_ID`) out of `merge-model.ts` into an internal `merge-model-dag.ts`. `merge-model.ts` re-exports them, so the package's exports, the canonical bytes and the root hashes are unchanged.
