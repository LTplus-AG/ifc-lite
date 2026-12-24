---
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. Where the unit or the record cannot be read after an edit, the quantity is named as left out.

`Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.

SDK, CLI and MCP sessions read an edited quantity record too. `bim.quantities()` returned the value of the file before.
