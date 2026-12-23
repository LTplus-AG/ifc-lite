---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

A streamed model whose view needs more tiles than the GPU pool holds keeps the most important ones. The viewer used to load every wanted tile and let the pool evict the oldest, which were the most important. `UnboundedTileLayer.isFull()` tells the caller when the pool is about to evict.
