---
"@ifc-lite/ifcx": minor
---

`parseIfcx` and `parseFederatedIfcx` take `knownIds`: the ids earlier versions of the document were given, by path. An entity at a known path keeps its id, and the id of a deleted one is never given out again. Ids that are given twice, or that do not fit, are refused with the reason. `resolveNodePaths` resolves edges that name their target by a path (`project/level`), as composition does.
