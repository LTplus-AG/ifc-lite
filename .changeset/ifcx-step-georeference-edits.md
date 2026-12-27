---
"@ifc-lite/export": patch
---

When a STEP file declares IFC5 or IFC5_DEV, IFCX export now reports direct edits to georeferencing records as `recordEdits` and omits stale coordinates. Use `georefMutations` to write the edited coordinates.
