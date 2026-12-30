---
'@ifc-lite/export': patch
'@ifc-lite/wasm': patch
---

STEP export writes a named reference to a list attribute as a list, including when the element type is a mixed SELECT. It warns when a named value cannot represent the list and keeps the original slot. Use a positional array to edit text, numeric or nested lists.
