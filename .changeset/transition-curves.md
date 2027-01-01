---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

Horizontal alignments in IFC4X3 now follow Helmert, Bloss, Viennese bend, cosine, sine and cubic parabola transition curves instead of a straight chord, for the alignment itself, for swept solids along it and for linear placements. Transition segments that cannot be read are reported.
