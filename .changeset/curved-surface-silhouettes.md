---
"@ifc-lite/drawing-2d": patch
---

Draw the outline of curved surfaces in sections, elevations and plans drawn from the mesh silhouette (custom section planes, the 3D-view PDF, views without the Rust outline provider): a round column, a pipe or a curved wall seen side-on now shows its long outline lines instead of only its end caps. A smooth edge is drawn where the surface folds over in the view, decided from the faces' own corners, so a tessellation of 16 or 64 sides draws the same two lines and no facet lines. The outline is tested for occlusion against other elements in the hidden-line raster and against its own element's triangles exactly, so the surface it bounds does not hide it, and the front of a pipe hides its bore however thin the pipe's wall is next to a raster pixel (a 42.4 x 2.6 mm handrail tube, or a pipe on a drawing stretched by a distant element). Folds under 1.5° (millimetre noise on a terrain) draw nothing.
