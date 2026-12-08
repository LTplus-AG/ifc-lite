---
"@ifc-lite/drawing-2d": patch
---

Keep thin elements far from the origin intact in drawings: weld tolerances in the edge extractor and the section polygon builder, and the plane epsilons of the section cutter and the half-space clip, now come from the coordinates each one reads, not the largest coordinate on any axis. A 5 cm slab stored at x = 500000 lost half its section outline on a section along x and most of its projected edges. A section through its thickness drew nothing, and a half-space clip there kept the whole slab.
