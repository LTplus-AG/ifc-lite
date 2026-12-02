---
"@ifc-lite/parser": minor
"@ifc-lite/data": patch
"@ifc-lite/mutations": patch
"@ifc-lite/ids": patch
---

A door or window type's `IfcDoorLiningProperties`, `IfcDoorPanelProperties`,
`IfcWindowLiningProperties` and `IfcWindowPanelProperties` now read as property
sets in the property readers (`extractTypePropertiesOnDemand`,
`extractTypeEntityOwnProperties`), named by their `Name`, as the IDS bridge
already read them. The new `readPredefinedPropertySet` export is the one reader
both use. Such a set carries `predefined: true` and is read-only: the viewer
shows it without an editor, and `MutablePropertyView` (so the SDK's
`mutate.setProperty` / `deleteProperty` too) refuses an edit, delete or
re-creation of it with an error, because the export would otherwise write the
edit as a second `IfcPropertySet` of the same name beside the unchanged record.
Only sets on types are read; an occurrence's own lining set, assigned through
`IfcRelDefinesByProperties`, is not.
