---
"@ifc-lite/mutations": minor
"@ifc-lite/parser": patch
"@ifc-lite/export": minor
---

Update exhaustive `MutationType` handlers for `DETACH_PROPERTY_SET` and `DETACH_QUANTITY_SET` before upgrading. Pass `{ globalId }` to `deletePropertySet` or `deleteQuantitySet` to detach one source set. STEP export preserves other same-named sets and the original references of other owners.
Detaching the derived `IfcxParam_Values` set by its GlobalId is refused, like its other edits.
