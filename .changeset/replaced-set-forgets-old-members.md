---
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

Undo no longer brings back a value from a property or quantity set that was already replaced (#14667). When `createPropertySet` or `createQuantitySet` replaces a set added in the same session, the edits of the old members are now dropped with it. Undoing the replacement still restores the old set.
