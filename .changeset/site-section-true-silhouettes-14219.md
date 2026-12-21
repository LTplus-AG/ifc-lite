---
"@ifc-lite/drawing-2d": patch
---

Site sections draw a neighbouring building's silhouette as its real outline in the depth band instead of its bounding rectangle, so gables, hipped and stepped roofs keep their shape. Triangulation diagonals and edges hidden inside the building are left out, and a building reaching past the band, or with parts in front of the plane, shows only what lies inside the band.
