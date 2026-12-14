---
"@ifc-lite/sdk": patch
---

Decompose `types.ts` and `namespaces/bsdd.ts` into focused client, store element parameter, and backend contract modules below the 400-line module budget, and remove the `as unknown as` cast in `dispatchToBackend` with no public API or behavior change.
