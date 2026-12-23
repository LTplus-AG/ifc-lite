---
"@ifc-lite/renderer": patch
---

`UnboundedTileLayer` holds far more of a model in the same GPU memory. Its buffers were handed out in pages of 64 KiB, but most shared shapes and instance groups are far smaller. 512 different shapes filled their pool, every further tile with a new shape was refused, and a tile with more than 512 shapes of its own could never load. Pages now have 1 KiB. When the pool for shapes is full, those that no tile uses any more make room, the longest unused first.
