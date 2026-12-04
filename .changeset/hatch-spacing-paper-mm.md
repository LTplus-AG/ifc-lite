---
"@ifc-lite/drawing-2d": patch
---

Hatch spacing is now paper millimetres in both hatch paths. `HatchGenerator` used to treat `HatchPattern.spacing * (scale / 100)` as model metres, which puts hatch lines about 30 mm apart on the sheet at every scale (a 4 m wall cut at 1:100 got two lines) instead of the documented 3 mm, while the SVG pattern-fill tiles used `3 * (scale / 100)` sheet millimetres and so disagreed with the line hatch at every scale but 1:100. Both now use the documented spacing on paper: the line hatch converts once through `paperMmToModelMetres` (spacing_mm x scale denominator / 1000), and the pattern tiles are a fixed 3 mm in sheet space.

The exported line hatch is denser than before at every scale (about 10x). The pattern-fill tiles are unchanged at 1:100, sparser below it (1.5 mm to 3 mm at 1:50) and denser above it. `HATCH_PATTERNS` and `ObjectStyleHatch` spacings are documented as paper millimetres.
