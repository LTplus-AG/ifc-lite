---
"@ifc-lite/viewer": patch
"@ifc-lite/mutations": patch
---

STEP models opened with on-demand properties now show and export their property sets before the first property edit across the Properties panel (including `IfcSite`/`IfcBuilding` coordinates and metadata), command-palette JSON export, site-context subject/anchor readers, and agent property inspection.

The edit view now preserves the individual members of `IfcComplexProperty` and the value types of mixed lists and tables.
