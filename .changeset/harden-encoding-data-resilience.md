---
"@ifc-lite/encoding": patch
"@ifc-lite/data": patch
---

Harden `@ifc-lite/encoding` and `@ifc-lite/data` against malformed inputs, crashes, and algorithmic-complexity DoS vectors: guard `\S\` scalar bounds, memoize `\X0\` scanning in `decodeIfcString`, align `decodeStepStringLiteral` with Rust, clamp `splitStepTopLevel` depth, bound `parsePropertyValue` / `parseStepValue` / `serializeValue` nesting and cycles, close `stepRecordWidthRefusal` token-count bypasses, reject invalid `ifcGuidToUuid` first characters, eliminate ReDoS in EPSG `CODE_FORM`, validate columnar table counts and CSR bounds, guard plain-object prototype lookups, prevent `firstProjAxis` overflow/`NaN`, remove NUL-key collisions in property set grouping, and validate `decodeSchemaTable` shape tags.
