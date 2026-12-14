---
"@ifc-lite/renderer": patch
---

Eliminate the remaining 4 production `as unknown as` casts in `packages/renderer` via a read-through replay-state view (each access one plain property read or write on the scene, in the same order and number as before) and a generic `scoped<T>` Gaussian helper. `replayReleasedGeometry` outcomes are unchanged, including for transparent proxies and forwarding facades, scenes from another loaded copy of the package, and custom `SceneContents` adapters that carry none, or only some, of the scene's replay state: values are held opaque and checked only where an operation needs their shape, as the cast's value would have failed there.
