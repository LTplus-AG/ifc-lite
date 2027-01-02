---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

An element keeps its other bodies when one of them lies far from the origin and can't be meshed. The failed body is left out and counted as dropped, as near the origin. Before, the whole element was missing.
