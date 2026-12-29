---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Accept scan alignment landmarks on unchanged surfaces when picking falls back to the CPU. `PickResult.cpuRay` now tells hosts that `worldXYZ` lies on the exact pointer ray, and whether the raycast could test everything on screen.
