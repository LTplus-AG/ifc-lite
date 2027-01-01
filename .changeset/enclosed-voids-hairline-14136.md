---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Void formers and other openings that lie wholly inside an element are taken out of its volume, also when the cut leaves the element's outer face closed only by the cut's own rule: a seam of up to about 0.2 mm, T-junctions, or bodies that share an edge. Such an element used to come out too large by twice the volume of those voids, with their faces inside out and no failed cut reported (#14136).

Which closed shell of an element is a void is now read from the shell directly around it: a void is wound against a solid around it, and a solid inside a void is solid again. Before, the number of shells around a piece decided, so a void inside a solid that itself sits inside another solid was counted as material.

Not covered: an element whose cut is torn beyond that rule still counts enclosed voids twice, and reports a failed cut. A void that touches the outer face is still counted as material. An element with 8,192 or more closed shells, or one past the search's own work limit, is not searched for voids inside its outer face; nothing reports that yet.
