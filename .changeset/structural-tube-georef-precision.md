---
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
---

Structural curve members in georeferenced models keep their 10 cm tube. At coordinates near 5,000,000 m the tube's corners were narrowed to f32 at world magnitude, where f32 spacing is 0.5 m, so the tube collapsed to a flat strip. Its edge points are now rebased by the model's RTC offset in f64 before narrowing, as structural faces already were, including for a member whose edge is reached through a mapped item. A direct curve member whose georeference sits in its edge coordinates (with an origin placement) now also votes in RTC detection, so such an analysis-only model gets an offset; a mapped curve member does not vote yet.
