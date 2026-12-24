---
"@ifc-lite/parser": minor
"@ifc-lite/viewer": minor
---

The Groups tab lists classifications with their references and the elements of each, and Isolate shows one reference or everything below it. Selecting a classified element elsewhere opens its reference and scrolls to its row (#14504).

`@ifc-lite/parser` exports `buildClassificationUsageTree(store, view?)`, which returns every used `IfcClassification` with its nested `IfcClassificationReference`s and their elements.

In a model opened from the processing server, a classification given to a type in this session now also applies to the elements the file gave that type. `extractClassificationsOnDemand` left them out, so Properties, lists and filters did too.
