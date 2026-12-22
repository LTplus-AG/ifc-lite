---
"@ifc-lite/viewer": patch
---

Changing the coordinate system or height reference of a model placed on an `IfcGeographicCRS` is now refused with an explanation. Before, IFClite accepted the change and it was missing from the exported file. The position of such a model can still be edited.
