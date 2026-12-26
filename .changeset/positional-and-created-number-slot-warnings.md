---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Text that is not a number is no longer written into numeric attributes by positional edits or on entity creation.

Setting a whole-number, decimal or count attribute by position to a non-numeric value (including empty text) now keeps its previous value and reports a warning. When a created entity carries such a value, the attribute is written as `$` and reported in the warnings, both alone and in a merge. Numeric text (`'3'`), `$` and `*` continue to work as before.
