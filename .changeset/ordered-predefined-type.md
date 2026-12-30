---
"@ifc-lite/data": minor
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
"@ifc-lite/rules": patch
"@ifc-lite/sdk": patch
---

Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.
