---
"@ifc-lite/export": patch
---

Adding a CRS to a file whose `IfcMapConversion` has none links that conversion to the new `IfcProjectedCRS`. Before, the conversion stayed without a CRS, and an edit of both added a second conversion (#14602).

When that conversion already targets an `IfcGeographicCRS`, a CRS edit now stops the export with an error that says so. Before, it wrote an `IfcProjectedCRS` that nothing referenced or changed an unrelated one in the file, and a new position went to the conversion onto the geographic CRS. An edit of the position alone is still written.
