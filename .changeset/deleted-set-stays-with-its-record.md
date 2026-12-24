---
"@ifc-lite/data": minor
"@ifc-lite/export": patch
"@ifc-lite/mutations": minor
"@ifc-lite/parser": patch
"@ifc-lite/rules": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

A deleted property or quantity set stays deleted when a set gets another name afterwards (#15076).

- Renaming the record of a deleted set through its `Name` attribute no longer brings the set back.
- A set that takes the name of a deleted one is no longer deleted with it, and an edit under that name is saved in it.
- A set with nothing to show, an empty one or one with only complex quantities, stays deleted too.

This holds in the session, in filters and charts, in saved files and in replayed journals, also for a set that several elements share. The Rust writer (`exportStep` with a mutation log) does the same. It now also writes the deletion of a quantity set that a type object owns, which it left out before.

A set that was edited or deleted and that a template relation (`IfcRelDefinesByTemplate`) still names is kept in the saved file, by both writers. Before, the relation named a record that was not there.

New on `MutablePropertyView`, for code that reads sets from the file itself: `withoutDeletedSets(entityId, kind, sets)` leaves out the sets the session deleted, whatever their name is now, and `isSetRecordDeleted(entityId, setId)` answers for one record that was renamed or deleted by GlobalId. `isPropertySetDeleted` and `isQuantitySetDeleted` still answer by name only.

New in `@ifc-lite/data`: inside `listSetRecords(read)` the property and quantity readers of `@ifc-lite/parser` give every set record of an element, without values.
