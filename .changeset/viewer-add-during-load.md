---
"@ifc-lite/viewer": patch
---

A model added while the first one is still loading no longer shares its element ids. Before, when the added model finished first, a click, hide, isolate or colour on one model could reach an element of the other, and a georeferenced model was not aligned to the first one. The added model now loads alongside it and joins the scene once the first has its ids. Cancelling an added point cloud before it has joined also takes it off the screen and frees its memory.
