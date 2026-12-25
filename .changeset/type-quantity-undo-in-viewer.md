---
"@ifc-lite/parser": minor
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

Undo in the viewer keeps the unit of a quantity in a type's own set (#15006). This was the one case that undoing an edit of a quantity with its own unit (#14755) had left open, and it is fixed now: if you edit 30 mm to 35 and then to 36 and undo once, the card and the saved file say 35 mm, and not 35 m.

The viewer did not know the sets a type has in the file, only those that a relationship gives it. It knows both now, and each set shows once:

- The properties of a selected type list its own quantity sets, with their units also after an edit.
- The table tools of the assistant, the rules and the scripts (`bim.quantities`) find the quantities of a type object that is not edited yet.
- The list of changes shows an edited type quantity as `30 → 35`, and not as a new set.

A type's quantity set that has no `GlobalId`, or the same one as another set, still cannot be edited. If you undo such an edit, the card shows the quantities again and the file can be saved. Before, both stayed refused until the file was opened again.

`@ifc-lite/parser` adds `quantitySetsUnchanged`, which says whether the quantity sets of one name are the same as in the file.
