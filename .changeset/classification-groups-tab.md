---
"@ifc-lite/parser": minor
"@ifc-lite/viewer": minor
---

The Groups tab lists classifications with their references and the elements of each, and Isolate shows one reference or everything below it (#14504).

`@ifc-lite/parser` exports `buildClassificationUsageTree(store, view?)`, which returns every used `IfcClassification` with its nested `IfcClassificationReference`s and their elements.
