---
"@ifc-lite/sdk": patch
---

Calling `bim.drawing.exportToSVG()` with the SDK's `SVGExportOptions` (`width`, `height`, and numeric `scale`) previously forwarded those fields unchanged to `@ifc-lite/drawing-2d`, which expected `paperSize` and a `DrawingScale` object; `width`/`height` were ignored and a numeric `scale` collapsed every line in the SVG to `(0, 0)`. `bim.drawing.exportToSVG()` now maps `width`/`height` to `paperSize` and numeric `scale` to `DrawingScale`, and warns when `lineWeightFactor` (which the SVG exporter does not support) is set.
