---
"@ifc-lite/server-client": patch
---

Move `ServerEntityIndex` and its `EntityMetadata` and `ServerEntityColumns` types out of `data-model-decoder.ts` into an internal `server-entity-index.ts`. `data-model-decoder.ts` re-exports them, so the package's exports and behaviour are unchanged.
