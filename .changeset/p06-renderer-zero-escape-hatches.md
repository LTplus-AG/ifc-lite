---
"@ifc-lite/renderer": patch
---

Eliminate the remaining 4 production `as unknown as` casts in `packages/renderer` via a structural replay-host type guard and a generic `scoped<T>` Gaussian helper. `replayReleasedGeometry` outcomes are unchanged, including for transparent proxies, scenes from another loaded copy of the package, and custom `SceneContents` adapters.
