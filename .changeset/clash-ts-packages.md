---
"@ifc-lite/geometry": minor
"@ifc-lite/renderer": minor
"@ifc-lite/clash": patch
---

Add zero-hydration compact-shell position/index decoding and exact-bounds accumulation (`@ifc-lite/geometry/compact-shell`), zero-materialization `Scene.getInstancedClashSnapshot()` (`@ifc-lite/renderer`), O(N log N) spatial-grid clash clustering, and `ClashChunkWorker`-backed `WasmKernel` (`@ifc-lite/clash`).
