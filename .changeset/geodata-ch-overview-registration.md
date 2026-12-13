---
"@ifc-lite/geodata-ch": patch
---

`elevationGrid` places overview samples where swissALTI3D took them. Its overviews keep the upper-left source pixel of each block, but were read as if sampled at the overview pixel's centre, which shifted every grid served from an overview (1 m from the 0.5 m product, 4 m and coarser from the 2 m product) by half a source pixel on each axis. On steep ground near Bern that was 1.6 m. Grids read at full resolution are unchanged.
