---
"@ifc-lite/drawing-2d": patch
---

Keep thin elements far from the origin intact in drawings by sizing the edge extractor's weld tolerance per axis and the section outline's weld tolerance from the coordinates its 2D points read. A 5 cm slab stored at x = 500000 lost half its section outline on a section along x and most of its projected edges.
