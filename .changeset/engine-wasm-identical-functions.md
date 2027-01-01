---
"@ifc-lite/wasm": patch
"@ifc-lite/codegen": patch
---

The geometry engine (`pkg/ifc-lite_bg.wasm`) is about 105 KB smaller before compression, with the same meshes and the same API. It holds one copy of functions that compile to identical code, stores each IFC type name once, and no longer carries wasm-bindgen's debug names, so browser stack traces show numbers for a few more functions. The download stays about the same size, because repeated code already compressed well. Rust type tables written by `@ifc-lite/codegen` now hold each type name once in WASM builds.
