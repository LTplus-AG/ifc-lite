---
"@ifc-lite/query": patch
"@ifc-lite/sdk": patch
---

Defer DuckDB integration, STEP map-unit schema lookup, and EPSG catalog loading so non-georeferenced cold model opens avoid unnecessary chunk downloads.
