---
"@ifc-lite/geometry": patch
---

Reduce temporary allocations in geometry workers by queuing vertex buffers for transfer only when a mesh travels outside the packed batch streams.
