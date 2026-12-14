---
"@ifc-lite/renderer": patch
---

Eliminate the remaining 4 production `as unknown as` casts in `packages/renderer` via a WeakMap replay-host registry and generic `scoped<T>` Gaussian helper.
