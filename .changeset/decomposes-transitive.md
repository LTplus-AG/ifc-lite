---
"@ifc-lite/sdk": minor
"@ifc-lite/sandbox": minor
"@ifc-lite/cli": patch
---

Add an optional `{ transitive: true }` second argument to `bim.decomposes` (and `bim.query.decomposes` in the sandbox) to walk `IfcRelAggregates` and `IfcRelNests` parts across all levels, nearest level first, returning each descendant once and ending cycles quietly.
