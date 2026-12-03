---
"@ifc-lite/drawing-2d": patch
---

`exportToSVG` draws cardinal `x` sections as seen from the +X side, the side the kept half faces. It put render Z on the sheet X axis unflipped, and render +Z is IFC south, so north came out on the left, a left-right mirror image. `z` sections, plans and custom-plane cuts are unchanged. The viewer already flipped X for `side`; only the headless export did not.
