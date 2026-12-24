---
"@ifc-lite/renderer": patch
---

`UnboundedTileLayer` holds far more of a model in the same GPU memory. Its buffers were handed out in pages of 64 KiB, but most shared shapes and instance groups are far smaller. 512 different shapes filled their pool, every further tile with a new shape was refused, and a tile with more than 512 shapes of its own could never load. Pages now have 1 KiB.

`uploadTile()` takes a new optional parameter `room`: the tiles that may leave for the new one, the least important first, and how many tiles may stay. Then no other tile leaves, only as many as needed, and none when all of them together are not enough. This counts the memory for tiles, for shared shapes and for product tables. `memoryFreed()` tells when to try again. Tiles and product tables each take less than 80 % of their memory, as before. Without `room` the tiles drawn longest ago leave, as before.
