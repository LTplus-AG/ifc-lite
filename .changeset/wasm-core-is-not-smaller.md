---
"@ifc-lite/geometry": patch
"@ifc-lite/wasm": patch
---

The READMEs no longer recommend `@ifc-lite/wasm/core` as a smaller download: the normal `@ifc-lite/wasm` is the smallest engine for pages that only need shapes. To go back from `/core`, remove the alias and, in the same step, a `wasmUrls.wasm` that points at the core file.
