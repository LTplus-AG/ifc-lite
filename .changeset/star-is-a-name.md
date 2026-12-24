---
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/wasm": patch
---

Renaming an element to `*` saves the name as text; it was written as the STEP token for a derived value. A created element whose name is marked as text, such as `{ literal: '#12' }`, now reads back with that name before the export too.
