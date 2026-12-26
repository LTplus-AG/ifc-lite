---
"@ifc-lite/renderer": patch
---

Released geometry replayed during Exploded or storey-mode switches now consolidates compatible per-slice GPU fragments into bucket batches in bounded-VRAM waves instead of leaving one draw call per slice per bucket (#15080).
