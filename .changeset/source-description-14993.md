---
'@ifc-lite/parser': patch
'@ifc-lite/cache': patch
---

Keep the original STEP Description for non-relationship entities in IFCX and Parquet exports, including after a Name edit. Relationship records (`IfcRel*`) still export an empty Description. Older viewer caches refresh once to populate the missing values.
