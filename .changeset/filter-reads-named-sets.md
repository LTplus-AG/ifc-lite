---
"@ifc-lite/parser": minor
"@ifc-lite/rules": patch
---

Filters and rules by a property or quantity are much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets that its rules ask for, patterns and names in another case included. `createNamedSetReader` in `@ifc-lite/parser` also takes a function that tests set names, and has three options: `fromSource` reads the file even where the store has other property or quantity readers, `only` reads one kind of set, and `keep: false` keeps nothing between elements. A filter no longer warns about a damaged value in a set that it does not ask for.
