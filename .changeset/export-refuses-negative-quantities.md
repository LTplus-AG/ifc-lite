---
"@ifc-lite/export": major
"@ifc-lite/cli": minor
"@ifc-lite/viewer": patch
---

Before exporting STEP or IFCX, validate that lengths, areas, volumes, counts, weights and times are at least zero. If you used a negative value such as `-1` to mean “unknown”, omit that quantity instead. For signed, dimensionless values in IFC4X3, use `IfcQuantityNumber`.

Export now skips a negative addition and keeps the original file value for a rejected edit. Untouched values stay as they were. To show users which edits were skipped, read STEP `stats.warnings` or the `warning` field on IFCX `stats.quantitiesLeftOut` entries. For a set edit, the warning names the element, set and quantity. For a direct STEP edit, it identifies the quantity record and value attribute.
