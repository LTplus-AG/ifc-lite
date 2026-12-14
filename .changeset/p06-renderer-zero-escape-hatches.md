---
"@ifc-lite/renderer": patch
---

Eliminate the remaining 4 production `as unknown as` casts in `packages/renderer` via a read-through replay-state view (each access one plain property read or write on the scene, in the same order and number as before) and a generic `scoped<T>` Gaussian helper. `replayReleasedGeometry` outcomes are unchanged, including for transparent proxies and forwarding facades, scenes from another loaded copy of the package, and custom `SceneContents` adapters that carry none of the scene's replay state; an adapter carrying only part of it may now fail earlier, on the first missing or mistyped field.
