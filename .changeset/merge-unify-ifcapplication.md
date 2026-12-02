---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Merging files exported by the same authoring tool no longer writes their shared `IfcApplication` twice. When a later file's application has the same identifier, full name and version as one an earlier file wrote, compared as raw STEP text, it is dropped and its owner histories point at the earlier one. Two identical applications inside one input file stay separate, and so do applications whose raw text differs. The Rust merged writer in `@ifc-lite/wasm` does the same.
