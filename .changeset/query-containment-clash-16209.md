---
"@ifc-lite/parser": patch
"@ifc-lite/mutations": patch
"@ifc-lite/query": patch
"@ifc-lite/rules": patch
"@ifc-lite/lists": patch
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/sandbox": patch
---

Fix silent omission and fallback bugs across headless missing-quantity handling, spatial containment reachability, and MCP clash rule coverage reporting (part of #16209):

- **Headless missing-quantity handling:** Attach a cross-package non-enumerable `Symbol.for('ifc-lite.quantity.missingMeasurement')` marker in `@ifc-lite/parser` (zero public API additions), propagate it through object-cloning mappers (`StoreQuantityMapper`, `withSiQuantities`, mutation overlays, type-owned quantity edits/STEP export, and sandbox bridge), preserve `$` vs explicit `0.` in STEP regeneration, type-owned edits, and diff fingerprints, serialize missing quantities as `null` in CLI (`query --quantities`, `props`) and MCP (`get_entity`, `get_entities_bulk`, entity resources), avoid fabricating zero in `ask` (`window-wall-ratio`, `exterior-walls`) and MCP `quantity_diff`, and exclude omitted (`$`) measurements across CLI (`query`, `ask`, `analyze`, `export`, `mutate`), SDK (`quantity`, `query`, `stats`, CSV/JSON export), MCP (`geometry_*`, `quantity_diff`), `@ifc-lite/query`, `@ifc-lite/rules`, `@ifc-lite/lists`, and `@ifc-lite/sandbox` while keeping explicit `0.` as a real measured value. Also fixes qualified `Qset.Quantity` lookup, single-entity counting in `query --sum`, and sorting missing/absent values last in `query --sort`.
- **Spatial containment & decomposition reachability:** Follow canonical parents matching `computeCanonicalParent` (aggregation/nesting over containment, with O(n) iterative Tarjan SCC cycle detection and O(n) functional-graph reachability memoization per mutation revision) in `QueryReader.containedIn()` and `decomposedBy()`, staying live with overlay edits and aligning CLI `--storey` / `--spatial` with canonical containment so elements are not falsely reported under disconnected storeys.
- **MCP `clash_check` and `clash_matrix`:** Include `ruleCoverageOutcome` and `ruleCoverage` (without per-load `matchedElements`) in structured results and append CLI-aligned coverage warnings/notes in text output when rules match zero elements on a side.
