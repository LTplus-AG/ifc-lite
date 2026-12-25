---
"@ifc-lite/create": patch
"@ifc-lite/mutations": minor
---

Deleting an ordinary property set by name no longer hides a predefined set of the same name, such as `IfcDoorLiningProperties`.

Copying or splitting an element no longer fails when it has a predefined set and an ordinary set of the same name, and the last property of the ordinary set was deleted.

`deletePropertySet(entityId, name, { besidePredefined: true })` deletes the ordinary sets of a name that a predefined set also has. Without the option, such a deletion is still refused.
