---
"@ifc-lite/create": patch
"@ifc-lite/parser": patch
"@ifc-lite/rules": patch
---

Split internal leaf modules (`ifc-input-error`, `table-data-store-accessors`, `filter-group-rule-shape`) and direct barrel re-exports, and read `IfcBuildingStorey.Elevation` directly from its schema-invariant slot 9 so browser bundlers tree-shake generated IFC schema tables and optional evaluation engines out of viewer cold boot without changing public APIs.
