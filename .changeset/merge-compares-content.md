---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Merging models keeps an edit to a non-container record that a later model repeats under an earlier model's GlobalId. When both models have the same source schema and length unit, the repeat is merged only if its content matches the earlier record (a property set compares its property values, in any order); otherwise it is written with a new GlobalId and the merge warns, naming up to three of the GlobalIds. Projects and spatial containers (site, building, storey, space and the like) still merge by GlobalId alone, and so does any repeat between models whose schema or length unit differ.
