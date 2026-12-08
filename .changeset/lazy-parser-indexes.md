---
"@ifc-lite/parser": minor
"@ifc-lite/data": patch
"@ifc-lite/sdk": patch
"@ifc-lite/create": patch
---

Add an opt-in `lazyIndexes` parse option (default false; `WorkerParser` and `parseColumnar`). Without it every load keeps plain `Map`s exactly as before. With it, pre-pass column parses back `byType` with a lazy columnar `LazyByTypeMap`, borrow SharedArrayBuffer pre-pass columns instead of copying them, and `WorkerParser` requests the `columns-by-type-v1` worker transport, whose on-demand relationship maps arrive as CSR-packed `LazyPackedIdListMap`s. A `keys()` + `get(type)` walk over a `LazyByTypeMap` costs O(entities), not types x entities. Also forward optional pre-interned `typeIndices`/`typeStrings` on `WorkerParser.setEntityIndex`, and avoid eager `byType` bucket materialization in data, SDK, create, and viewer readers.
