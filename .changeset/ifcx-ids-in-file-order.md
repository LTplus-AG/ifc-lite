---
"@ifc-lite/ifcx": minor
---

`parseIfcx` takes `idsInFileOrder`: entities are numbered in the order the file first names them instead of the order of its tree, so a document that only grows at its end keeps every id.
