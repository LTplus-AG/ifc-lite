---
"@ifc-lite/renderer": patch
---

`Camera.fitToBounds` and `Renderer.fitToView` now account for narrow viewports, active perspective lens shift, and orthographic zoom when the box would otherwise be clipped at the edges, moving back or widening zoom just far enough while leaving poses that already fit unchanged.
