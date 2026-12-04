---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Merging models keeps an edit to a non-container record that a later model repeats under an earlier model's GlobalId. When both models have the same source schema and length unit, the repeat is merged only if its content matches the earlier record or a copy already written with a new GlobalId; otherwise it is written with a new GlobalId and the merge warns, naming up to three of the GlobalIds. A property set compares its property values, in any order, and a type compares its own property sets, so a type whose property set was edited is written anew along with it. A type whose property sets only got new GlobalIds is merged, and the later model's copies of those sets are no longer written with nothing naming them. When an element ends up with two property sets of the same name from different models, both are kept and the merge names the element and the models. Projects and spatial containers (site, building, storey, space and the like) still merge by GlobalId alone, and so does any repeat between models whose schema or length unit differ.
