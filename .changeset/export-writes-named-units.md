---
"@ifc-lite/export": minor
"@ifc-lite/create": patch
"@ifc-lite/parser": minor
"@ifc-lite/sdk": minor
"@ifc-lite/sandbox": minor
"@ifc-lite/mcp": minor
"@ifc-lite/viewer": patch
---

STEP export keeps the unit of a value it writes again (#14672). In a metre project, 30 mm could be saved as `30.` without a unit and read as 30 m.

- Editing one quantity no longer drops the units of the other quantities in its set. A copy or a split piece of an element with an edited set keeps its units too.
- A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`), by name (`MILLIMETRE`) or by its record in the file (`#` and the record number). A unit of the file with that kind and size is reused, otherwise one is added.
- Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. One case, in the export guide, still stops it.
- A value still loses a unit that is unknown, ambiguous, deleted or of another kind, and a quantity its unit when it changes its kind, but the export now says so.

The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file return them as `warnings`. The viewer shows them after an export.

`@ifc-lite/parser` adds `standardUnit`, `readFileUnits`, `findFileUnit` and `unitNameStatesScale`. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.
