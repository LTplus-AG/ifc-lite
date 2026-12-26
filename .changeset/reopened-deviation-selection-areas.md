---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Reopened models served from the browser's stored copy now work in deviation analysis and selection quantity mesh areas without reloading the file or keeping all shapes in memory:

- **BIM ↔ scan deviation:** deviation analysis reads stored flat shapes alongside instanced shapes, keeps the uploaded BVH across COPC point-cloud LOD refreshes, and refuses unreadable, displaced, or mid-run-changed models instead of comparing against only instanced triangles.
- **Selection mesh areas:** the selection quantities panel computes triangulated surface areas from stored flat shapes on demand when an element of a reopened model is selected, shows loading while reading, and withholds rescaled or unreadable stored areas rather than showing `0 m²`.
