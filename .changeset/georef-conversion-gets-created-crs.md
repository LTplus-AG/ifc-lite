---
"@ifc-lite/export": major
---

Adding a CRS to a file whose `IfcMapConversion` has none links that conversion to the new `IfcProjectedCRS`. Before, the conversion stayed without a CRS, and an edit of both added a second conversion (#14602).

**Breaking change.** `StepExporter.export` now throws for a CRS edit when the file's `IfcMapConversion` already targets an `IfcGeographicCRS`. Before, it returned a file with an `IfcProjectedCRS` that nothing referenced or with a change to an unrelated one, and a new position went to the conversion onto the geographic CRS. An edit of the position alone is still written.

Handle the error with `isGeorefRefusal(error)`; its message starts with `Georeferencing was not exported:`. To get a file, export without the CRS edit. The mutation-log STEP writer of the Rust crate `ifc-lite-export` refuses the same case.
