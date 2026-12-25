---
"@ifc-lite/parser": minor
"@ifc-lite/query": patch
"@ifc-lite/sdk": patch
---

Filtering elements by a property or quantity in `bim.query().where()` and `EntityQuery.whereProperty()` is much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets it asks for. `@ifc-lite/parser` exports the reader for this as `createNamedSetReader`. A filter no longer warns about damaged or too deeply nested values in a set that it does not ask for.
