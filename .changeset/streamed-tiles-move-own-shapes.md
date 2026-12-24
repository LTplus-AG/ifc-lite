---
"@ifc-lite/renderer": patch
---

A tile of a streamed model is shown when one of its own shared shapes lies in the middle of nearly full GPU memory (#14890). Such a shape used to stay where it was and split the free memory into gaps that were too short for the tile's other shapes. It is now loaded again in another place, unless a tile that stays visible uses it.
