---
"@ifc-lite/wasm": patch
---

`parseAlignmentLines` / `parseAlignmentLinesInFrame` bound their total output: every alignment in a file shares one budget of 1,000,000 segments, so a file of many alignments on one long axis is sampled more coarsely instead of emitting a multi-gigabyte line buffer. Files with up to 200 full-length alignments sample exactly as before. A sample beyond 32-bit float range now drops its segments instead of writing `Infinity` into the overlay. Error messages now name the operation or option that failed. `planAnnotationPlane` errors say "annotation plane" instead of "appearance", and `planCapturedMesh` errors say "captured mesh". `exportLandXmlTerrain` errors name the failing `options.surfaceNames[i]` entry instead of a top-level `options.name` / `options.productId`.
