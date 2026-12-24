---
'@ifc-lite/renderer': patch
'@ifc-lite/viewer': patch
---

Measuring and snapping now read the stored ordinary shapes of a model reopened from the browser cache, so surface hits and magnetic edge/vertex/corner snaps match the first opening. Stored shapes are read on demand with single-flight coalescing, indexed with a BVH for fast raycasts, refused cleanly if the stored copy is unreadable or the model was turned or aligned, and released as soon as you leave the Measure tool.
