---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

The viewer's plan cut now draws door swings and window frames on screen and in its SVG, sheet SVG, Print, PDF and DXF exports. Before, the viewer cut never produced plan symbols, so doors showed as cut bodies. A door gets a symbol when the model states its operation, on the occurrence or else on its type. A door that states no operation, or that has its own authored plan symbol, keeps what it had.

The drawing keeps each symbolized body, so tags, snapping, measuring and the 3D section cap still find the door. Renderers leave the body out through the new `withoutSymbolizedBodies` in `@ifc-lite/drawing-2d`, which `exportToSVG` and `exportToDXF` now apply themselves. `buildOpeningSymbols` is exported too.

Instanced occurrences that the renderer materializes on the CPU now carry their placement as `localToWorld`, the same matrix `Scene.getEntityTransform` returns. An instanced door therefore swings to its own side instead of a guessed one.
