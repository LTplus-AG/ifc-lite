---
"@ifc-lite/viewer": patch
---

The viewer starts with less code: what opens Gaussian splat captures, and what aligns models in different map systems, is loaded when a file needs it. If that code cannot be loaded, the open models stay as they are, the viewer says so, and the next attempt loads it again.
