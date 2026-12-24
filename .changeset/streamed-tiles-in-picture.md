---
"@ifc-lite/viewer": patch
---

A large streamed model whose tiles do not all fit into the GPU memory now loads those in the picture first. Until now only tiles behind the camera counted less, so much of the memory could go to objects beside, above or below the picture (#14929). Tiles outside it stay loaded while there is room, and a tile that is loaded gives way only to one that clearly matters more.
