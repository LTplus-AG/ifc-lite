---
"@ifc-lite/rules": patch
---

A strict numeric filter condition (`>`, `<`, `>=`, `<=`) no longer reads a blank
value or a blank threshold as the number 0, so an empty text no longer satisfies
conditions such as `< 5`.
