---
"@ifc-lite/wasm": minor
"@ifc-lite/geometry": minor
"@ifc-lite/drawing-2d": minor
"@ifc-lite/server-client": patch
"@ifc-lite/viewer": minor
---

A grid axis is drawn along its curve. An arc was drawn as its chord, an axis of several segments as one straight line, and an axis on a trimmed or composite curve was missing, in 3D, in plan and section drawings, and in the SVG and DXF exports. Each axis is limited to 4,096 points. `GridAxis` and `GridAxisJs` have a new `points` with the whole course; `start` and `end` stay its ends, and `parseGridLines` gives a curved axis several segments. `GridAxisWorld` and `GridSymbol` have an optional `via` with the points between the ends, and `gridSymbolPath` gives the whole path.

In the viewer, modeling tools snap to straight axes only and now say how many axes of the storey they leave out. A grid placed this session is listed in By Class with its axes, and hiding it there takes its lines off the screen.
