---
"@ifc-lite/site-context": minor
---

`loadEnglandContext` and `loadEnglandSurface` accept up to 1,120 m per side instead of 1,000 m. Terrain for an area over 1,000 m is read from the 2 m overview in the source files, and the issue `england-terrain-2m` says so. Smaller areas, and the surface model at any size, are read at 1 m as before.
