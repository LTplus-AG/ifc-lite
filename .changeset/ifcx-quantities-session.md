---
"@ifc-lite/export": patch
"@ifc-lite/mutations": patch
"@ifc-lite/parser": patch
"@ifc-lite/create": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. This also holds for the quantity sets a type names itself, and for a session that reads only the file.

What cannot be written is named, and nothing else is lost with it. A quantity without a value is left out and named; before, the file said 0. An unreadable quantity set costs only its own quantities. After an edit of a project unit, only the quantities that depend on this unit can be left out. `readCurrentProjectUnits`, asked for some unit types only, no longer fails because a unit of another type was deleted.

`Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.

A quantity that the session measured again after an edit of the shape keeps its size, also where its number equals the one of the file or the user typed over it. `QuantityBaseRevision` therefore has two new optional fields, which `refreshedBaseQuantitySets` fills: `globalId` of the set, and `measured`, the names of the quantities measured from the shape. Where it stays open which values were measured, a quantity is named instead of written with a guessed size.

SDK, CLI and MCP sessions read an edited quantity record too, for elements and types. `bim.quantities()` returned the value of the file before.
