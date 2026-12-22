---
"@ifc-lite/wasm": patch
---

Authored surfaces keep corners and small triangles below the boolean grid (15 µm). More closed faceted solids with a very short edge stay closed, depending on where their face loops start, and a 1 mm disc on an open surface no longer disappears. Where keeping a corner would open a surface that was closed before, the previous cleanup stays. Results of boolean items are cleaned as before. Not covered: elements with openings, textured parts, and parts that must keep their triangle order.
