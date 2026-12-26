---
"@ifc-lite/renderer": patch
---

Measuring, snapping, section hover, and zoom-to-cursor stay responsive on large models with tens of thousands of repeated parts. Surface picking now indexes repeated parts after a short warm-up at the current scene state (reusing the renderer's flat spatial tree) instead of scanning every part on each pointer move, and triangle raycasting avoids per-triangle temporary allocations, while keeping small models and single-move drags on the direct scan with identical hit selection, tie-breaking, visibility, section clipping, and edit updates.
