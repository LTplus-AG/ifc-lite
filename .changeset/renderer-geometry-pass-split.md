---
"@ifc-lite/renderer": patch
---

Internal refactor: the main colour pass's geometry draws (batched, instanced, textured, partial, transparent and selection draws, plus the per-mesh fallback) move out of the renderer's frame body into their own module. Rendering and the public API are unchanged.
