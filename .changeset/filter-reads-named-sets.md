---
"@ifc-lite/parser": minor
"@ifc-lite/rules": patch
---

Filters and rules by a property or quantity are much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets that its rules ask for, patterns and names in another case included. `@ifc-lite/parser` exports the reader for this as `createSourceSetReader(store, kind)`: it reads one kind of set from the file by a name or a test of names, and keeps no sets between elements. A filter no longer warns about a damaged value in a set that it does not ask for.

Fixed: `createNamedSetReader`, and with it `EntityQuery.whereProperty()` and `bim.query().where()`, failed with a `RangeError` on a model with a set name that has a malformed escape. Such a set is now reported and passed over, as in a full read.
