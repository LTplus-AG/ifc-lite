---
"@ifc-lite/drawing-2d": patch
---

`exportToSVG` and `exportToDXF` draw cardinal `x` sections as seen from the +X side, the side the kept half faces. Both put render Z on the sheet X axis unflipped, and render +Z is IFC south, so north came out on the left, a left-right mirror image. Both now share one rule (`sheetFlipsX`). `z` sections, plans and custom-plane cuts are unchanged. The viewer's SVG export draws its own sheet and already flipped X for `side`; its DXF export passes the identity `coordinateTransform` for sections, so it now gets the flip once, from `exportToDXF`.
