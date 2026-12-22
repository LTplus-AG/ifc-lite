---
"@ifc-lite/wasm": minor
"@ifc-lite/server-bin": patch
---

A placement whose coordinate does not fit the f32 of a mesh (beyond about 3.4e38, for example `1.E39`) now refuses its element and counts it in the refused-element diagnostics, exactly as `1.E400` already did. This covers an object placement, the Position of a geometry item, the LocalOrigin of a mapped item, and a linear or grid placement. Before, the element reached the mesh, instance and glTF output with infinite or meaningless positions. A 2D symbol placed at such a number is not drawn either, also when only the world coordinate system of its context is that far away. If a linear placement holds such a number, a STEP export that normalizes the map conversion writes the file without that normalization and gives a warning. A section export (`planSectionExport`) of a file with such an element now stops with an error; before, it returned infinite positions. The check applies to each coordinate as written in the file; the sum of nested placements, a length unit above a metre and the Scale of a mapped item are not checked. Real coordinates are far inside the limit: earth-centred coordinates in millimetres stay below 1e10.
