---
"@ifc-lite/codegen": patch
"@ifc-lite/parser": patch
---

Emit only referenced `types`, `enums`, and `selects` imports in generated `entities.ts`, reference all imported symbols in generated `test-compile.ts`, remove the dead `_generateGeometryCategories_removed` function from `rust-generator.ts`, and regenerate the committed schema outputs.
