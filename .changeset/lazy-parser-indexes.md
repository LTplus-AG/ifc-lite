---
"@ifc-lite/parser": minor
"@ifc-lite/data": patch
"@ifc-lite/sdk": patch
"@ifc-lite/create": patch
---

Add lazy columnar `byType` (`LazyByTypeMap`, `columns-by-type-v1` worker transport) and CSR-packed on-demand relationship maps (`LazyPackedIdListMap`), forward optional pre-interned `typeIndices`/`typeStrings` on `WorkerParser.setEntityIndex`, and avoid eager `byType` bucket materialization in data, SDK, create, and viewer readers.
