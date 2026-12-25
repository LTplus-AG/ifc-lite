---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

A changes-only IFCX file states what was removed from an element. A deleted property, a deleted quantity and a cleared description are written as `null`, which removes the value when the file is laid over its source. A cleared name is written as an empty text, because without a name a reader shows the old one from the tree. Before, the old value came back without a word.
