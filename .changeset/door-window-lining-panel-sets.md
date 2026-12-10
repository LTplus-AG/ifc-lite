---
"@ifc-lite/parser": minor
"@ifc-lite/data": patch
"@ifc-lite/mutations": major
"@ifc-lite/ids": patch
"@ifc-lite/sdk": major
"@ifc-lite/viewer": patch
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

A named predefined record whose every attribute is unset reads as no set, like
an empty `IfcPropertySet`, yet it is refused the same way: the new
`extractPredefinedPropertySetNames` in `@ifc-lite/parser` names it for
`MutablePropertyView.setPredefinedSetNames`, which the SDK and the viewer wire
up.

Breaking (`@ifc-lite/mutations`, `@ifc-lite/sdk`): `setProperty`,
`deleteProperty`, `deletePropertySet` and `createPropertySet` (and the SDK's
`mutate.setProperty` / `deleteProperty`) now throw on predefined lining and
panel sets where they used to record an edit that exported as a second,
same-named `IfcPropertySet`.
