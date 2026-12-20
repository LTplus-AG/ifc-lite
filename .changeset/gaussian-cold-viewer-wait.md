---
"@ifc-lite/viewer": patch
---

A Gaussian capture opened while the 3D view is still starting now waits for it. Before, dropping a capture on a freshly opened viewer could be refused with a message that WebGPU is not available, in a browser that has it.
