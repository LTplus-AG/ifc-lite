---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Merging models no longer drops an edit when a later model repeats an earlier model's GlobalId. A repeated record is merged only when its content matches the earlier one; otherwise it is written with a new GlobalId and the merge warns, naming up to three of the GlobalIds. Property sets compare their property values too. Projects and spatial containers (site, building, storey, space and the like) still merge by GlobalId alone on purpose, since discipline models share them and often name them differently. Content is compared only between models with the same schema and length unit, so a file merged with its own schema or unit conversion still merges.
