---
"@ifc-lite/site-context": minor
---

Add `loadDutchTerrain`, which reads the measured Dutch terrain model AHN4 from PDOK in RD New and NAP heights. Gaps under buildings and on water are interpolated up to 100 m and reported; wider ones stay open. The worldwide context catalogue lists this terrain.
