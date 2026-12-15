---
"@ifc-lite/renderer": patch
---

Extract camera pose, projection, bounds, adaptive fit, and surface-zoom state helpers into `camera-pose-ops.ts` to bring `camera.ts` below the 400-line module budget with no behavioral or public API changes.
