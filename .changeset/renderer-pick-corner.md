---
"@ifc-lite/renderer": minor
---

Add `Renderer.pickCorner(x, y)` to find the nearest visible sharp mesh corner within 10 CSS pixels using a lazily created independent corner index, strict CPU coverage checks, distance-independent rounding-error occlusion, smooth curved-rim filtering, and `AbortError` cancellation on scene/view changes.
