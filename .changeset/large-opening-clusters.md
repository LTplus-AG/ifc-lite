---
"@ifc-lite/wasm": patch
---

Slabs and walls with hundreds of overlapping openings load much faster. Merging that many openings first could take minutes and was then discarded; they now go straight to the individual cuts. The reported number of failed cuts can also drop on such models without any change to the geometry, because an abandoned merge is no longer counted as a failure.
