---
"@ifc-lite/parser": minor
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

After an edit of a type object's own quantity, the properties card shows the unit that the export writes (#14775). It used to say that all quantities of the type were unavailable if the edit named a unit outside the project's unit assignment (`#30`, or a unit only the file defines), an unknown unit, or a unit of another kind, and also if the quantity changed its kind.

- A unit the export cannot write, such as `furlong`, or `mm` on an area, leaves only that quantity without a unit (`explicitUnitUnresolved`). The other quantities stay visible, and calculations leave out that one.
- After a change of kind without a new unit, the quantity reads in the project's unit, as in the saved file.
- `bim.typeProperties()` in `@ifc-lite/sdk` now returns the unit of a type's quantity (`explicitUnit`, `explicitUnitSiScale`, `explicitUnitUnresolved`), as `bim.quantities()` does. The JSON output of the CLI (`props`, `query --type-props`) and of the MCP server shows it too.

A type quantity whose unit has no size in the file itself (`IfcContextDependentUnit`) still makes all quantities of that type unavailable while a session is open.

`@ifc-lite/parser` adds `unitChoices`, which finds the unit a name stands for in a file, with `quantityUnitNeed`, `editedQuantityUnit` and `editsInSets`. The export and the properties card both use them, so they cannot differ.
