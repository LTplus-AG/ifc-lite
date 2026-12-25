---
"@ifc-lite/server-bin": patch
---

The georeference the server returns has the exact map unit length when `ePSet_ProjectedCRS` names a survey unit of the EPSG dataset, such as `Clarke's link`. Before, the label was not recognised and the response had no map unit length (#14603).
