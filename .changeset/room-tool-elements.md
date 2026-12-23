---
"@ifc-lite/viewer": patch
---

In a shared room, a wall, column, slab, beam, member, plate, door, window or space added with a modelling tool now reaches the others with its name, tag, placement and shape records, as one added by a script does. Undoing the add removes all of its records, and redoing it brings its name and references back for everyone. If the room cannot take the element, it is not added, and the reason is shown. The changes panel refuses to revert an older add while a newer copy or element still uses its shape or placement.
