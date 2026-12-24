---
"@ifc-lite/data": minor
"@ifc-lite/parser": minor
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/rules": patch
---

IFC5 and Parquet exports, SDK queries and filters now keep a name, description, object type or tag such as `$`, `*` or `#12` that was authored as marked text (`stepString`). Previously some of them read `$` as no value and left the text out.

`@ifc-lite/data` adds `isStepString` and `stepAttributeText`, `@ifc-lite/parser` adds `effectiveSlotValue` to read such a text from an effective record.
