---
"@ifc-lite/parser": minor
"@ifc-lite/create": patch
"@ifc-lite/export": patch
---

Keep an element's type in an edit view when the file writes the type of its `IfcRelDefinesByType` row as a one-item list, such as `(#20)`. The type's properties and quantities now match a read without a view. Assigning another type moves the element out of such a row, a copied element keeps its type, and a mirrored door gets a mirrored type. Mirroring a door also saves its new type and relationship with entity references instead of plain numbers, so the door keeps a type in every file. Assigning a classification extends a row that lists it this way, and an export after a retype removes the assignments that no longer fit.

The parser exports `relatingValue`, which returns the reference inside such a list.
