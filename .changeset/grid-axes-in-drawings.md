---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
---

Draw the design grid in 2D drawings. A plan shows each straight `IfcGridAxis` chain-dotted with its AxisTag in a bubble at both ends; a cardinal vertical section shows a vertical line with a bubble at the top for every axis the plane crosses, wherever the axis's centroid lies. The SVG and DXF exports carry the grid on its own layer (`grid` and `IFC-GRID`, the latter on a `CENTER` linetype). Needs "Use symbolic representations" on, like annotations. `@ifc-lite/drawing-2d` gains `Drawing2D.gridSymbols`, `planGridSymbols`, `sectionGridSymbols`, `withGridSymbols`, `gridSymbolLayerSvg`, `GRID_DASH_PATTERN`, `GRID_TAG_FONT_SCALE` and the `GridAxisWorld` and `GridSymbol` types. A curved axis draws as the straight line between its ends, as the symbolic stream carries it; face-pick section planes draw no grid. The plan's annotation overlay no longer draws the grid a second time.
