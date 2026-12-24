---
"@ifc-lite/export": minor
"@ifc-lite/ifcx": minor
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

An IFCX export contains the quantities of the elements. They were left out before, and the export did not say so. With `onlyKnownProperties: false` (also used by "Export modified IFC" and `ifc-lite convert`) every quantity is written with its set, type and unit, and is the same after the file is opened again. By default only the quantities the official IFC5 schema has a name for are written, as for properties. Values from a STEP file are written in SI units, since IFCX has no project units: 3000 mm become 3 m.

`Ifc5ExportResult.stats.quantitiesLeftOut` lists each quantity that is not in the file and why. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. IFCX files read a value of type `IfcQuantityLength`, `IfcQuantityArea` and so on as a quantity of that type, in any set.
