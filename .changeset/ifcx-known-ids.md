---
"@ifc-lite/ifcx": minor
---

`parseIfcx` and `parseFederatedIfcx` take `knownIds`: the ids earlier versions of the document were given, by path. An entity at a known path keeps its id, and the id of a deleted one is never given out again.
