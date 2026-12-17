---
"@ifc-lite/mutations": major
"@ifc-lite/parser": patch
"@ifc-lite/export": minor
---

Update exhaustive `MutationType` handlers for `DETACH_PROPERTY_SET` and `DETACH_QUANTITY_SET` before upgrading. Pass `{ globalId }` to `deletePropertySet` or `deleteQuantitySet` to detach one source set. STEP export preserves other same-named sets and the original references of other owners.
