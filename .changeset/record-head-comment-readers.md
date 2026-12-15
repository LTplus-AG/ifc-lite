---
"@ifc-lite/parser": patch
"@ifc-lite/export": minor
"@ifc-lite/sdk": patch
"@ifc-lite/wasm": patch
---

Read past comments in a record head (`#8 /* ( */ = IFCX(...)`, `#8 = /* c */ IFCX(...)`, `#8 = IFCX /* ( */ (...)`) in six more readers that took the first `(` or the bytes after `=` (#13707): the parser's pre-pass type reader (`buildEntityRefsFromIndex`), the SDK's dangling-reference check, the export's opening propagation for hidden walls, `findOuterArgs` (unit rescaling), `parseStepAttributeToken` (merge), and the Rust leading-GlobalId readers. Before, a comment in the head could type a record as `/*`, report a `#N` inside the comment as a dangling reference, drop the openings of a hidden wall, or read a GlobalId-shaped string in the comment as the record's GlobalId. `@ifc-lite/export` now exports `stepArgumentListOpenInBytes`.
