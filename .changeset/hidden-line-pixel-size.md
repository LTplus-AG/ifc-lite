---
"@ifc-lite/drawing-2d": minor
---

Hidden lines on long buildings: `HiddenLineOptions` (and pass-through options on `DrawingSessionOptions` / `GeneratorOptions`) now accept optional `maxPixelSize` (model units, default `0` to retain the 1024 px default performance bar) and `maxPixels` (default `2,097,152` pixels, including slivers whose short axis rounds to 1 pixel). Callers opting into a positive `maxPixelSize` (such as `0.03` m / 30 mm) scale the depth raster past 1024 px on long elevations to reduce boundary misclassification, while a caller-supplied `resolution` remains the longest-axis floor and overrides the `maxPixels` added-pixel cap.
