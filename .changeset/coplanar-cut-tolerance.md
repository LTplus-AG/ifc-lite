---
"@ifc-lite/drawing-2d": patch
---

A section or plan cut that lies on a face of the model now cuts as a plane a hair beyond it, on the side the drawing looks at. A section exactly on the jamb of an opening cuts the wall solid (looking away from the opening) or under the sill and over the head (looking into it), instead of drawing only part of the wall. A plan a few µm under a sill draws the wall whole, with no hole where the sill's flat face was cut along the diagonals of its triangles: a vertex within 10 µm of the plane now counts on the far side. That tolerance grows with the float32 noise of the coordinates the plane actually reads, so an element stored far from the origin along the plane is still cut. A slab top or a wall face lying exactly on the band edge of a plan, section or elevation stays on the drawing, though the cut position carries rounding (0.4 * 3 is 1.2000000000000002); a face-picked plane keeps its exact band depths.
