---
"@ifc-lite/drawing-2d": patch
---

Pass the active triangle count in the GPU section-cut plane uniform buffer so reused triangle buffers do not process stale suffix triangles, and classify GPU triangle vertices by viewed-side transitions so on-plane vertices emit order-invariant section segments.
