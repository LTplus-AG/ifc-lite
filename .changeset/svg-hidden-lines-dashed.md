---
"@ifc-lite/drawing-2d": patch
---

The SVG export now draws a line with `visibility: 'hidden'` in the dashed grey hidden style, whatever its category, as the DXF export already did. Overhead edges of a floor plan, which the projection bands emit as `projection` lines with hidden visibility, were drawn solid at the projection weight.
