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

- Editing one quantity no longer drops the units of the other quantities in its set.
- A copy of an element with an edited set, or a piece split from it, keeps the units of its properties and quantities. If several of its sets share a name, a value that more than one of them states is taken, with its unit, from the first set the element still has.
- A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`, `ft²`, `°`, `kg`) or by name (`MILLIMETRE`). A unit of the file with that kind and size is reused, otherwise one is added. `ft` always means 0.3048 m, also when the file's own `FOOT` has another factor.
- Repeating the symbol shown for the file's own unit keeps that unit, whatever its size. Copies and split pieces get the same one.
- Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set, or when such a quantity changed its kind and kept its unit. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. The export still stops when the unit was the project's own, the session gave the project another one, and the file has no record of the old one that a quantity could reference. For a quantity of an element, it now warns in that case.
- A unit named by its record (`#12`) is used if it fits the value; it was dropped without a word before.
- A quantity takes only a named unit (`IfcNamedUnit`), as the schema asks. A derived unit or a currency is written for a property, and left out with a warning for a quantity.
- A value still loses a unit that is unknown, ambiguous or of another kind, and a quantity its unit when it changes its kind, but the export now says so. The warning names the unit, the element, the set and the property or quantity.

The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file from the edited model, also GLB, 3DM or USD, return them as `warnings`. The viewer shows them after an export, an upload or a save to the source.

`@ifc-lite/parser` adds `standardUnit`, `readFileUnits` and `findFileUnit`, which find a unit by its name, and `unitNameStatesScale`, which says whether a name alone stands for a given size. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.
