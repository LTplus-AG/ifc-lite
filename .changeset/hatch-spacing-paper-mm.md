---
"@ifc-lite/drawing-2d": patch
---

Hatch spacing is now paper millimetres in both hatch paths. `HatchGenerator` used to treat `HatchPattern.spacing * (scale / 100)` as model metres, which puts hatch lines about 30 mm apart on the sheet at every scale (a 4 m wall cut at 1:100 got two lines) instead of the documented 3 mm, while the SVG pattern-fill tiles used `3 * (scale / 100)` sheet millimetres and so disagreed with the line hatch at every scale but 1:100. Both now use the documented spacing on paper: the line hatch converts once through `paperMmToModelMetres` (spacing_mm x scale denominator / 1000), and the pattern tiles are a fixed 3 mm in sheet space.

Exported SVG hatching is denser than before at every scale. `HATCH_PATTERNS` and `ObjectStyleHatch` spacings are documented as paper millimetres.
