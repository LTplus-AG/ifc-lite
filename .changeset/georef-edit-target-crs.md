---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

A georeference edit in a file with several `IfcProjectedCRS` records changes the one its `IfcMapConversion` targets, not the first in the file (#14602). When the `IfcMapConversion` has no `TargetCRS`, or one that is not in the file, it is linked to the file's only `IfcProjectedCRS`; with several, the export refuses the edit and says why. It also refuses it when the session itself cleared `TargetCRS`, or pointed it at a missing record, with `setPositionalAttribute`, because that edit would replace the link. The viewer's export review does not count edits that the export refuses.
