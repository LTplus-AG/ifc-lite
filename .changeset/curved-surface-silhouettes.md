---
"@ifc-lite/drawing-2d": patch
---

Draw the outline of curved surfaces in sections, elevations and plans drawn from the mesh silhouette (custom section planes, the 3D-view PDF, views without the Rust outline provider): a round column, a pipe or a curved wall seen side-on now shows its long outline lines instead of only its end caps. A smooth edge is drawn where the surface folds over in the view, decided from the faces' own corners, so a tessellation of 16 or 64 sides draws the same two lines and no facet lines. The outline is tested for occlusion just beyond its rim, so the surface it bounds does not hide it while the front of a pipe still hides its bore. Folds under 1.5° (millimetre noise on a terrain) draw nothing.
