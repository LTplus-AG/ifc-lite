---
"@ifc-lite/wasm": patch
---

Built with wasm-bindgen 0.2.130. The glue now keeps JS values in the externref
table instead of a JS-side heap array, and numeric slice and `Vec` parameters
are typed as `Float32Array | number[]` (and the like), matching what the glue
already accepted. A JS exception caught by the engine, such as a throwing
callback, getter or iterator, no longer strands a table slot.

Patch, not minor or major: no export is added, removed or renamed, and apart
from that parameter widening every public declaration is unchanged. No return
type, getter or field changed. Runtime differences only affect invalid input:
an argument the glue rejects now frees the ones already copied. Code that
derives types from these parameters (`Parameters<...>`) now sees the wider
union.
