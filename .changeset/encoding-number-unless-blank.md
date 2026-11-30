---
"@ifc-lite/encoding": minor
---

New `numberUnlessBlank(value)`: `Number(value)`, except that blank or
whitespace-only text is NaN instead of 0. `@ifc-lite/lists` and strict
`@ifc-lite/rules` filters now share it, so a blank value no longer counts as 0
in a numeric comparison.
