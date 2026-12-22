---
"@ifc-lite/renderer": patch
---

Spread the end-of-stream move of compact meshes to merged batches over several turns, so the viewer keeps drawing and handling input while a large model settles. A load whose compact meshes all move to merged batches can now be stored as a finished scene.
