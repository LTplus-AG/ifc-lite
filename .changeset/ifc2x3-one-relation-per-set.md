---
"@ifc-lite/export": patch
---

Saving an IFC4 or IFC4X3 model as IFC2X3 now writes one `IfcRelDefinesByProperties` for each property or quantity set, listing every element that carries it (#14635).

Before, a copied, duplicated or mirrored element and its source each kept a relation to the same set, and so did elements of an opened file that already had two relations to one set. IFC2X3 allows only one, so checkers reported the file as invalid. No property values were wrong or missing.

The relation that comes first in the file keeps its number and GlobalId. If it names several sets, it keeps them for the first one that no earlier relation has taken. An element's sets can change places when an earlier relation takes over one of them; no set or value is lost, and a warning names the elements when two sets with the same name swap. Another warning names a relation that is no longer written if its Name or Description was edited in the session. An element listed twice in a relation is now listed once. IFC4 and IFC4X3 output does not change, and neither do relations nobody edited when an IFC2X3 file is saved as IFC2X3.
