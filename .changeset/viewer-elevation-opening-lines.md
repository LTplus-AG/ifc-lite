---
"@ifc-lite/viewer": patch
"@ifc-lite/drawing-2d": minor
---

Draw the dashed opening lines of doors and windows on the viewer's elevations and sections (cardinal X and Z cuts), on the canvas and in the SVG and DXF export, as `generateSection` already does headless. Window panel operations are read from the window type's `IfcWindowPanelProperties`, ordered by `PanelPosition`; an occurrence's own panel set is not read. `buildElevationOpeningLines` and `openingFrameOf` are now exported from `@ifc-lite/drawing-2d`.
