---
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Support inch, yard, mile, kilometre, and the EPSG survey length units (such as Clarke's link, Gold Coast foot, Indian yard, and German legal metre) across the TypeScript and Rust georeferencing readers, STEP exporters, SDK validation, and viewer authoring. Synchronize existing `ePSet_MapConversion` and `ePSet_ProjectedCRS` property sets beside written `IfcMapConversion` and `IfcProjectedCRS` records in both STEP exporters, preserving set identities, descriptions, and unrelated properties, and emitting explicit warnings when legacy sets cannot safely follow. A property that a written `IfcComplexProperty` still lists is now kept in the exported file.
