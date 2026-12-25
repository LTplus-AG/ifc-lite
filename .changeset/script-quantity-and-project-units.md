---
"@ifc-lite/sdk": minor
"@ifc-lite/sandbox": minor
"@ifc-lite/extensions": patch
"@ifc-lite/cli": patch
---

Expose project length, area and volume units via `bim.model.units(modelId?)` (returning `{ symbol, siScale }` or `{ unresolved: true }` per dimension) and preserve `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` on quantities returned by `bim.query.quantities()` so scripts can convert mixed-unit quantities accurately and omit unreadable units.
