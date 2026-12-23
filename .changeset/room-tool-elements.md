---
"@ifc-lite/viewer": patch
---

In a shared room, a wall, column, slab, beam, member, plate, door, window or space added with a modelling tool now reaches the others with its name, tag, placement and shape records, as one added by a script does. Undoing the add removes all of its records, and redoing it brings its name and references back for everyone. If the room cannot take the element, it is not added, and the reason is shown. The changes panel refuses to revert an older add while a newer copy or element still uses its shape or placement. An undo is refused, with a message, while something someone else has changed since, such as a group, still uses the element. If the room cannot follow an undo or redo, the message says whether everything was put back. People who are already in the room get all references of an added element at once. A storey whose placement was removed on purpose has none again after such an undo.
