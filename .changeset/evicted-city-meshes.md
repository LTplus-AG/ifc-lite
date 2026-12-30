---
"@ifc-lite/viewer": patch
---

When a camera move pushes a city tile out of graphics memory, the viewer now checks its measured bounds even if its scanned position is too small to see. Visible missing geometry can trigger the warning and reuse sampled stand-ins even when the original upload succeeded.
