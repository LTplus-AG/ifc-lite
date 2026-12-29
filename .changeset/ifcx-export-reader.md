---
'@ifc-lite/ifcx': major
---

`readExportScene` now returns typed values, catalogue entries, classifications, ports, materials and definition references. Code constructing an `ExportScene`, `ExportElement` or `ExportType` must provide the new fields. Use the order of the lists in place of `order`, and `catalog.articleNumber` in place of `tag`.

Stored inputs follow the type edge for the occurrence class. The reader visits siblings by child name in Unicode code point order.
