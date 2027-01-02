---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Draw rolled and cold-formed steel sections as the file describes them. The inner flange faces of I, asymmetric I, U and T sections and the web of T sections now follow their slope, the flange edges of I sections are rounded, and C sections turn with their bend radius, as thick in the bend as beside it. Before, slopes, edge radii and bend radii were ignored: an IPN 200 came out 2 % too heavy. A slope that would use up a flange or web is counted as a refused value and the faces stay parallel. In IFC2X3 files, a top flange of an asymmetric I without a fillet radius of its own takes the one of the bottom flange, as that schema says. Sections without these values don't change.
