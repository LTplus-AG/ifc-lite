---
"@ifc-lite/wasm": patch
---

Speed up Rust glTF/GLB export in `ifc-lite-export` without changing output bytes: streamed passes skip unused space/zone properties and presentation layers while keeping default chunking, binary emission uses bulk and stack-batched writes without redundant index copies, instancing hoists the model-wide conjugation basis out of occurrence loops, and node/asset metadata serializes through typed structs with interned strings and pre-sized JSON buffers.
