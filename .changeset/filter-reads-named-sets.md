---
"@ifc-lite/parser": minor
"@ifc-lite/rules": patch
---

Filters and rules by a property or quantity are much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets that its rules ask for, patterns and names in another case included. `createNamedSetReader` in `@ifc-lite/parser` also takes a function that tests set names, and with `fromSource` it reads the file even where the store has other property or quantity readers. A filter no longer warns about a damaged value in a set that it does not ask for.
