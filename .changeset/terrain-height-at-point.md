---
"@ifc-lite/site-context": minor
---

New `readTerrainHeight` reads the terrain height at one WGS84 point from the finest published Mapterhorn tile. It returns the height, whether it comes from a detailed national or regional model, and the credit, or `null` where no terrain is published or a pixel around the point is damaged or transparent. Points at the date line are read from the tiles on both sides.
