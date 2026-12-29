---
'@ifc-lite/export': patch
'@ifc-lite/wasm': patch
---

Converting to IFC2X3 no longer loses property sets that one `IfcRelDefinesByProperties` names together. The Rust STEP export, the Rust merge and `MergedExporter` wrote `$` for the typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))`, so every element lost its sets, and copied a bare list `(#a,#b)` that IFC2X3 does not allow. Each now splits multi-set relations into one relation per set (unwrapping a list of one to a plain reference) and settles shared sets to one relation per set (`PropertyDefinitionOf SET [0:1]`), using the same settlement and derived `GlobalId` rule as the mutation-log writers.
