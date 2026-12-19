---
"@ifc-lite/geometry": minor
"@ifc-lite/viewer": patch
---

When a WASM call traps, the `free()` that follows no longer replaces the original error with "attempted to take ownership of Rust value while it was borrowed". `IfcLiteBridge.dispose()` no longer throws when the engine handle cannot be freed; it leaves a `console.debug` line instead. `@ifc-lite/geometry` exports `freeWasmInstanceQuietly` for callers that own an engine handle.
