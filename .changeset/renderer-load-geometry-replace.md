---
"@ifc-lite/renderer": minor
---

Add an optional `{ replace?: boolean }` option to `Renderer.loadGeometry` to clear the loaded model, overlays, caches, cold-storage source, and model-to-scan deviations in place while preserving the camera pose, viewport, residency budgets, and loaded scans.
