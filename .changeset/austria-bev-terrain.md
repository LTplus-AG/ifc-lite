---
"@ifc-lite/site-context": minor
---

Add `loadAustriaTerrain`, which reads the measured Austrian terrain model of the BEV in EPSG:3035 and EVRF2000 Austria heights (EPSG:9274). It reads byte ranges of the published files directly from the BEV, at 1 to 4 m depending on the area. With `heights` it also serves projects with Trieste heights (EPSG:5778) and, in Vienna, Wiener Null (EPSG:8881), converted with the BEV's official height grid (EPSG:9275, stated accuracy 5 cm). Land outside the model or the grid stays open and is reported. The worldwide context catalogue lists this terrain.
