---
"@ifc-lite/viewer": patch
"@ifc-lite/create": patch
---

A storey added in a shared room now stays under its building for every participant, for late joiners, and in downloaded STEP and IFCX files, and undo/redo removes or restores it consistently (#15103). Existing relationship records edited by an overlay delta are materialized with bounded, schema-aware reference normalization, `runMirrorEntityCreate` emits canonical IFC class names via `normalizeIfcTypeName`, STEP `{ real }` wrappers on `IfcBuildingStorey.Elevation` normalize to JSON numbers at the typed STEP-to-room boundary without altering custom IFCX attributes, unpublishable room edits surface a notice instead of dropping silently, and `duplicateInStore` refuses spatial structure sources so it cannot emit an orphan storey.
