---
"@ifc-lite/plugin-api": patch
---

Decompose manifest/capability and source-model types out of `types.ts` into `manifest-types.ts` and `source-model-types.ts`, removing internal circular type imports (no public API or runtime changes).
