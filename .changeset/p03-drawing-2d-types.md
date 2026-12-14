---
"@ifc-lite/drawing-2d": patch
---

Split the projection and architectural type declarations out of `types.ts` into `projection-types.ts` and `architectural-types.ts`. `types.ts` re-exports them, so the public type surface and runtime behaviour are unchanged; the two new modules emit only `export {}`.
