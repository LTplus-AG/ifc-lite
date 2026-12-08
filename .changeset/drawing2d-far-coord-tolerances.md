---
"@ifc-lite/drawing-2d": patch
---

Keep thin elements far from the origin intact in drawings by sizing the edge extractor and section polygon weld tolerances, and the section cutter's plane tolerance, from the coordinates each operation reads. A 5 cm slab stored at x = 500000 lost half its section outline on a section along x and most of its projected edges. A section through its thickness drew nothing.
