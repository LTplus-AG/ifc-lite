---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
---

The viewer's plan cut now draws door swings and window frames on screen and in its SVG, sheet SVG, Print, PDF and DXF exports. Before, the viewer cut never produced plan symbols, so doors showed as cut bodies. A door gets a symbol when the model states its operation, on the occurrence or else on its type (including session type reassignments). A door that states no operation receives no generated swing. With symbolic representations enabled, authored plan lines from the active drawing source take precedence when they survive drawing filters. In a federation, the viewer reads authored lines from one model, normally the active model. Doors in other models can receive generated swings even if their source files contain authored plan symbols.

The drawing keeps each symbolized body, so tags, snapping, measuring and the 3D section cap still find the door. Renderers leave the body out through the new `withoutSymbolizedBodies` in `@ifc-lite/drawing-2d`, which `exportToSVG` and `exportToDXF` now apply themselves. `buildOpeningSymbols` is exported too.

Instanced doors and windows whose CPU meshes omit `localToWorld` resolve their authored `IfcLocalPlacement` from the IFC store in the Y-up `localToWorld` convention, so an instanced door swings to its own side instead of a guessed one.
