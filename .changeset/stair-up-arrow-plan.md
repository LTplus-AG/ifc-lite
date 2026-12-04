---
"@ifc-lite/drawing-2d": minor
---

With `stairArrows: true`, `generateFloorPlan` draws a walking-line UP arrow on every `IfcStairFlight` and `IfcStair` that has treads below the cut and visible linework in the plan. The direction is the rise of the flight's own geometry: the arrow runs up the flight's centre line from the lowest drawn tread and stops at the cut for a flight that crosses it. A flight entirely above the cut, a landing, and a mesh that does not rise along one run (a spiral) get no arrow, and an `IfcStair` whose body covers a drawn flight adds none of its own. The arrows come back in `Drawing2D.planSymbols` with `kind: 'stair-arrow'`, so `exportToSVG` and `exportToDXF` draw them with the door and window symbols. Off by default.
