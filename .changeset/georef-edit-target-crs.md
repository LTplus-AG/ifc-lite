---
"@ifc-lite/export": major
"@ifc-lite/viewer": patch
---

A georeference edit in a file with several `IfcProjectedCRS` records changes the one its `IfcMapConversion` targets, not the first in the file (#14602). When the `IfcMapConversion` has no `TargetCRS`, or one that is not in the file, it is linked to the file's only `IfcProjectedCRS`. The viewer's export review does not count edits that the export refuses.

**Breaking change.** `StepExporter.export` now throws for a CRS edit in two more cases where it used to return a file with the edit on the wrong record or without effect:

- The `IfcMapConversion` has no `TargetCRS` that exists, and the file has several `IfcProjectedCRS`.
- The session itself cleared `TargetCRS`, or pointed it at a missing record, with `setPositionalAttribute`. That edit would replace the link.

Handle the error with `isGeorefRefusal(error)`; its message starts with `Georeferencing was not exported:`. To get a file, point `TargetCRS` at an existing `IfcProjectedCRS`, or export without the CRS edit. The mutation-log STEP writer of the Rust crate `ifc-lite-export` refuses the same two cases.
