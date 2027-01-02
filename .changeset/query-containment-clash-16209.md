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

- **Headless missing-quantity handling:** Attach a cross-package non-enumerable `Symbol.for('ifc-lite.quantity.missingMeasurement')` marker in `@ifc-lite/parser` (zero public API additions), propagate it through object-cloning mappers (`StoreQuantityMapper`, `withSiQuantities`, mutation overlays, STEP type-owned quantities, and sandbox bridge), preserve `$` in STEP regeneration and diff fingerprints, and exclude omitted (`$`) measurements across CLI (`query`, `ask`, `analyze`, `export`, `mutate`), SDK (`quantity`, `query`, `stats`, CSV/JSON export), MCP (`geometry_*`, `quantity_diff`), `@ifc-lite/query`, `@ifc-lite/rules`, `@ifc-lite/lists`, and `@ifc-lite/sandbox` while keeping explicit `0.` as a real measured value. Also fixes qualified `Qset.Quantity` lookup, single-entity counting in `query --sum`, and sorting missing/absent values last in `query --sort`.
- **Spatial containment & decomposition reachability:** Prefer non-cyclic candidates reachable from the model's first `IfcProject` in `QueryReader.containedIn()` and `decomposedBy()`, rejecting aggregation/containment back-edge cycles, caching upward reachability per mutation revision while staying live with overlay edits, and aligning CLI `--storey` / `--spatial` with canonical containment so elements are not falsely reported under disconnected storeys.
- **MCP `clash_check` and `clash_matrix`:** Include `ruleCoverageOutcome` and `ruleCoverage` (without per-load `matchedElements`) in structured results and append CLI-aligned coverage warnings/notes in text output when rules match zero elements on a side.
