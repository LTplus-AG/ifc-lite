---
"@ifc-lite/wasm": patch
---

The export of large files with edits writes the same map units as the normal export: inch, yard, mile and the survey units of the EPSG dataset. It also gives existing `ePSet_MapConversion` and `ePSet_ProjectedCRS` property sets the values of the new georeference. Map unit labels that name a survey unit are read with their exact length (#14603).
