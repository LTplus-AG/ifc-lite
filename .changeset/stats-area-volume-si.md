---
"@ifc-lite/sdk": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

`ifc-lite stats` and `model_stats` now convert every area and volume they sum to m2 and m3: by the quantity's own `Unit` when it declares one, else by the project's area, volume or length unit. A project in square feet no longer prints 100 m2 for 100 ft2. A quantity whose own `Unit` cannot be read has no known scale: it is left out of the totals and counted in `validation.unresolvedQuantityUnits` (shown in the text output too), rather than summed as written. Models already in SI are unchanged. `QuantityData` gains optional `explicitUnitSiScale` and `explicitUnitUnresolved`, so a quantity's own unit reaches `bim.quantities()`.
