---
"@ifc-lite/parser": patch
---

A map unit label in a property set is now also read when it names one of the survey units of the EPSG dataset, for example `Clarke's link`, `Indian yard`, `British chain (Sears 1922)` or `German legal metre`, each with its exact length. Before, such a label was not recognised (#14603).
