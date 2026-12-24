---
"@ifc-lite/viewer": patch
---

F and Frame now move the camera to the selected elements of a large model opened in read-only streaming mode, also when their part of the model is not loaded yet. Before, nothing happened. If you move the camera or select something else while the position is being read, your move is kept. A message says when the elements have no geometry, when the file is still being indexed, when their position could not be found, and when not all of them could be measured, for example in a selection of more than 1024 elements.
