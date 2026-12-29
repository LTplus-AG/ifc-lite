---
"@ifc-lite/viewer": patch
---

Replace the double type casts for worker OffscreenCanvas rendering in the PDF browser backend with an explicit PDF.js render-surface declaration and union raster-surface contract, with no runtime behavior change.
