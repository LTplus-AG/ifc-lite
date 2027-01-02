---
"@ifc-lite/parser": patch
"@ifc-lite/create": patch
"@ifc-lite/sdk": patch
---

Cache the resolved relationship overlay per store and mutation view revision and index overlay edges by endpoint so repeated `related()` and `decomposes()` queries with unsaved edits resolve once per revision instead of once per call.
