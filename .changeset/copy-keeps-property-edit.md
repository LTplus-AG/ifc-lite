---
'@ifc-lite/create': patch
'@ifc-lite/mutations': minor
---

A duplicated or mirrored element keeps the property edits of its source. When the property set was saved in the file, a changed, added, renamed or deleted property came back on the copy with the value from the file. A property or quantity set deleted from the source no longer shows on its duplicate in the viewer either.

An element can have an ordinary property set with the same name as one of its read-only predefined sets, such as a door lining. The ordinary set is copied with its edits too, and the predefined one stays as it is. `MutablePropertyView.createPropertySet` takes an optional last argument `besidePredefined` for this; without it, such a name is refused as before.
