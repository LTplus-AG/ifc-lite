---
"@ifc-lite/drawing-2d": minor
---

Hidden lines on long buildings: the depth raster that decides which projection edges are hidden no longer stretches 1024 pixels over the whole drawing. A pixel is now at most 30 mm in model space (`HiddenLineOptions.maxPixelSize`), up to 2,097,152 pixels in all (`HiddenLineOptions.maxPixels`), and never fewer than `resolution` on the longest axis. Drawings up to 30.72 m long are unchanged. On a 75 m long elevation a pixel was about 73 mm, so edges near the boundary of a nearer element were drawn dashed although visible, or solid although hidden; both errors are now less frequent.
