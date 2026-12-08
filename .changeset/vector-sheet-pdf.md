---
"@ifc-lite/viewer": minor
---

Write the drawing-sheet PDF as vector instead of one 300 dpi PNG. The frame, title block, scale bar and drawing are path operators at print-millimetre stroke widths with real, selectable text (Romanian, Czech and Polish letters stay readable), and the document is compressed. A sheet the vector writer cannot draw still falls back to the raster, with a notice. A title-block logo or other raster image the vector writer cannot embed (a format such as AVIF) is left out with a notice instead of vanishing silently, and an SVG logo keeps its non-ASCII text.
