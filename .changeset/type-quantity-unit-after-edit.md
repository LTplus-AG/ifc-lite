---
"@ifc-lite/parser": minor
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

After an edit of a type object's own quantity, the properties card shows the unit that the export writes (#14775). It used to say that all quantities of the type were unavailable if the edit named a unit outside the project's unit assignment (by its record number, or a unit only the file defines), an unknown unit, or a unit of another kind, and also if the quantity changed its kind.

- A unit the export cannot write, such as `furlong`, or `mm` on an area, leaves only that quantity without a unit (`explicitUnitUnresolved`). The other quantities stay visible, and calculations leave out that one.
- After a change of kind without a new unit, the quantity reads in the project's unit, as in the saved file.
- `bim.typeProperties()` in `@ifc-lite/sdk` now returns the unit of a type's quantity (`explicitUnit`, `explicitUnitSiScale`, `explicitUnitUnresolved`), as `bim.quantities()` does. The JSON output of the CLI (`props`, `query --type-props`) and of the MCP server shows it too.

The card and the saved file now also agree after edits of the unit records, the project's units or the whole set. This changes what the export writes in these cases:

- The project's length unit was renamed or resized in the session, or the project got another unit assignment. An edit that names a unit now gets the unit that has this name at the time of export. Before, `35 SPAN` could be saved in a unit that is now called `HAND`.
- A unit was turned into another class or added in the session, and two units of the file have the size an edit names. The one that comes first in the file is taken, on the card too. Files whose units were not edited give the same unit as before.
- A type's set was deleted and made again under the same name. The export stopped with an error, now it writes the new set.

On the card, a set written with `createQuantitySet` shows its new values and units, a set taken off by its `GlobalId` no longer shows, and a deleted unit does not hide the type's quantities once an edit has replaced it. If an edit names the unit the project had before and no record of it is left, the export stops as before, and the card shows that one quantity as unresolved.

A type quantity whose unit has no size in the file itself (`IfcContextDependentUnit`) still makes all quantities of that type unavailable while a session is open.

`@ifc-lite/parser` adds `unitChoices`, which finds the unit a name stands for in a file, with `quantityUnitNeed`, `editedQuantityUnit` and `editsInSets`. The export and the properties card both use them, so they cannot differ.
