---
"@ifc-lite/parser": minor
"@ifc-lite/create": patch
---

Keep an element's type in an edit view when the file writes the type of its `IfcRelDefinesByType` row as a one-item list, such as `(#20)`. The type's properties and quantities now match a read without a view. Assigning another type moves the element out of such a row, a copied element keeps its type, and a mirrored door gets a mirrored type.

The parser exports `relatingValue`, which returns the reference inside such a list.
