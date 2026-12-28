---
'@ifc-lite/export': minor
'@ifc-lite/viewer': patch
---

More export warnings are shown in the chosen language: values written as another whole number or left out, IFC2X3 schedule and order data that IFC4 has no place for, relationships changed by a retype or for IFC2X3, and names, GlobalIds or positions that an anonymized export could not change. `stats.warningDetails` has entries for them, also in `exportAnonymizedSubset` and for edits a `deltaOnly` export could not carry. The lines in `stats.warnings` stay the same.
