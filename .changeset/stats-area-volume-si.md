---
"@ifc-lite/sdk": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

`ifc-lite stats` and `model_stats` now convert every area and volume they sum to m2 and m3: by the quantity's own `Unit` when it declares one, else by its owning project's area, volume or length unit (including pending containment edits in live sessions). When a total converts non-SI quantities, `quantities.sourceUnits` (and `materials[].sourceUnits`) record the contributing source units, and the CLI and MCP text summaries state them; a project in square feet prints `9.29 m2 (converted from square foot)` instead of `100 m2`. Distinct quantity members read by the totals whose own `Unit` cannot be read have no known scale: they are left out of the totals and counted in `validation.unresolvedQuantityUnits` (shown in the text output too), rather than summed as written. Models already in SI are unchanged. `QuantityData` gains optional `explicitUnit`, `explicitUnitSiScale`, and `explicitUnitUnresolved`, so a quantity's own unit reaches `bim.quantities()`.
