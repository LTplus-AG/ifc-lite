---
"@ifc-lite/viewer": patch
---

With geometry kept only on the GPU (`?perf.gpuOnly`), a clash run or duplicate scan no longer misses clashes when the viewer frees the model shapes from memory while it runs. It reads the shapes again from the stored copy. If that is not possible, the clash run names the model that could not be read, and the duplicate scan says that it is incomplete. A run that ends because a model was moved while its elements were collected now says so (#14887).
