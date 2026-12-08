---
"@ifc-lite/drawing-2d": patch
---

A projected, hidden or overhead line that lies inside a cut face is no longer drawn over the cut fill. The hidden-line depth buffer has no face on the section or plan cut plane (a cut solid has nothing there), so an edge a few centimetres behind the plane inside a cut wall or slab, such as a window frame or an opening reveal, printed as a line or a dash across the wall's cut fill. The generator now leaves out the part of each such line strictly inside a cut face, with or without hidden-line removal. A line on the outline of the cut stays, and a line on a seam between two cut faces (the layers of a wall, a wall against a slab) is left out because the cut lines draw that seam. Rooms and openings do not hide anything, and an overhead line is not hidden by its own element's cut face, so a roof cut by a plan keeps its ridge dashed. Drawings that had lines inside cut faces change.
