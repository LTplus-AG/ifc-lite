---
"@ifc-lite/drawing-2d": patch
---

Floor-plan window symbols for `TRIPLE_PANEL_LEFT` and `TRIPLE_PANEL_RIGHT` now draw the vertical divider between the single full-height panel and the two stacked panels, at one third of the window width from the left or right edge respectively, matching the IFC4.3 `IfcWindowTypePartitioningEnum` figures. Previously these two types were drawn like a single-panel window. No panel widths reach the symbol, so the one-third position is fixed.
