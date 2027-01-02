---
"@ifc-lite/sdk": patch
---

`bim.drawing.exportToSVG()` now honours its own options. Before, a numeric `scale` such as `100` put every line of the SVG on one point, and `width` and `height` were ignored. A `lineWeightFactor` other than 1 still has no effect, and a warning now says so.
