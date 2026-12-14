---
"@ifc-lite/sandbox": patch
---

Decompose `bridge-create.ts` and `bridge-query.ts` below the 400-line module budget and remove `as unknown as` casts across sandbox bridge helpers with no public API or behavior change.
