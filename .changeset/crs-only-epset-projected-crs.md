---
"@ifc-lite/parser": patch
"@ifc-lite/sdk": patch
"@ifc-lite/wasm": patch
---

A file whose only georeference is an `ePSet_ProjectedCRS` property set, with no `ePSet_MapConversion`, `ePSet_MapConversionScaled` or `ePSet_RigidOperation`, now reads back as that CRS (name, datum and map unit) with no placement, as an `IfcProjectedCRS` without an `IfcMapConversion` does (#12665). The TypeScript and Rust readers agree, and `bim.georef.get()` on an edited IFC2X3 model says the same. An `ePSet_ProjectedCRS` beside an operation set reads as before. Such a file no longer falls back to the IfcSite location, as with a lone `IfcProjectedCRS`; a blank Name still declares nothing.
