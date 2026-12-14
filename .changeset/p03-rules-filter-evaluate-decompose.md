---
"@ifc-lite/rules": patch
---

Decompose `filter-evaluate.ts` into orchestration (`filter-evaluate.ts`) and per-entity rule evaluation (`filter-evaluate-entity.ts`) below the 400-line module budget and remove a redundant `as unknown as` cast on server-hydrated type property sets.
