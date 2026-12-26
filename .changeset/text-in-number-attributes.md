---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Text that is not a number is no longer written into an attribute that holds whole numbers.

Setting such an attribute by name to a text like `many` wrote the quoted text into the file, which is not valid. The edit is now refused, as it already was for decimal attributes: the attribute keeps its old value and a warning names the edit. Numbers, `$`, `*` and an empty value are written as before.
