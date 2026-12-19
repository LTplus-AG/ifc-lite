---
"@ifc-lite/wasm": patch
---

`parseAlignmentLines` / `parseAlignmentLinesInFrame` now bound their total output. Every `IfcAlignment` in a file gets an equal share of one budget of 1,000,000 segments: at most the previous 5,000 per alignment, and at least one. A file of many alignments on one long axis is sampled more coarsely instead of emitting a multi-gigabyte line buffer. Files with up to 200 alignments sample exactly as before. Alignments are still parsed and sampled one at a time. A sample beyond 32-bit float range now drops its segments instead of writing `Infinity` into the overlay.

Error messages now name the operation or option that failed:

- `planAnnotationPlane` errors say "annotation plane" (`Invalid annotation plane request: …`, `Annotation plane request exceeds the 256 KiB scope budget`, `Cannot encode annotation plane output: Annotation plane JSON exceeds 64 MiB. …`) instead of "appearance".
- `planCapturedMesh` keeps its 64 MiB request limit, with the oversize message now `Captured mesh request exceeds the 64 MiB scope budget` (was `Captured mesh request exceeds 64 MiB`).
- `planAppearance`, `catalogAppearance` and `planPageAppearance` oversize requests now read `Appearance request exceeds the 256 KiB scope budget` (was `Appearance request exceeds the scope budget`).
- `exportLandXmlTerrain` names the failing `options.surfaceNames[i]` entry (`options.surfaceNames[1].name must be a string`) instead of a top-level `options.name` / `options.productId`.
