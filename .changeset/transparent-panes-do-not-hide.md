---
"@ifc-lite/drawing-2d": patch
---

Any translucent mesh (colour alpha below 0.999, such as window or door glazing) no longer counts as an occluder in the hidden-line stage, so a mullion or the far side of a frame behind glass is drawn visible instead of dashed. The pane's own edges are unchanged, and opaque meshes occlude as before.
