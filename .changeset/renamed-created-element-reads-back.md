---
"@ifc-lite/sdk": patch
---

A created element that is renamed to text such as `*` or `#12` reads back with that name from `bim.entity()`. The name was empty until the model was saved and opened again (#14669).
