---
"@ifc-lite/drawing-2d": patch
"@ifc-lite/lens": patch
---

Accelerate large-model 2D drawing generation and lens evaluation with zero output or API changes:

- **@ifc-lite/drawing-2d:** Replace quadratic segment-chaining and deduplication scans with uniform spatial hash grids (`PolygonBuilder`, `deduplicateLines`), eliminate O(K^2) collinear line grouping via perpendicular-offset range search (`mergeCollinearLines`, `mergeDrawingLines`), pre-classify mesh vertices once per mesh to fast-reject non-straddling geometry (`SectionCutter`), add a face-box spatial grid for connected cut-join clusters (`joinLikeCuts`), remove per-sample point/closure allocations in hidden-line classification (`HiddenLineClassifier`), and fuse SVG line partitioning and ring path emission into single passes with per-export style caching (`SVGExporter`).
- **@ifc-lite/lens:** Precompile active lens rules and RGBA color tuples once per evaluation instead of per entity (`evaluateLens`), fuse auto-color value grouping and classification absence detection into a single zero-wrapper pass with one classification lookup per entity (`evaluateAutoColorLens`), and add a zero-allocation ASCII fast path for canonical 6-digit hex color parsing (`hexToRgba`).
