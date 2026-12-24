---
"@ifc-lite/create": patch
"@ifc-lite/mutations": minor
---

Deleting an ordinary property set by name no longer hides a predefined set of the same name, such as `IfcDoorLiningProperties`. This could happen when an older journal was imported before the property reader was installed. The predefined set stays in the property list, and a copy or split piece of the element keeps it in the saved file.

Copying or splitting an element no longer fails when it has a predefined set and an ordinary set of the same name, and the last property of the ordinary set was deleted.

`deletePropertySet(entityId, name, { besidePredefined: true })` deletes the ordinary sets of a name that a predefined set also has. Without the option, such a deletion is refused as before. The journal record carries `besidePredefined: true`, so that a replay deletes the same sets. The option cannot be combined with `globalId`, and the read-only `IfcxParam_Values` set of a parametric object is refused with it as well. A copy keeps its own inputs, whatever the source changed in a set of that name.
