---
"@ifc-lite/wasm": patch
---

A placement whose coordinate does not fit the f32 of a mesh (beyond about 3.4e38, for example `1.E39`) now refuses its element and counts it in the refused-element diagnostics, exactly as `1.E400` already did. This covers an object placement, the Position of a geometry item, the LocalOrigin of a mapped item, and a linear or grid placement. Before, the element reached the mesh, instance and glTF output with infinite or meaningless positions. The check applies to each coordinate as written in the file; the sum of nested placements, a length unit above a metre and the Scale of a mapped item are not checked. Real coordinates are far inside the limit: earth-centred coordinates in millimetres stay below 1e10.
