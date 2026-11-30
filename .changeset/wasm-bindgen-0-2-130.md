---
"@ifc-lite/wasm": patch
---

Built with wasm-bindgen 0.2.130. The glue now keeps JS values in the externref
table instead of a JS-side heap array, and numeric slice and `Vec` parameters
are typed as `Float32Array | number[]` (and the like), matching what the glue
already accepted. A JS exception caught by the engine, such as a throwing
callback, getter or iterator, no longer strands a table slot.

The default glue now imports JS shims from `pkg/snippets/`. npm installs
already ship that directory. If you self-host by copying files, serve
`snippets/` next to `ifc-lite.js`, or the glue fails to load.

The parameter widening is the only API change (types derived with
`Parameters<...>` see the wider union), and at runtime only invalid input
behaves differently, freeing the arguments already copied.
