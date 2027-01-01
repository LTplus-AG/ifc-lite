---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

IFC4X3 horizontal alignments now follow Helmert, Bloss, Viennese bend, cosine, sine and cubic parabola transitions. Previously the viewer, sweeps and linear placements used a straight chord. Geometry diagnostics identify unreadable transition curves.
