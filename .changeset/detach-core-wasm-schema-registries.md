---
"@ifc-lite/codegen": patch
"@ifc-lite/wasm": patch
---

Smaller engine WASM: detach the five full EXPRESS schema registries from the core WASM bundle by looking up `SchemaSlot` declaration masks in a generated 1,021-byte `KNOWN_SCHEMA_MASKS` table and checking `IfcAsymmetricIShapeProfileDef`'s schema-varying slot instead of `EntityDecoder::attribute_index`. All public APIs, schema answers, and geometry outputs are unchanged.
