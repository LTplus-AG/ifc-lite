---
"@ifc-lite/export": patch
---

A georeference edit in a file with several `IfcProjectedCRS` records changes the one its `IfcMapConversion` targets, not the first in the file (#14602). When the `IfcMapConversion` has no `TargetCRS`, or one that is not in the file, it is linked to the file's only `IfcProjectedCRS`; with several, the export refuses the edit and says why.
