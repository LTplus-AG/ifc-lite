---
"@ifc-lite/viewer": patch
"@ifc-lite/collab": minor
"@ifc-lite/ifcx": minor
---

A quantity keeps what it measures when a file is shared in a room. A quantity named `Duration` that is a time in the file is a time for everyone, and no longer a length because of its name. A quantity whose own unit cannot be converted into the unit of the file is in the room again, shown in its own unit, or without a unit if that is not known. It keeps this when someone who joined shares the model again.

When someone who joined exports the model as IFC, an added or changed quantity is written with its type and in the unit of the file. If the file has no readable unit of that kind, the quantity is written with the unit it was given. If the type or the unit is not known, or the element has the set or the quantity more than once under that name, the change is not written, the file keeps what it had, and the export names every such quantity. This also holds for a merged export.

Edits to quantities still stay on the device where they are made; the viewer says so.

New in `@ifc-lite/collab`: `declaredQuantity`, `listDeclaredQuantities`, an optional declaration for `setQuantityValue`, and `quantityTypes` for `seedFromStep`. New in `@ifc-lite/ifcx`: `guessQuantityType`.
