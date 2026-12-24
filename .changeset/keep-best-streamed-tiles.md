---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

A streamed model whose view needs more tiles than the GPU memory holds keeps the most important ones. The viewer used to load every wanted tile and let the pool evict the oldest, which were the most important. Now only a less important tile ever makes room, and no more of them than needed. With the memory full, a view gives a tile up when eight that were not much larger found no room, so the viewer no longer prepares dozens of tiles it can't show. Prepared tiles are kept on disk also when they found no room, and when the browser gives no more space, the oldest of them go. How much is visible at the same time still depends on the GPU memory. Every buffer needs its memory in one piece, so the plan looks for gaps that are long enough, not only for enough bytes. `UnboundedTileLayer.isFull()` tells the caller when it is nothing unusual that a tile finds no room.
