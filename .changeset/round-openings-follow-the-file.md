---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Cut round openings and other densely sampled outlines along the points in the file at tessellation quality `medium` and above. They were thinned by up to 10 mm at every level, so the 128-corner round windows of the FZK house were cut with 16 corners and the walls reached into the window frames. `lowest` and `low` still thin them for speed.

Round openings that run straight across flat faces are now cut all in one step, so a wall with many of them loads faster than before although it keeps every corner.
