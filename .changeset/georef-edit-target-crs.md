---
"@ifc-lite/export": patch
---

A georeference edit in a file with several `IfcProjectedCRS` records changes the one its `IfcMapConversion` targets, not the first in the file (#14602).
