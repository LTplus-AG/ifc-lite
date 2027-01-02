---
"@ifc-lite/geometry": patch
---

A load now says so when repeated parts arrive in `event.instancedShards` and nothing reads that field. Files that go to the workers, by default those of 2 MB and more, put parts that repeat there instead of in `event.meshes` unless `enableInstancing` is `false`, so an application that used only `event.meshes` was missing them without a message. About two seconds after `complete` there is one `console.warn` with the number of parts and both ways out: `new GeometryProcessor({ enableInstancing: false })`, or `decodeInstancedShard()`. What a load delivers is unchanged.
