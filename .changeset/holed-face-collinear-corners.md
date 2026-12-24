---
"@ifc-lite/wasm": patch
---

Closed faceted B-rep faces with holes keep corners that lie on the same line as corners of the outer ring. Previously ear-clipping dropped those corners along a collinear hole bridge and left open seams against adjacent faces; affected holed faces now recover their complete boundary with the constrained triangulator.
