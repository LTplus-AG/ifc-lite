---
"@ifc-lite/renderer": patch
---

Gaussian splats are now sorted back to front by distance from the camera, as KHR_gaussian_splatting's `cameraDistance` sorting method specifies. They were sorted by projected depth, which orders splats near the edge of a wide field of view differently.
