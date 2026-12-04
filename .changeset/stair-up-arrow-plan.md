---
"@ifc-lite/drawing-2d": minor
---

With `stairArrows: true`, `generateFloorPlan` draws a walking-line UP arrow on every `IfcStairFlight` and `IfcStair` that has treads below the cut. The direction is the rise of the flight's own geometry: the arrow starts at the lowest tread on the flight's centre line and points up the run, and stops at the cut for a flight that crosses it. A flight entirely above the cut, a landing, and a mesh that does not rise along one run (a spiral) get no arrow. The arrows come back in `Drawing2D.planSymbols` with `kind: 'stair-arrow'`, so `exportToSVG` and `exportToDXF` draw them with the door and window symbols. `buildStairArrowSymbols` is exported for callers that cut their own meshes. Off by default.
