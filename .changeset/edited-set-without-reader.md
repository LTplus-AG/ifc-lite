---
'@ifc-lite/export': patch
'@ifc-lite/ifcx': patch
'@ifc-lite/mutations': patch
---

An export no longer drops properties when the edit session has no property reader. With `new MutablePropertyView(null, id)`, or with the empty `store.properties` table of a parsed file, a STEP export wrote an edited set with the edited property alone and lost the type that property has in the file. An IFCX export left out the properties of every element. The exporters now read them from the store they export, so the file is the same with and without a reader. `IfcxWriter` does the same with the `properties` table it is given, which it used to ignore beside such a view. A reader set by the caller is never replaced, and the view is not changed by an export.

A STEP, IFCX or Parquet export without a reader now stops with a message for two edits it cannot write correctly, because the session never saw what is in the file: the edit of a predefined set (such as `IfcDoorLiningProperties`), also when the edited property was deleted again, and the rename of a set or property that is in the file, or to a name that the file already has.

In a view without a reader, deleting a set or a property edited before is now recorded, so the export applies it, also after undo and redo, after the session was saved and opened again, and from an imported journal. `getEffectiveChanges()` lists such a deletion. `deleteProperty` still returns `null` for a property such a view cannot see. `MutablePropertyView.hasPropertyBase()` is now `false` for a property table without rows. `MutablePropertyView.refuseBlindEdits()` is new: an exporter of your own can call it with the sets of the file to refuse the same edits.
