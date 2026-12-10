---
"@ifc-lite/drawing-2d": minor
---

With `openingSymbols: true`, `generateSection` now draws opening lines on doors and windows in an elevation or section from a cardinal vertical plane (#13064); it takes the same `openings` option as `generateFloorPlan`. Each hinged leaf gets a dashed triangle from its far corners to the middle of its hinge side (a tilt-turn panel a second one from the bottom), a sliding door leaf an arrow in its slide direction, a double door one per leaf; a fixed panel gets none. The hinge side follows the operation, the view side and a mirrored placement. Leaves seen more than 20 degrees from face-on, or hidden behind other elements, get none.

They are `PlanSymbol`s of the new kind `opening-lines`, drawn over the door or window, whose body stays. The dashes are cut into the lines, so SVG and DXF export them unchanged. A door needs a stated `operationType`; a window needs the new `PlanOpeningInfo.panelOperations` (an `IfcWindowPanelOperationEnum` value per panel of its `partitioningType`) and gets nothing without it. Plan output is unchanged.
