---
"@ifc-lite/wasm": patch
---

Slabs and walls with hundreds of overlapping openings can take far less work to load. Clusters that large are no longer merged first; their openings are cut one by one. The reported number of failed cuts can also drop on such models without any change to the geometry, because an abandoned merge is no longer counted as a failure.
