---
"@ifc-lite/parser": patch
"@ifc-lite/query": patch
"@ifc-lite/sdk": patch
---

Filtering entities by property or quantity set in `bim.query().where()` and `EntityQuery.whereProperty()` is substantially faster on STEP models. Queries now inspect set names before decoding property or quantity members, read quantity sets only when property sets do not match on unedited stores, and construct entity records only for surviving matches.
