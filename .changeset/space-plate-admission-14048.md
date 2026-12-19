---
"@ifc-lite/wasm": major
---

`SpacePlateHandle.addFace` now refuses a ring that touches itself at a point (a pinched bowtie, a vertex lying on another edge, an edge doubling back along its neighbour) with `InvalidPolygon`. Before, such a ring was accepted and became a room whose boundary met itself. Code that drew such rings now gets an error.

Other space-plate fixes change results without a new error. `splitFace` from a vertex the room's boundary passes twice (the end of a wall tying an island to the outline) now leaves on the side the cut runs into, so both pieces keep their real areas. `netOutline(face, true)` and `gapBoundary(face, factor < 0)` return the centreline outline instead of an inside-out ring when the walls are thicker than half the room's width. `removeEdge` between two rooms now dissolves the redundant collinear nodes and spurs the removed wall leaves, as it already did for bridge and exterior walls. `findVertexNear` with a negative tolerance finds nothing. When a wall crossing snaps onto a nearby existing node, the wall's pieces are chained in their real order and no longer fold back.
