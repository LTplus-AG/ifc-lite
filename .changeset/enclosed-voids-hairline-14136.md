---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Void formers and other openings that lie wholly inside an element are taken out of its volume, also when the cut leaves the element's outer face closed only by the cut's own rule: a seam of up to about 0.2 mm, T-junctions, or bodies that share an edge. Such an element used to come out too large by twice the volume of those voids, with their faces inside out and no failed cut reported (#14136).

A void inside a solid that itself sits inside another solid of the same winding now stays a void; it used to be counted as material.

Not covered: an element whose cut is torn beyond that rule still counts enclosed voids twice, and reports a failed cut. Past a work limit per element the outer face is not searched for voids and the element reads as before.
