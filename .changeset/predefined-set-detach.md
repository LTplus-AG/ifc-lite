---
"@ifc-lite/mutations": minor
"@ifc-lite/parser": minor
"@ifc-lite/sdk": patch
"@ifc-lite/viewer": patch
---

A replayed detach that names a predefined property set, such as `IfcDoorLiningProperties`, is no longer counted as a change. Such a set stays on its element, but `getEffectiveChanges()` listed it as deleted on ordinary elements, and `hasPendingChanges()`, `hasChanges()` and `getPendingWriteGroupCount()` counted it everywhere. A detach of an ordinary set is still reported, also where no reader lists that set. What a set is now decides, also when the session changed its class.

`extractPredefinedPropertySetRefs` in `@ifc-lite/parser` returns the GlobalId and record number of each predefined set beside its name. A lookup for `MutablePropertyView.setPredefinedSetNames` may now return these instead of names. With names only, a detach on an ordinary element is still counted, because a name does not say which set is meant.
