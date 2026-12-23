---
"@ifc-lite/sdk": patch
---

`georef.set` and `georef.update` accept `INCH`, `YARD`, `MILE` and the survey units of the EPSG dataset (such as `Clarke's link`) as map unit. Before, they were refused (#14603).
