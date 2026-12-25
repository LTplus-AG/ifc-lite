---
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/wasm": patch
---

Renaming an element to `*` saves the name as text; it was written as the STEP token for a derived value. A created element whose name is marked as text with `{ literal: ... }`, such as a name that looks like a record reference (`#` and a number), now reads back with that name before the export too.
