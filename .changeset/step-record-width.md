---
"@ifc-lite/encoding": minor
"@ifc-lite/parser": patch
"@ifc-lite/validate": minor
"@ifc-lite/create": major
"@ifc-lite/wasm": major
---

A STEP record that holds more than 256 attributes, or more than 16,777,216 values counting every list member, is refused with an error that names it and the limit. The Rust decoder and the TypeScript readers refuse at the same width, and the Rust decoder counts the record with its other refused records. No IFC entity has more than 27 attributes, and one face set may still hold about 4 million triangles. `@ifc-lite/encoding` exports the check as `stepRecordWidthRefusal`.

Breaking for a record over either limit: copying it in `@ifc-lite/create` and `readStepRecord` in `@ifc-lite/validate` now throw, and so does `planSectionExport` in `@ifc-lite/wasm` for a file that holds one.
