---
"@ifc-lite/renderer": patch
---

Reuse streamed vertex buffers when finalizing entities routed to full-precision buckets. Ordinary entities still quantize, and thin rims retain full precision without a second upload when the fragments match the final batch.
